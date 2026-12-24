import {
  AUDIT_CONTENT_MAX_BYTES,
  DECLARATION_COMPLETENESS_MAX_BYTES,
  DECLARATION_COMPLETENESS_PROFILE,
  type DeclarationCompletenessProof,
  type DeclarationCompletenessReason,
  type SourceAuditEvidenceArtifact,
  type SourceAuditFile,
  type SourceAuditFilePage,
} from '../symbol-index/auditEvidenceTypes.js'
import { assessDeclarationCompleteness, unsupportedDeclarationAssessment } from '../symbol-index/symbolExtractor.js'
import { declarationSelectedDomainDigest, validateSourceAuditFilePage } from '../symbol-index/validateAuditEvidence.js'

/** Derive the supplement only from the authenticated selected record and its live bytes. */
export function resolveAuditDeclarationCompleteness(
  artifact: SourceAuditEvidenceArtifact,
  page: SourceAuditFilePage,
  readAuthenticatedBytes: (file: SourceAuditFile) => Buffer | undefined,
  assertFresh: (file: NonNullable<SourceAuditFilePage['file']>) => void,
): SourceAuditFilePage {
  if (!page.file) return page
  const origin = page.file
  const { path } = origin
  const file = artifact.files.find(candidate => candidate.path === path)
  const finalize = (proof?: DeclarationCompletenessProof) => {
    const result = proof ? { ...page, declarationCompletenessProof: proof } : page
    if (proof) validateSourceAuditFilePage(result, artifact)
    assertFresh(origin)
    return result
  }
  if (artifact.schemaVersion !== '1.2.0' || !file || !file.contentSha256 ||
      file.sizeBytes === null || !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) ||
      (file.language !== 'typescript' && file.language !== 'javascript') ||
      (file.status !== 'parsed' && file.status !== 'partial')) return finalize()

  const identity = {
    schemaVersion: '1.0.0', profile: DECLARATION_COMPLETENESS_PROFILE,
    pathIdentityProfile: 'selected-source-path-v1', scope: 'named-top-level',
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: declarationSelectedDomainDigest(artifact), originFile: path,
    originContentSha256: file.contentSha256,
  } as const

  const unsupported = (reason: DeclarationCompletenessReason) =>
    finalize({ ...identity, ...unsupportedDeclarationAssessment(reason) })
  if (file.sizeBytes > AUDIT_CONTENT_MAX_BYTES) return unsupported('PROOF_BUDGET_EXCEEDED')
  const bytes = readAuthenticatedBytes(file)
  if (!bytes) return unsupported('PROOF_BUDGET_EXCEEDED')
  if (file.sizeBytes !== bytes.length) return unsupported('UNQUALIFIED_SOURCE_IDENTITY')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return unsupported('UNQUALIFIED_SOURCE_IDENTITY')
  }

  let assessment: ReturnType<typeof assessDeclarationCompleteness>
  try {
    assessment = assessDeclarationCompleteness(path, text, file.facts)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return unsupported('PROOF_BUDGET_EXCEEDED')
  }
  if (file.capabilities['source-ranges'] !== 'complete' &&
      (assessment.executableDeclarations.coverage === 'complete' || assessment.exportedNamedDeclarations.coverage === 'complete')) {
    return unsupported('INCOMPLETE_DECLARATION_EVIDENCE')
  }
  const proof = { ...identity, ...assessment }
  return Buffer.byteLength(JSON.stringify(proof)) <= DECLARATION_COMPLETENESS_MAX_BYTES
    ? finalize(proof) : unsupported('PROOF_BUDGET_EXCEEDED')
}
