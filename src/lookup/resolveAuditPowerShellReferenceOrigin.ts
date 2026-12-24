import * as path from 'node:path'
import { parsePowerShellReferenceOrigin } from '../languages/powershell/referenceOriginParser.js'
import { readAuthenticatedAuditBytes } from '../source/readAuthenticatedAuditBytes.js'
import {
  AUDIT_CONTENT_MAX_BYTES, POWERSHELL_REFERENCE_ORIGIN_PROFILE, TEST_MODIFIER_PROOF_MAX_BYTES,
  TEST_MODIFIER_PROOF_MAX_PATH_BYTES, type PowerShellReferenceObservation, type PowerShellReferenceOriginProof,
  type PowerShellReferenceReason, type SourceAuditEvidenceArtifact, type SourceAuditFile, type SourceReferencePremise,
} from '../symbol-index/auditEvidenceTypes.js'
import { declarationSelectedDomainDigest } from '../symbol-index/validateAuditEvidence.js'
import { assertSourceAuditFileFresh, SourceAuditEvidenceError } from './readSourceAuditEvidence.js'
import { canonicalAuditReferenceRoot, ReferencePremises } from './resolveAuditImportTarget.js'

type PhysicalEvidence = Pick<PowerShellReferenceObservation, 'physicalState' | 'target' | 'selectedTargetUpperBound'>
const unresolved: PhysicalEvidence = { physicalState: 'indeterminate', target: null, selectedTargetUpperBound: null }
const scriptPath = (value: string) => /\.ps1$/i.test(value)

function boundedSegments(relative: string): boolean {
  return relative.split('/').every(part => part && part !== '.' && part !== '..' && !/[:*?[\]\0-\x1f]/u.test(part))
}

export function resolveAuditPowerShellReferenceOrigin(
  artifact: SourceAuditEvidenceArtifact, origin: SourceAuditFile,
): PowerShellReferenceOriginProof | undefined {
  if (!origin.contentSha256 || origin.sizeBytes === null) return undefined
  const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const reasons = new Set<PowerShellReferenceReason>(['INCOMPLETE_REFERENCE_DOMAIN'])
  if (!inventoryComplete) reasons.add('INCOMPLETE_SELECTION')
  const proof: PowerShellReferenceOriginProof = {
    schemaVersion: '1.0.0', profile: POWERSHELL_REFERENCE_ORIGIN_PROFILE, pathIdentityProfile: 'selected-source-path-v1',
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: declarationSelectedDomainDigest(artifact), originFile: origin.path,
    originContentSha256: origin.contentSha256, originSizeBytes: origin.sizeBytes,
    parser: null, encoding: 'unknown', resolutionPlatform: process.platform === 'win32' ? 'win32' : 'posix',
    observationCoverage: 'unsupported', observations: [], selectedTargetUpperBound: null, premiseRefs: [], reasonCodes: [],
  }
  const finish = () => ({ ...proof, reasonCodes: [...reasons].sort() })
  if (origin.sizeBytes > AUDIT_CONTENT_MAX_BYTES || Buffer.byteLength(origin.path) > TEST_MODIFIER_PROOF_MAX_PATH_BYTES) {
    assertSourceAuditFileFresh(artifact, origin)
    reasons.add('PROOF_BUDGET_EXCEEDED')
    return finish()
  }
  const readOrigin = () => {
    try {
      return readAuthenticatedAuditBytes(artifact, origin, AUDIT_CONTENT_MAX_BYTES)
    } catch (error) {
      // Preserve the ordinary stale-source diagnostic if a replacement grew beyond the read budget.
      if (error instanceof SourceAuditEvidenceError && error.code === 'INVALID_AUDIT_PATH') {
        assertSourceAuditFileFresh(artifact, origin)
      }
      throw error
    }
  }
  const bytes = readOrigin()
  const root = canonicalAuditReferenceRoot(artifact.source.projectRoot, origin.path)
  if (root === null) {
    reasons.add('UNQUALIFIED_PATH_IDENTITY')
    return finish()
  }
  const parsed = parsePowerShellReferenceOrigin(bytes, origin.path)
  proof.parser = parsed.identity
  proof.encoding = parsed.encoding
  proof.observationCoverage = parsed.coverage
  if (parsed.reason) reasons.add(parsed.reason)
  if (parsed.coverage === 'complete' && !parsed.closed && parsed.commands.length === 0) reasons.add('UNSUPPORTED_REFERENCE_MECHANISM')
  const selected = new Map(artifact.files.map(file => [file.path, file]))
  const fold = (value: string) => proof.resolutionPlatform === 'win32' ? value.toLowerCase() : value
  const selectedFolded = new Set(artifact.files.map(file => fold(file.path)))
  const destinations = new Map<string, { premises: ReferencePremises; evidence: PhysicalEvidence; uses: PowerShellReferenceObservation[] }>()
  const failures = new Map<string, PowerShellReferenceReason>()
  let remainingBytes = TEST_MODIFIER_PROOF_MAX_BYTES
  const windows = proof.resolutionPlatform === 'win32'

  function qualify(candidate: string) {
    const cached = destinations.get(candidate)
    if (cached) return cached
    const priorFailure = failures.get(candidate)
    if (priorFailure) return priorFailure
    const premises = new ReferencePremises(root!)
    let failure: PowerShellReferenceReason = 'UNQUALIFIED_PATH_IDENTITY'
    try {
      const physical = premises.capture('candidate', candidate, Math.min(remainingBytes, AUDIT_CONTENT_MAX_BYTES))
      remainingBytes -= physical.sizeBytes ?? 0
      const entry = selected.get(candidate)
      if (entry && (physical.state !== 'file' || physical.contentSha256 !== entry.contentSha256 || physical.sizeBytes !== entry.sizeBytes) ||
          !entry && selectedFolded.has(fold(candidate))) {
        failure = 'REFERENCE_PREMISE_CHANGED'
      } else if (physical.state !== 'directory') {
        const target = physical.state === 'file' ? {
          path: candidate, contentSha256: physical.contentSha256!, sizeBytes: physical.sizeBytes!,
          selectedInventoryRelation: entry ? 'selected' as const : inventoryComplete ? 'outside-selection' as const : 'unknown' as const,
        } : null
        const evidence: PhysicalEvidence = {
          physicalState: target ? 'present' : 'absent', target,
          selectedTargetUpperBound: entry ? [candidate] : inventoryComplete ? [] : null,
        }
        const result = { premises, evidence, uses: [] }
        destinations.set(candidate, result)
        return result
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('bounded content limit')) failure = 'PROOF_BUDGET_EXCEEDED'
    }
    failures.set(candidate, failure)
    return failure
  }

  for (const [observationIndex, command] of parsed.commands.entries()) {
    const { operator, commandSpan, operandSpan, literal, modeledSuffix } = command
    const mechanism = operator === 'Ampersand' ? 'call-operator' : operator === 'Dot' ? 'dot-source' :
      literal === null ? 'dynamic-command' : scriptPath(literal) ? 'direct-script' : 'static-command'
    const suffix = windows ? modeledSuffix?.replaceAll('\\', '/') : modeledSuffix
    const observation: PowerShellReferenceObservation = {
      observationIndex, commandSpan, operandSpan, mechanism, operand: literal,
      evaluationProfile: literal === null ? 'unknown' : 'literal',
      qualification: 'partial', ...unresolved, reasonCodes: [],
    }
    proof.observations.push(observation)
    const unresolvedWith = (reason: PowerShellReferenceReason) => observation.reasonCodes.push(reason)
    if (literal !== null && Buffer.byteLength(literal) > TEST_MODIFIER_PROOF_MAX_PATH_BYTES) {
      observation.operand = null
      observation.evaluationProfile = 'unknown'
      unresolvedWith('PROOF_BUDGET_EXCEEDED')
      if (parsed.coverage !== 'complete') unresolvedWith('PARSE_UNCERTAINTY')
      continue
    }
    if (parsed.coverage !== 'complete') {
      unresolvedWith('PARSE_UNCERTAINTY')
      continue
    }
    if (suffix !== null && suffix !== undefined && boundedSegments(suffix) && (windows || !suffix.includes('\\'))) {
      const modeled = path.join(root, path.dirname(origin.path), suffix)
      if (Buffer.byteLength(modeled) <= TEST_MODIFIER_PROOF_MAX_PATH_BYTES) {
        observation.operand = modeled
        observation.evaluationProfile = 'modeled-static-path'
        unresolvedWith('UNQUALIFIED_PATH_BINDING')
      }
    }
    const { operand, evaluationProfile } = observation
    if (operand === null) {
      unresolvedWith(modeledSuffix === null ? 'UNSUPPORTED_REFERENCE_MECHANISM' : 'UNQUALIFIED_PATH_IDENTITY')
      continue
    }
    if (!scriptPath(operand)) {
      unresolvedWith(evaluationProfile === 'literal' ? 'UNQUALIFIED_COMMAND_BINDING' : 'UNSUPPORTED_REFERENCE_MECHANISM')
      continue
    }
    const absolute = windows ? operand.replaceAll('\\', '/') : operand
    const absolutePrefix = windows ? /^[A-Za-z]:\// : /^\//
    const absoluteParts = absolute.replace(absolutePrefix, '')
    if (/[:*?[\]\0-\x1f]/u.test(absoluteParts) || !windows && absolute.includes('\\') ||
        absolute.startsWith('//') || absolutePrefix.test(absolute) && !boundedSegments(absoluteParts)) {
      unresolvedWith('UNQUALIFIED_PATH_IDENTITY')
      continue
    }
    if (!absolutePrefix.test(absolute)) {
      unresolvedWith('UNQUALIFIED_PATH_BASE')
      continue
    }
    const candidate = path.relative(root, absolute).split(path.sep).join('/')
    // Check the original prefix as well as the normalized candidate. Device
    // paths, traversal, and aliases cannot become contained through normalization.
    const prefix = root.split(path.sep).join('/').replace(/\/?$/, '/')
    if (!fold(absolute).startsWith(fold(prefix)) || !candidate || !boundedSegments(candidate)) {
      unresolvedWith('UNQUALIFIED_PATH_IDENTITY')
      continue
    }
    const qualification = qualify(candidate)
    if (typeof qualification === 'string') {
      unresolvedWith(qualification)
      continue
    }
    const modeled = evaluationProfile === 'modeled-static-path'
    Object.assign(observation, qualification.evidence)
    if (qualification.evidence.selectedTargetUpperBound === null) unresolvedWith('INCOMPLETE_SELECTION')
    if (modeled) observation.selectedTargetUpperBound = null
    if (observation.reasonCodes.length === 0) observation.qualification = 'complete'
    qualification.uses.push(observation)
  }

  const rootUnchanged = canonicalAuditReferenceRoot(artifact.source.projectRoot, origin.path) === root
  for (const { premises, uses } of destinations.values()) {
    try {
      if (!rootUnchanged) throw new Error('Changed reference root')
      proof.premiseRefs.push(...premises.recheck())
    } catch {
      for (const use of uses) {
        Object.assign(use, unresolved, { qualification: 'partial' })
        use.reasonCodes.push('REFERENCE_PREMISE_CHANGED')
      }
    }
  }
  readOrigin()
  if (!rootUnchanged || canonicalAuditReferenceRoot(artifact.source.projectRoot, origin.path) !== root) {
    proof.premiseRefs = []
    for (const use of proof.observations) {
      if (use.physicalState === 'indeterminate') continue
      Object.assign(use, unresolved, { qualification: 'partial' })
      use.reasonCodes.push('REFERENCE_PREMISE_CHANGED')
    }
    reasons.add('REFERENCE_PREMISE_CHANGED')
  } else if (parsed.closed && inventoryComplete) {
    proof.selectedTargetUpperBound = []
    reasons.delete('INCOMPLETE_REFERENCE_DOMAIN')
  }
  proof.premiseRefs.sort((a: SourceReferencePremise, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  for (const observation of proof.observations) {
    observation.reasonCodes.sort()
    for (const reason of observation.reasonCodes) reasons.add(reason)
  }
  if (Buffer.byteLength(JSON.stringify(finish())) > TEST_MODIFIER_PROOF_MAX_BYTES) {
    proof.observations = []
    proof.premiseRefs = []
    proof.selectedTargetUpperBound = null
    proof.observationCoverage = 'unsupported'
    reasons.clear()
    reasons.add('PROOF_BUDGET_EXCEEDED')
    reasons.add('INCOMPLETE_REFERENCE_DOMAIN')
    if (!inventoryComplete) reasons.add('INCOMPLETE_SELECTION')
  }
  return finish()
}
