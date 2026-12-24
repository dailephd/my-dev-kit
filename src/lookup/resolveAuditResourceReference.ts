import { realpathSync } from 'node:fs'
import { posix } from 'node:path'
import { classifyJsTsCandidateShape, isOrdinaryJsTsPathSegment } from '../languages/typescript/candidateShape.js'
import { ConfiguredImportResolver } from '../languages/typescript/configuredImportResolver.js'
import type {
  ExactAuditSpan, ResourceCandidateObservation, ResourceReferenceProof, ResourceReferenceReason,
  ResourceRouteEvidence, SourceAuditEvidenceArtifact, SourceAuditFact, SourceAuditFile, SourceReferencePremise,
} from '../symbol-index/auditEvidenceTypes.js'
import { RESOURCE_REFERENCE_PROFILE } from '../symbol-index/auditEvidenceTypes.js'
import { validateResourceReferenceProof } from '../symbol-index/validateAuditEvidence.js'
import { readAuthenticatedAuditBytes } from '../source/readAuthenticatedAuditBytes.js'
import type { AuditImportTargetProof, AuthenticatedReferenceContext, OrdinaryReferenceAgreement, ReferenceTargetAgreement,
  ReferencePremises, nearestReferencePackage } from './resolveAuditImportTarget.js'

interface ResourceReferenceDependencies {
  ReferencePremises: typeof ReferencePremises
  nearestReferencePackage: typeof nearestReferencePackage
  isNodeNextEsmReference: (artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
    specifier: string, packageType: 'module' | 'commonjs' | undefined) => boolean
  qualifiesNodeNextOrigin: (file: SourceAuditFile, packageType: 'module' | 'commonjs' | undefined) => boolean
  runtimeProfileIsDefault: () => boolean
  jsTsPath: (root: string, origin: string, specifier: string, esm: boolean) =>
    { escaped: true } | { localPath: string } | null
  authenticatedStaticReference: (artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact) => boolean
  maxBytes: number
  maxCandidates: number
}

type RouteEvidence = Pick<ResourceReferenceProof, 'resolutionMode' | 'routeKind' | 'resourceKind' |
  'candidateObservations' | 'routeComplete' | 'physicalState' | 'target'>

function resourceKind(candidate: string): ResourceReferenceProof['resourceKind'] {
  if (classifyJsTsCandidateShape(candidate) !== 'explicit-resource') return 'unknown'
  const extension = posix.extname(candidate).toLowerCase()
  return extension === '.json' ? 'json' : extension === '.css' ? 'css' : 'unknown'
}

function probeReason(error: unknown): ResourceReferenceReason {
  const message = error instanceof Error ? error.message : ''
  if (message === 'UNQUALIFIED_PATH_IDENTITY' || message === 'UNSUPPORTED_PATH_ENTRY') return 'UNQUALIFIED_PATH_IDENTITY'
  if (message === 'REFERENCE_PREMISE_BUDGET_EXCEEDED') return 'REFERENCE_RESPONSE_BUDGET_EXCEEDED'
  return message.includes('bounded content limit') ? 'RESOURCE_CONTENT_IDENTITY_UNAVAILABLE' : 'RESOURCE_PROBE_FAILED'
}

function initialRoute(): RouteEvidence {
  return { resolutionMode: null, routeKind: 'unknown', resourceKind: 'unknown', candidateObservations: [],
    routeComplete: false, physicalState: 'indeterminate', target: null }
}

/** Qualify the exact resource route for an already authenticated static operand. */
export function qualifyResourceRoute(
  route: RouteEvidence, reasons: Set<ResourceReferenceReason>, root: string, origin: string, specifier: string,
  selected: ReadonlyMap<string, SourceAuditFile>, selectionComplete: boolean, premises: ReferencePremises,
  deps: Pick<ResourceReferenceDependencies, 'jsTsPath' | 'maxBytes' | 'maxCandidates' | 'runtimeProfileIsDefault'>,
  qualifiesNodeNext: () => boolean,
): void {
  const relative = /^(?:\.\.?)(?:\/|$)/.test(specifier)
  const segments = specifier.replace(/^(?:\.\.?\/)+/, '').split('/')
  if (/[%?#\\:\x00-\x20]|\s$/.test(specifier) || !segments.every(segment =>
    isOrdinaryJsTsPathSegment(segment, process.platform === 'win32'))) {
    reasons.add('UNQUALIFIED_RESOURCE_ROUTE')
    return
  }
  route.resourceKind = resourceKind(specifier)
  if (relative && route.resourceKind === 'unknown') {
    reasons.add('UNSUPPORTED_RESOURCE_KIND')
    return
  }
  route.routeKind = relative ? 'relative' : 'configured'

  const resolver = new ConfiguredImportResolver(root, name => {
    const observed = premises.capture('config', name)
    if (observed.state === 'directory') throw new Error('Resource config path is a directory')
    return observed.bytes
  }, true)
  let configured: ReturnType<ConfiguredImportResolver['sourceReferenceBases']>
  try {
    configured = resolver.sourceReferenceBases(specifier, origin, relative, true)
    if (!configured || !deps.runtimeProfileIsDefault() || configured.mode === 'nodenext' && !qualifiesNodeNext()) {
      reasons.add('UNQUALIFIED_CONFIGURATION')
      return
    }
  } catch (error) {
    const reason = probeReason(error)
    reasons.add(reason === 'RESOURCE_PROBE_FAILED' ? 'UNQUALIFIED_CONFIGURATION' : reason)
    return
  }
  route.resolutionMode = configured.mode === 'bundler' ? 'bundler-esm' :
    configured.mode === 'nodenext' ? 'nodenext-esm' : 'legacy'

  const literal = relative ? deps.jsTsPath(root, origin, specifier, false) : null
  if (relative && (!literal || !('localPath' in literal))) {
    reasons.add('UNQUALIFIED_PATH_IDENTITY')
    return
  }
  const candidates = literal && 'localPath' in literal ? [literal.localPath] : configured.bases
  const inspected = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || /[%?#\\:\x00-\x20]|\s$/.test(candidate) || resourceKind(candidate) === 'unknown') {
      reasons.add('UNQUALIFIED_MAPPING_TARGET')
      return
    }
    if (candidate.split('/').some(segment => segment.toLowerCase() === 'node_modules' ||
        !isOrdinaryJsTsPathSegment(segment, process.platform === 'win32'))) {
      reasons.add('UNQUALIFIED_PATH_IDENTITY')
      return
    }
    if (inspected.has(candidate)) continue
    if (inspected.size >= deps.maxCandidates) {
      reasons.add('REFERENCE_RESPONSE_BUDGET_EXCEEDED')
      return
    }
    inspected.add(candidate)
    route.resourceKind = resourceKind(candidate)
    let observation: ResourceCandidateObservation
    try {
      const { state, contentSha256, sizeBytes } = premises.capture('candidate', candidate, deps.maxBytes)
      observation = state === 'file' && contentSha256 !== null && sizeBytes !== null
        ? { path: candidate, state, contentSha256, sizeBytes }
        : { path: candidate, state: state === 'file' ? 'unknown' : state, contentSha256: null, sizeBytes: null }
    } catch (error) {
      reasons.add(probeReason(error))
      observation = { path: candidate, state: 'unknown', contentSha256: null, sizeBytes: null }
    }
    route.candidateObservations.push(observation)
    if (observation.state === 'unknown') {
      if (!reasons.size) reasons.add('RESOURCE_CONTENT_IDENTITY_UNAVAILABLE')
      return
    }
    const recorded = selected.get(candidate)
    const foldedConflict = process.platform === 'win32' && !recorded &&
      [...selected.keys()].some(entry => entry.toLowerCase() === candidate.toLowerCase())
    if (foldedConflict || recorded && (observation.state !== 'file' ||
        recorded.contentSha256 !== observation.contentSha256 || recorded.sizeBytes !== observation.sizeBytes)) {
      reasons.add('RECORDED_TARGET_CONFLICT')
      return
    }
    if (observation.state === 'directory') {
      reasons.add('UNQUALIFIED_RESOURCE_ROUTE')
      return
    }
    if (observation.state !== 'file') {
      if (relative) {
        route.routeComplete = true
        route.physicalState = 'absent'
        return
      }
      continue
    }
    const { path, contentSha256, sizeBytes } = observation
    route.target = { path, contentSha256, sizeBytes,
      selectedInventoryRelation: recorded ? 'selected' : selectionComplete ? 'outside-selection' : 'unknown' }
    route.routeComplete = true
    route.physicalState = 'present'
    return
  }
  // Absent configured candidates leave package and other fallback open.
  reasons.add('UNQUALIFIED_RESOURCE_ROUTE')
}

export function resolveAuditResourceReference(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact, parent: AuditImportTargetProof,
  ordinary: NonNullable<AuditImportTargetProof['sourceReferenceProof']>, deps: ResourceReferenceDependencies,
): ResourceReferenceProof {
  const { snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importFactId,
    sourceSpecifier, resolutionPlatform } = ordinary
  const originSpan = fact.span as ExactAuditSpan
  const identity = {
    schemaVersion: '1.0.0', profile: RESOURCE_REFERENCE_PROFILE, pathIdentityProfile: ordinary.pathIdentityProfile,
    snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importFactId,
    originSpan, sourceSpecifier, resolutionPlatform,
  } as const
  const proof: ResourceReferenceProof = {
    ...identity,
    ...qualifyResourceReference({ mechanism: 'ordinary', artifact, file, fact, value: sourceSpecifier,
      originContentSha256, originSpan }, sourceSpecifier, parent, ordinary, deps, Buffer.byteLength(JSON.stringify(identity)) - 1),
  }
  validateResourceReferenceProof(proof, artifact, file, fact)
  return proof
}

export function qualifyResourceReference(
  context: AuthenticatedReferenceContext, specifier: string, parent: ReferenceTargetAgreement,
  ordinary: OrdinaryReferenceAgreement, deps: ResourceReferenceDependencies, identityBytes = 0,
): ResourceRouteEvidence & { premiseRefs: SourceReferencePremise[] } {
  const { artifact, file, fact, originContentSha256 } = context
  const root = realpathSync.native(artifact.source.projectRoot)
  const premises = new deps.ReferencePremises(root)
  const selected = new Map(artifact.files.map(entry => [entry.path, entry]))
  const reasons = new Set<ResourceReferenceReason>()
  let route = initialRoute()
  const proof: ResourceRouteEvidence & { premiseRefs: SourceReferencePremise[] } = {
    ...route,
    selectedExecutableTargetUpperBound: null, loaderSemantics: 'not-established', premiseRefs: [], reasonCodes: [],
  }
  try {
    if (premises.capture('path', file.path, deps.maxBytes).contentSha256 !== originContentSha256) {
      reasons.add('REFERENCE_PREMISE_CHANGED')
    } else if (context.mechanism === 'ordinary' && !deps.authenticatedStaticReference(artifact, file, fact)) {
      reasons.add('UNQUALIFIED_RESOURCE_REFERENCE')
    } else {
      qualifyResourceRoute(route, reasons, root, file.path, specifier, selected, parent.selectionComplete, premises, deps,
        () => {
          const type = deps.nearestReferencePackage(premises, file.path)?.type
          return context.mechanism === 'dynamic-import' ? deps.qualifiesNodeNextOrigin(file, type) :
            deps.isNodeNextEsmReference(artifact, file, fact, specifier, type)
        })
    }
  } catch (error) {
    reasons.add(probeReason(error))
  }
  if (!parent.selectionComplete) reasons.add('INCOMPLETE_SELECTION')
  const persisted = context.mechanism === 'dynamic-import' ? context.linkedFact?.targetPaths : undefined
  if (ordinary.qualifiedReference || [...(fact.targetPaths ?? []), ...(persisted ?? []), ...(parent.status === 'present' ? parent.candidatePaths : [])]
    .some(candidate => candidate !== route.target?.path) || parent.status === 'proven-missing' && route.physicalState === 'present') {
    reasons.add('RECORDED_TARGET_CONFLICT')
  }
  const discard = (reason: ResourceReferenceReason) => {
    route = initialRoute()
    proof.premiseRefs = []
    reasons.clear()
    reasons.add(reason)
  }
  try {
    proof.premiseRefs = premises.recheck()
    if (realpathSync.native(artifact.source.projectRoot) !== root) throw new Error('Project root changed')
    readAuthenticatedAuditBytes(artifact, file, deps.maxBytes)
  } catch {
    discard('REFERENCE_PREMISE_CHANGED')
  }
  if (reasons.has('REFERENCE_PREMISE_CHANGED')) discard('REFERENCE_PREMISE_CHANGED')
  const finish = () => {
    Object.assign(proof, route, {
      // A present explicit mapping preempts package fallback. A contained
      // relative resource never enters package routing.
      selectedExecutableTargetUpperBound: route.routeComplete && !reasons.size ? [] : null,
      reasonCodes: [...reasons].sort(),
    })
  }
  finish()
  if (reasons.has('REFERENCE_RESPONSE_BUDGET_EXCEEDED') ||
      Buffer.byteLength(JSON.stringify(proof)) + identityBytes > deps.maxBytes) {
    discard('REFERENCE_RESPONSE_BUDGET_EXCEEDED')
    finish()
  }
  return proof
}
