import type { AuditImportTargetProof } from '../lookup/resolveAuditImportTarget.js'

/**
 * v1.15.0 KIT-FACTS-01 source-audit evidence contract (Batch 0).
 *
 * Pure, versioned type contract only. Nothing in this module produces,
 * reads, registers or writes `source-audit-evidence.json`; the runtime
 * producer, manifest registration and lookup selectors belong to later
 * batches. This contract adds a capability beside, and never replaces,
 * symbol-index schema 3, code-graph schema 1.1.0 or index manifest 1.0.0.
 */

export const SOURCE_AUDIT_SCHEMA_VERSION = '1.1.0'
export const SOURCE_AUDIT_ARTIFACT_KIND = 'my-dev-kit-v1-source-audit-evidence'
export const SOURCE_AUDIT_FILENAME = 'source-audit-evidence.json'

export const AUDIT_INVENTORY_PAGE_SIZE = 64
export const AUDIT_FACT_PAGE_SIZE = 128
export const AUDIT_LITERAL_MAX_CHARS = 256
/** Shared bound for selected raw test-content identity and exact-file occurrence retrieval. */
export const AUDIT_CONTENT_MAX_BYTES = 200000

export const SOURCE_AUDIT_ROLES = ['source', 'test', 'script', 'unknown'] as const
export type SourceAuditRole = (typeof SOURCE_AUDIT_ROLES)[number]

export const SOURCE_AUDIT_FILE_STATUSES = [
  'parsed',
  'partial',
  'file-level-only',
  'unsupported',
  'failed',
  'skipped',
] as const
export type SourceAuditFileStatus = (typeof SOURCE_AUDIT_FILE_STATUSES)[number]

export const SOURCE_AUDIT_FEATURE_SCHEMA_VERSION = '1.2.0'
export type SourceAuditSchemaVersion = typeof SOURCE_AUDIT_SCHEMA_VERSION | typeof SOURCE_AUDIT_FEATURE_SCHEMA_VERSION
export const DYNAMIC_OPERAND_FORMS = ['string-literal', 'qualified-string-binding', 'computed'] as const

export interface AmbientClassification {
  profile: 'typescript-ambient-stub-v1'
  contentSha256: string
  scope: 'entire-file'
  outcome: 'proven-ambient-only' | 'not-ambient-only' | 'undetermined'
  witnessFactIds: string[]
  reasonCode: 'EXECUTABLE_SYNTAX_PRESENT' | 'UNSUPPORTED_AMBIENT_PROFILE' | 'PARSE_UNCERTAINTY' | null
}

export const SOURCE_AUDIT_CAPABILITIES = [
  'declarations',
  'jvmDeclarations',
  'imports',
  'exports',
  'identifier-literals',
  'test-observations',
  'fixture-references',
  'process-observations',
  'api-client-calls',
  'source-ranges',
] as const
export type SourceAuditCapability = (typeof SOURCE_AUDIT_CAPABILITIES)[number]

export const SOURCE_AUDIT_CAPABILITY_STATUSES = [
  'complete',
  'partial',
  'unsupported',
  'failed',
  'not-applicable',
] as const
export type SourceAuditCapabilityStatus = (typeof SOURCE_AUDIT_CAPABILITY_STATUSES)[number]

export const SOURCE_AUDIT_FACT_KINDS = [
  'declaration',
  'import',
  'export',
  'identifier-literal',
  'test-observation',
  'fixture-reference',
  'process-observation',
  'api-client-call',
] as const
export type SourceAuditFactKind = (typeof SOURCE_AUDIT_FACT_KINDS)[number]

export const SOURCE_AUDIT_OBSERVATION_KINDS = [
  'test-title',
  'test-modifier-skip',
  'test-modifier-only',
  'embedded-test-command',
  'registry-id',
  'fixture-basename',
  'process-invocation',
  'process-option',
  'newline-split',
  'path-separator-split',
  'source-literal',
] as const
export type SourceAuditObservationKind = (typeof SOURCE_AUDIT_OBSERVATION_KINDS)[number]

export const SOURCE_AUDIT_EXTRACTION_METHODS = [
  'typescript-ast',
  'python-ast',
  'rust-tree-sitter',
  'java-lexical',
  'kotlin-lexical',
  'lexical',
  'metadata',
] as const
export type SourceAuditExtractionMethod = (typeof SOURCE_AUDIT_EXTRACTION_METHODS)[number]

export const SOURCE_AUDIT_VISIBILITIES = [
  'public',
  'internal',
  'protected',
  'private',
  'package',
  'module',
  'unknown',
] as const
export type SourceAuditVisibility = (typeof SOURCE_AUDIT_VISIBILITIES)[number]

export const SOURCE_AUDIT_EXPORT_ORIGINS = [
  'declared-export',
  're-export',
  'commonjs',
  'python-all',
  'python-convention',
  'visibility-inferred',
  'none',
  'unknown',
] as const
export type SourceAuditExportOrigin = (typeof SOURCE_AUDIT_EXPORT_ORIGINS)[number]

export const SOURCE_AUDIT_IMPORT_RESOLUTIONS = [
  'resolved-local',
  'ambiguous',
  'unresolved',
  'external',
  'outside-selected-roots',
  'observed',
] as const
export type SourceAuditImportResolution = (typeof SOURCE_AUDIT_IMPORT_RESOLUTIONS)[number]

export const SOURCE_AUDIT_HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'UNKNOWN'] as const
export const SOURCE_AUDIT_HTTP_CLIENT_KINDS = ['fetch', 'axios'] as const

export interface SourceAuditSpan {
  path: string
  startLine: number
  startColumn: number | null
  endLine: number | null
  endColumn: number | null
}

export interface JvmDeclarationIdentity {
  packageName: string
  qualifiedName: string
  role: 'type' | 'kotlin-top-level-function' | 'kotlin-top-level-property'
}

export interface JvmImportTarget {
  kind: 'java-type' | 'java-static-owner' | 'kotlin-direct' | 'unsupported'
  qualifiedName: string | null
}

export interface SourceAuditFact {
  id: string
  kind: SourceAuditFactKind | 'dynamic-import-expression'
  span: SourceAuditSpan
  operandSpan?: SourceAuditSpan
  operandForm?: (typeof DYNAMIC_OPERAND_FORMS)[number]
  literalImportFactId?: string
  extractionMethod: SourceAuditExtractionMethod
  name?: string
  jvmDeclaration?: JvmDeclarationIdentity
  jvmImportTarget?: JvmImportTarget
  observationKind?: SourceAuditObservationKind
  symbolId?: string
  declarationKind?: string
  ownerKey?: string | null
  visibility?: SourceAuditVisibility
  exported?: boolean | null
  exportOrigin?: SourceAuditExportOrigin
  sourceSpecifier?: string
  owningSymbolId?: string | null
  httpMethod?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'UNKNOWN'
  httpClientKind?: 'fetch' | 'axios'
  staticUrl?: string | null
  importedNames?: string[]
  importResolution?: SourceAuditImportResolution
  targetPaths?: string[]
  value?: string | null
  valueSha256?: string
  valueTruncated?: boolean
}

export interface SourceAuditFile {
  path: string
  language: string
  /** Missing means unknown; empty string is a positively qualified default package. */
  jvmPackageName?: string
  role: SourceAuditRole
  status: SourceAuditFileStatus
  contentSha256: string | null
  sizeBytes: number | null
  lineCount: number | null
  analyzerId: string | null
  capabilities: Record<SourceAuditCapability, SourceAuditCapabilityStatus> & { 'dynamic-import-expressions'?: SourceAuditCapabilityStatus; 'direct-test-modifiers'?: SourceAuditCapabilityStatus }
  ambientClassification?: AmbientClassification
  facts: SourceAuditFact[]
  warnings: string[]
  diagnostics: Array<{
    code: string
    message: string
    span: SourceAuditSpan | null
  }>
}

export interface SourceAuditEvidenceArtifact {
  artifactKind: typeof SOURCE_AUDIT_ARTIFACT_KIND
  schemaVersion: SourceAuditSchemaVersion
  producer: {
    packageName: '@dailephd/my-dev-kit'
    packageVersion: string
  }
  source: {
    projectRoot: string
    sourceRoots: string[]
    excludes: string[]
    symbolIndexSchemaVersion: '3'
    codeGraphSchemaVersion: '1.1.0'
    selectionFingerprint: string
    snapshotId: string
  }
  coverage: {
    selectedFileCount: number
    recordedFileCount: number
    unreadableFileCount: number
    excludedPathCount: number
    unsupportedFileCount: number
    inventoryComplete: boolean
    exclusionsAreExplicit: boolean
  }
  files: SourceAuditFile[]
}

export interface SourceAuditPageEnvelope {
  schemaVersion: SourceAuditSchemaVersion
  snapshotId: string
  pageIndex: number
  pageSize: number
  totalItems: number
  totalPages: number
  nextPageIndex: number | null
}

export interface SourceAuditInventoryPage extends SourceAuditPageEnvelope {
  mode: 'audit-files'
  coverage: SourceAuditEvidenceArtifact['coverage']
  files: Array<Omit<SourceAuditFile, 'facts' | 'diagnostics'>>
}

export interface SourceAuditFilePage extends SourceAuditPageEnvelope {
  mode: 'audit-file'
  status: 'found' | 'not-selected'
  file: Omit<SourceAuditFile, 'facts'> | null
  facts: SourceAuditFact[]
  testModifierProof?: TestModifierProof
  testModifierChainProof?: TestModifierChainProof
  declarationCompletenessProof?: DeclarationCompletenessProof
  powerShellReferenceOriginProof?: PowerShellReferenceOriginProof
}

export const POWERSHELL_REFERENCE_ORIGIN_CAPABILITY = 'FACTS03-POWERSHELL-REFERENCE-ORIGIN/1.0.0'
export const POWERSHELL_REFERENCE_ORIGIN_PROFILE = 'powershell-static-reference-origin-v1'
export const POWERSHELL_PARSER_ENGINE = 'System.Management.Automation.Language.Parser'
export const POWERSHELL_DESKTOP_ASSEMBLY = 'System.Management.Automation, Version=3.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'
export const POWERSHELL_REFERENCE_REASONS = [
  'PARSER_UNAVAILABLE', 'PARSER_UNQUALIFIED', 'UNSUPPORTED_ENCODING', 'UNSUPPORTED_PARSE_PROFILE',
  'PARSE_UNCERTAINTY', 'UNQUALIFIED_COMMAND_BINDING', 'UNQUALIFIED_PATH_BASE', 'UNQUALIFIED_PATH_BINDING',
  'UNSUPPORTED_REFERENCE_MECHANISM', 'UNQUALIFIED_PATH_IDENTITY', 'INCOMPLETE_REFERENCE_DOMAIN',
  'INCOMPLETE_SELECTION', 'REFERENCE_PREMISE_CHANGED', 'PROOF_BUDGET_EXCEEDED',
] as const
export type PowerShellReferenceReason = typeof POWERSHELL_REFERENCE_REASONS[number]
export const POWERSHELL_REFERENCE_MECHANISMS = [
  'direct-script', 'call-operator', 'dot-source', 'static-command', 'dynamic-command', 'unknown',
] as const

export interface PowerShellParserIdentity {
  engine: typeof POWERSHELL_PARSER_ENGINE
  version: string
  edition: 'Desktop'
  assemblyIdentity: string
  executableSha256: string
}

export interface PowerShellReferenceObservation {
  observationIndex: number
  commandSpan: ExactAuditSpan
  operandSpan: ExactAuditSpan | null
  mechanism: typeof POWERSHELL_REFERENCE_MECHANISMS[number]
  operand: string | null
  evaluationProfile: 'literal' | 'modeled-static-path' | 'unknown'
  qualification: 'complete' | 'partial' | 'unsupported'
  physicalState: 'present' | 'absent' | 'indeterminate'
  target: { path: string; contentSha256: string; sizeBytes: number; selectedInventoryRelation: 'selected' | 'outside-selection' | 'unknown' } | null
  selectedTargetUpperBound: string[] | null
  reasonCodes: PowerShellReferenceReason[]
}

export interface PowerShellReferenceOriginProof {
  schemaVersion: '1.0.0'
  profile: typeof POWERSHELL_REFERENCE_ORIGIN_PROFILE
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  originSizeBytes: number
  parser: PowerShellParserIdentity | null
  encoding: 'utf8' | 'utf8-bom' | 'unsupported' | 'unknown'
  resolutionPlatform: 'win32' | 'posix'
  observationCoverage: 'complete' | 'partial' | 'unsupported'
  observations: PowerShellReferenceObservation[]
  selectedTargetUpperBound: string[] | null
  premiseRefs: SourceReferencePremise[]
  reasonCodes: PowerShellReferenceReason[]
}

export const TEST_MODIFIER_PROOF_PROFILE = 'js-ts-playwright-direct-extended-modifiers-v1'
export const TEST_MODIFIER_PROOF_MAX_OBSERVATIONS = 1024
export const TEST_MODIFIER_PROOF_MAX_BYTES = 1024 * 1024
export const TEST_MODIFIER_PROOF_MAX_PATH_BYTES = 4096
export const TEST_MODIFIER_PROOF_REASONS = [
  'INCOMPLETE_SOURCE_ANALYSIS',
  'PROOF_BUDGET_EXCEEDED',
  'UNQUALIFIED_RUNNER_BINDING',
  'UNQUALIFIED_WRAPPER_REFERENCE',
  'UNRESOLVED_BINDING_USE',
  'UNSUPPORTED_MODIFIER_FORM',
] as const

export type TestModifierProofReason = (typeof TEST_MODIFIER_PROOF_REASONS)[number]
export type ExactAuditSpan = SourceAuditSpan & { startColumn: number; endLine: number; endColumn: number }

export const DECLARATION_COMPLETENESS_CAPABILITY = 'FACTS03-DECLARATION-COMPLETENESS/1.0.0'
export const DECLARATION_COMPLETENESS_PROFILE = 'js-ts-top-level-declaration-completeness-v1'
export const DECLARATION_COMPLETENESS_MAX_ENTRIES = 1024
export const DECLARATION_COMPLETENESS_MAX_BYTES = 1024 * 1024
export const DECLARATION_COMPLETENESS_REASONS = [
  'INCOMPLETE_DECLARATION_EVIDENCE',
  'MISSING_DECLARATION_FACT',
  'PARSE_UNCERTAINTY',
  'PROOF_BUDGET_EXCEEDED',
  'UNQUALIFIED_AMBIENT_REGION',
  'UNQUALIFIED_DECLARATION_BINDING',
  'UNQUALIFIED_EXPORT_ATTRIBUTION',
  'UNQUALIFIED_SOURCE_IDENTITY',
  'UNESTABLISHED_CONST_ENUM_RUNTIME',
  'UNSUPPORTED_DECLARATION_REGION',
  'UNSUPPORTED_EXECUTABLE_DECLARATION_REGION',
] as const

export const EXECUTABLE_DECLARATION_KINDS = ['class', 'const', 'enum', 'function', 'variable'] as const
export const EXPORTED_NAMED_DECLARATION_KINDS = [...EXECUTABLE_DECLARATION_KINDS, 'interface', 'type'] as const

export type DeclarationCompletenessReason = (typeof DECLARATION_COMPLETENESS_REASONS)[number]
export interface DeclarationCompletenessDimension {
  coverage: 'complete' | 'partial' | 'unsupported'
  witnessFactIds: string[]
  reasonCodes: DeclarationCompletenessReason[]
}

export type DeclarationRegionObservation = { span: ExactAuditSpan } & (
  | { classification: 'ambient' | 'type-only'; reasonCode: null }
  | { classification: 'unsupported'; reasonCode: DeclarationCompletenessReason }
)

export interface DeclarationCompletenessProof {
  schemaVersion: '1.0.0'
  profile: typeof DECLARATION_COMPLETENESS_PROFILE
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  scope: 'named-top-level'
  executableDeclarations: DeclarationCompletenessDimension
  exportedNamedDeclarations: DeclarationCompletenessDimension
  regionObservations: DeclarationRegionObservation[]
  reasonCodes: DeclarationCompletenessReason[]
}

export function compareDeclarationRegions(a: DeclarationRegionObservation, b: DeclarationRegionObservation): number {
  const span = a.span.startLine - b.span.startLine || a.span.startColumn - b.span.startColumn ||
    a.span.endLine - b.span.endLine || a.span.endColumn - b.span.endColumn
  const left = a.reasonCode ?? a.classification
  const right = b.reasonCode ?? b.classification
  return span || (left < right ? -1 : left > right ? 1 : 0)
}

export const RESOURCE_REFERENCE_CAPABILITY = 'FACTS03-RESOURCE-REFERENCE/1.0.0'
export const RESOURCE_REFERENCE_PROFILE = 'js-ts-resource-reference-v1'
export const RESOURCE_REFERENCE_REASON_CODES = [
  'UNQUALIFIED_RESOURCE_REFERENCE', 'UNSUPPORTED_RESOURCE_KIND', 'UNQUALIFIED_CONFIGURATION',
  'UNQUALIFIED_RESOURCE_ROUTE', 'UNQUALIFIED_MAPPING_TARGET', 'UNQUALIFIED_PATH_IDENTITY',
  'RESOURCE_PROBE_FAILED', 'RESOURCE_CONTENT_IDENTITY_UNAVAILABLE', 'INCOMPLETE_SELECTION',
  'RECORDED_TARGET_CONFLICT', 'REFERENCE_PREMISE_CHANGED', 'REFERENCE_RESPONSE_BUDGET_EXCEEDED',
] as const

export type ResourceReferenceReason = typeof RESOURCE_REFERENCE_REASON_CODES[number]

export type ResourceCandidateObservation = { path: string } & (
  | { state: 'file'; contentSha256: string; sizeBytes: number }
  | { state: 'absent' | 'directory' | 'unknown'; contentSha256: null; sizeBytes: null }
)

export interface ResourceReferenceProof {
  schemaVersion: '1.0.0'
  profile: typeof RESOURCE_REFERENCE_PROFILE
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  importFactId: string
  originSpan: ExactAuditSpan
  sourceSpecifier: string
  resolutionPlatform: 'win32' | 'posix'
  resolutionMode: 'legacy' | 'bundler-esm' | 'nodenext-esm' | null
  routeKind: 'relative' | 'configured' | 'unknown'
  resourceKind: 'json' | 'css' | 'unknown'
  candidateObservations: ResourceCandidateObservation[]
  routeComplete: boolean
  physicalState: 'present' | 'absent' | 'indeterminate'
  target: {
    path: string
    contentSha256: string
    sizeBytes: number
    selectedInventoryRelation: 'selected' | 'outside-selection' | 'unknown'
  } | null
  selectedExecutableTargetUpperBound: [] | null
  loaderSemantics: 'not-established'
  premiseRefs: SourceReferencePremise[]
  reasonCodes: ResourceReferenceReason[]
}

export const PACKAGE_REFERENCE_CAPABILITY = 'FACTS03-PACKAGE-REFERENCE/1.0.0'
export const PACKAGE_REFERENCE_PROFILE = 'js-ts-package-reference-v1'
export const PACKAGE_REFERENCE_REASON_CODES = [
  'UNQUALIFIED_CONFIGURATION', 'UNSUPPORTED_RESOLUTION_MODE', 'UNQUALIFIED_REFERENCE_KIND',
  'UNQUALIFIED_LOCAL_SHADOWING', 'UNQUALIFIED_PACKAGE_SCOPE', 'UNQUALIFIED_PACKAGE_IDENTITY',
  'UNSUPPORTED_PACKAGE_ROUTE', 'UNSUPPORTED_PACKAGE_CONDITION', 'COMPILER_ROUTE_UNRESOLVED',
  'VALUE_ROUTE_UNRESOLVED', 'UNQUALIFIED_PATH_IDENTITY', 'INCOMPLETE_SELECTION',
  'RECORDED_TARGET_CONFLICT', 'REFERENCE_PREMISE_CHANGED', 'REFERENCE_RESPONSE_BUDGET_EXCEEDED',
] as const

export type PackageReferenceReason = typeof PACKAGE_REFERENCE_REASON_CODES[number]

export interface SourceReferencePremise {
  role: 'config' | 'package-metadata' | 'candidate' | 'path'
  path: string
  state: 'absent' | 'file' | 'directory'
  contentSha256: string | null
}

export type PackageReferenceRoute =
  | { role: 'compiler' | 'value'; status: 'indeterminate'; reasonCode: PackageReferenceReason }
  | { role: 'value'; status: 'qualified'; entryKind: 'builtin'; builtinSpecifier: string }
  | ({ status: 'qualified'; path: string; contentSha256: string; selectedDomainRelation: 'selected' | 'outside-selection' | 'unknown' } &
    ({ role: 'compiler'; entryKind: 'source' | 'declaration' } | { role: 'value'; entryKind: 'value' }))

export interface PackageReferenceProof {
  schemaVersion: '1.0.0'
  profile: typeof PACKAGE_REFERENCE_PROFILE
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  importFactId: string
  originSpan: ExactAuditSpan
  sourceSpecifier: string
  resolutionPlatform: 'win32' | 'posix'
  resolutionMode: 'bundler-esm' | 'nodenext-esm' | null
  compilerVersion: string
  nodeVersion: string
  referenceKind: 'type-only' | 'value-bearing' | 'unknown'
  routeKind: 'configured-local' | 'package-imports' | 'package-self-reference' | 'installed-package' | 'node-builtin' | 'unknown'
  packageScope: string | null
  packageName: string | null
  packageRoot: string | null
  packageVersion: string | null
  routes: PackageReferenceRoute[]
  routeCompleteness: 'complete' | 'partial' | 'unsupported'
  selectedTargetUpperBound: string[] | null
  premiseRefs: SourceReferencePremise[]
  reasonCodes: PackageReferenceReason[]
}

export const DESTINATION_DOMAIN_CAPABILITY = 'FACTS03-DESTINATION-DOMAIN/1.0.0'
export const DESTINATION_DOMAIN_PROFILE = 'js-ts-finite-destination-domain-v1'
export const DESTINATION_DOMAIN_REASONS = [
  'UNSUPPORTED_EXPRESSION', 'UNKNOWN_RUNTIME_VALUE', 'UNQUALIFIED_BINDING', 'UNSUPPORTED_PATH_OPERATION',
  'PATH_IDENTITY_UNCERTAIN', 'INCOMPLETE_REFERENCE_PROFILE', 'DOMAIN_LIMIT_EXCEEDED', 'QUERY_BUDGET_EXCEEDED',
  'UNQUALIFIED_DESTINATION', 'UNSUPPORTED_RUNTIME_SPECIFIER', 'STATIC_MODEL_ONLY', 'INCOMPLETE_SELECTION',
  'REFERENCE_PREMISE_CHANGED', 'RECORDED_TARGET_CONFLICT',
] as const
export type DestinationDomainReason = typeof DESTINATION_DOMAIN_REASONS[number]

type ReferenceIdentityFields = 'schemaVersion' | 'profile' | 'pathIdentityProfile' | 'snapshotId' |
  'selectionFingerprint' | 'selectedDomainDigest' | 'originFile' | 'originContentSha256' |
  'importFactId' | 'originSpan' | 'sourceSpecifier' | 'resolutionPlatform'
export type PackageRouteEvidence = Omit<PackageReferenceProof, ReferenceIdentityFields | 'premiseRefs'>
export type ResourceRouteEvidence = Omit<ResourceReferenceProof, ReferenceIdentityFields | 'premiseRefs'>

export interface DestinationOperandPremise {
  type: 'source-span'
  filePath: string
  contentSha256: string
  span: SourceAuditSpan
  role: 'operand' | 'binding' | 'operation' | 'guard'
}

export type DestinationPhysicalEntry = ResourceCandidateObservation & {
  entryKind: 'source' | 'declaration' | 'value' | 'json' | 'css' | 'unknown'
  selectedInventoryRelation: 'selected' | 'outside-selection' | 'unknown'
}

export interface DestinationAlternative {
  alternativeIndex: number
  value: string
  valueKind: 'module-specifier' | 'physical-path' | 'file-url'
  premiseIndexes: number[]
  destinationKind: 'selected-source' | 'package' | 'resource' | 'builtin' | 'unknown'
  qualification: 'complete' | 'partial' | 'unsupported'
  selectedSourceWitnesses: { path: string; contentSha256: string }[]
  physicalEntries: DestinationPhysicalEntry[]
  selectedTargetUpperBound: string[] | null
  resolutionPremiseRefs: SourceReferencePremise[]
  routeEvidence: ({ kind: 'package' } & PackageRouteEvidence) | ({ kind: 'resource' } & ResourceRouteEvidence) | null
  reasonCodes: DestinationDomainReason[]
}

export interface DestinationDomainProof {
  schemaVersion: '1.0.0'
  profile: typeof DESTINATION_DOMAIN_PROFILE
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  importExpressionFactId: string
  originSpan: ExactAuditSpan
  operandSpan: ExactAuditSpan
  resolutionPlatform: 'win32' | 'posix'
  evaluationProfile: 'bounded-string' | 'bounded-static-path' | 'mixed' | 'unknown'
  operandCompleteness: 'complete' | 'modeled' | 'incomplete'
  operandPremiseRefs: DestinationOperandPremise[]
  alternatives: DestinationAlternative[]
  selectedTargetUpperBound: string[] | null
  reasonCodes: DestinationDomainReason[]
}

export interface TestModifierObservation {
  modifier: 'skip' | 'only'
  calleeSpan: ExactAuditSpan
  callSpan: ExactAuditSpan
}

export interface TestModifierRunnerBinding {
  kind: 'direct-playwright' | 'local-extended-playwright' | 'imported-extended-playwright'
  localName: 'test'
  bindingSpan: ExactAuditSpan
  baseLocalName: string
  baseImportSpan: ExactAuditSpan
  extensionSpan: ExactAuditSpan | null
  wrapper: {
    path: string
    contentSha256: string
    exportBindingSpan: ExactAuditSpan
    importTargetProof: AuditImportTargetProof
  } | null
}

export interface TestModifierProof {
  schemaVersion: '1.0.0'
  profile: typeof TEST_MODIFIER_PROOF_PROFILE
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  coverage: 'complete' | 'partial'
  runnerBinding: TestModifierRunnerBinding
  observations: TestModifierObservation[]
  reasonCodes: TestModifierProofReason[]
}

export const TEST_MODIFIER_CHAIN_CAPABILITY = 'FACTS03-PLAYWRIGHT-BINDING-CHAIN/1.0.0'
export const TEST_MODIFIER_CHAIN_PROFILE = 'js-ts-playwright-binding-chain-modifiers-v1'
export const TEST_MODIFIER_CHAIN_MAX_TRANSITIONS = 32
export const TEST_MODIFIER_CHAIN_MAX_FILES = 64
export const TEST_MODIFIER_CHAIN_REASONS = [
  ...TEST_MODIFIER_PROOF_REASONS,
  'UNQUALIFIED_EXPORT_TRANSITION',
  'RUNNER_BINDING_CYCLE',
  'REFERENCE_PREMISE_CHANGED',
] as const

export type TestModifierChainReason = (typeof TEST_MODIFIER_CHAIN_REASONS)[number]

export interface TestModifierBindingIdentity {
  path: string
  name: string
  bindingKind: 'local' | 'exported'
  span: ExactAuditSpan
}

type TestModifierBindingTransition = {
  fromBinding: TestModifierBindingIdentity
  toBinding: TestModifierBindingIdentity
}

export type TestModifierChainTransition = TestModifierBindingTransition & (
  | { kind: 'extend'; initializerSpan: ExactAuditSpan; receiverSpan: ExactAuditSpan }
  | { kind: 'local-export'; exportSpan: ExactAuditSpan; exportFactId: string }
  | { kind: 'import'; importSpan: ExactAuditSpan; importFactId: string; importTargetProof: AuditImportTargetProof }
  | { kind: 're-export'; exportSpan: ExactAuditSpan; exportFactId: string; importTargetProof: AuditImportTargetProof }
)

export interface TestModifierChain {
  chainIndex: number
  root: {
    binding: TestModifierBindingIdentity
    importFactId: string
    sourceSpecifier: '@playwright/test'
    importedName: 'test'
  }
  transitions: TestModifierChainTransition[]
  consumerBinding: TestModifierBindingIdentity
}

export interface TestModifierChainProof {
  schemaVersion: '1.0.0'
  profile: typeof TEST_MODIFIER_CHAIN_PROFILE
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  coverage: 'complete' | 'partial' | 'unsupported'
  participatingFiles: Array<{ path: string; contentSha256: string; sizeBytes: number }>
  chains: TestModifierChain[]
  observations: Array<TestModifierObservation & { chainIndex: number }>
  reasonCodes: TestModifierChainReason[]
}

export function compareTestModifierObservations(a: TestModifierObservation, b: TestModifierObservation): number {
  return a.calleeSpan.startLine - b.calleeSpan.startLine ||
    a.calleeSpan.startColumn - b.calleeSpan.startColumn ||
    a.calleeSpan.endLine - b.calleeSpan.endLine ||
    a.calleeSpan.endColumn - b.calleeSpan.endColumn ||
    (a.modifier < b.modifier ? -1 : a.modifier > b.modifier ? 1 : 0)
}
