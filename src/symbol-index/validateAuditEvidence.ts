/**
 * v1.15.0 Batch 0: pure structural validators for the source-audit evidence
 * contract and its lookup page envelopes.
 *
 * These functions never read files, open indexes, check
 * freshness against a live repository, execute user code, or decide an audit
 * verdict. Structural validity is not proof that an artifact matches a live
 * repository; those responsibilities belong to later batches.
 */

import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { parseDeclarationNodeId } from './declarationIdentity.js'
import { qualifySourceReference, relativeCandidate } from '../lookup/resolveAuditImportTarget.js'
import {
  DYNAMIC_OPERAND_FORMS,
  compareDeclarationRegions,
  DECLARATION_COMPLETENESS_MAX_BYTES,
  DECLARATION_COMPLETENESS_MAX_ENTRIES,
  DECLARATION_COMPLETENESS_PROFILE,
  DECLARATION_COMPLETENESS_REASONS,
  EXECUTABLE_DECLARATION_KINDS,
  EXPORTED_NAMED_DECLARATION_KINDS,
  AUDIT_FACT_PAGE_SIZE,
  AUDIT_CONTENT_MAX_BYTES,
  AUDIT_INVENTORY_PAGE_SIZE,
  AUDIT_LITERAL_MAX_CHARS,
  SOURCE_AUDIT_ARTIFACT_KIND,
  SOURCE_AUDIT_CAPABILITIES,
  SOURCE_AUDIT_CAPABILITY_STATUSES,
  SOURCE_AUDIT_EXPORT_ORIGINS,
  SOURCE_AUDIT_EXTRACTION_METHODS,
  SOURCE_AUDIT_FACT_KINDS,
  SOURCE_AUDIT_FILE_STATUSES,
  SOURCE_AUDIT_HTTP_CLIENT_KINDS,
  SOURCE_AUDIT_HTTP_METHODS,
  SOURCE_AUDIT_IMPORT_RESOLUTIONS,
  SOURCE_AUDIT_OBSERVATION_KINDS,
  SOURCE_AUDIT_ROLES,
  SOURCE_AUDIT_SCHEMA_VERSION,
  SOURCE_AUDIT_VISIBILITIES,
  compareTestModifierObservations,
  TEST_MODIFIER_PROOF_MAX_BYTES,
  TEST_MODIFIER_PROOF_MAX_OBSERVATIONS,
  TEST_MODIFIER_PROOF_MAX_PATH_BYTES,
  TEST_MODIFIER_PROOF_PROFILE,
  TEST_MODIFIER_PROOF_REASONS,
  TEST_MODIFIER_CHAIN_MAX_FILES,
  TEST_MODIFIER_CHAIN_MAX_TRANSITIONS,
  TEST_MODIFIER_CHAIN_PROFILE,
  TEST_MODIFIER_CHAIN_REASONS,
  PACKAGE_REFERENCE_PROFILE,
  PACKAGE_REFERENCE_REASON_CODES,
  RESOURCE_REFERENCE_PROFILE,
  RESOURCE_REFERENCE_REASON_CODES,
  DESTINATION_DOMAIN_PROFILE,
  DESTINATION_DOMAIN_REASONS,
  POWERSHELL_DESKTOP_ASSEMBLY,
  POWERSHELL_PARSER_ENGINE,
  POWERSHELL_REFERENCE_MECHANISMS,
  POWERSHELL_REFERENCE_ORIGIN_PROFILE,
  POWERSHELL_REFERENCE_REASONS,
} from './auditEvidenceTypes.js'
import type {
  SourceAuditCapability,
  SourceAuditEvidenceArtifact,
  SourceAuditFile,
  SourceAuditFact,
  SourceAuditFactKind,
  SourceAuditFilePage,
  SourceAuditInventoryPage,
  ExactAuditSpan,
  TestModifierObservation,
  TestModifierBindingIdentity,
  PackageReferenceProof,
  ResourceReferenceProof,
  DestinationDomainProof,
  DeclarationRegionObservation,
} from './auditEvidenceTypes.js'

const ERROR_PREFIX = 'INVALID_SOURCE_AUDIT_EVIDENCE'
const MAX_MESSAGE_CHARS = 240
const MAX_PATH_CHARS = 1024
const MAX_TEXT_CHARS = 4096
const SHA256_PATTERN = /^[0-9a-f]{64}$/

type Obj = Record<string, unknown>

function fail(path: string, reason: string): never {
  throw new Error(`${ERROR_PREFIX}: ${path} ${reason}`.slice(0, MAX_MESSAGE_CHARS))
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireObj(value: unknown, path: string): Obj {
  if (!isObj(value)) fail(path, 'must be an object')
  return value
}

function requireClosed(obj: Obj, path: string, allowed: readonly string[], required: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`${path}.${key}`, 'is not an allowed field')
  }
  for (const key of required) {
    if (!(key in obj) || obj[key] === undefined) fail(`${path}.${key}`, 'is required')
  }
}

function requireArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, 'must be an array')
  return value
}

function requireText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT_CHARS) {
    fail(path, 'must be a non-empty bounded string')
  }
  return value
}

function requireBool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be a boolean')
  return value
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function requireNonNegInt(value: unknown, path: string): number {
  if (!isNonNegInt(value)) fail(path, 'must be a nonnegative integer')
  return value
}

function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(path, 'is not an allowed value')
  }
  return value as T
}

function isCanonicalPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_CHARS) return false
  if (value.includes('\\') || value.startsWith('/') || value.endsWith('/') || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

function requirePath(value: unknown, path: string): string {
  if (!isCanonicalPath(value)) fail(path, 'must be a canonical root-relative forward-slash path')
  return value
}

function requireSha(value: unknown, path: string): string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) fail(path, 'must be a lowercase SHA-256 hex string')
  return value
}

function requireNullable<T>(value: unknown, path: string, check: (v: unknown, p: string) => T): T | null {
  return value === null ? null : check(value, path)
}

function requireStringArray(value: unknown, path: string, unique: boolean): string[] {
  const arr = requireArray(value, path)
  const seen = new Set<string>()
  arr.forEach((item, i) => {
    const text = requireText(item, `${path}[${i}]`)
    if (unique) {
      if (seen.has(text)) fail(`${path}[${i}]`, 'is duplicated')
      seen.add(text)
    }
  })
  return arr as string[]
}

function validateSpan(value: unknown, path: string, expectedPath: string): void {
  const span = requireObj(value, path)
  requireClosed(span, path, ['path', 'startLine', 'startColumn', 'endLine', 'endColumn'], [
    'path',
    'startLine',
    'startColumn',
    'endLine',
    'endColumn',
  ])
  if (requirePath(span.path, `${path}.path`) !== expectedPath) fail(`${path}.path`, 'must match the owning file path')
  const startLine = span.startLine
  if (typeof startLine !== 'number' || !Number.isInteger(startLine) || startLine < 1) {
    fail(`${path}.startLine`, 'must be a positive integer')
  }
  const startColumn = requireNullable(span.startColumn, `${path}.startColumn`, requireNonNegInt)
  const endLine = requireNullable(span.endLine, `${path}.endLine`, requireNonNegInt)
  const endColumn = requireNullable(span.endColumn, `${path}.endColumn`, requireNonNegInt)
  if (endLine !== null && endLine < startLine) fail(`${path}.endLine`, 'must not precede startLine')
  if (endColumn !== null && endLine === null) fail(`${path}.endColumn`, 'requires endLine')
  if (endLine === startLine && startColumn !== null && endColumn !== null && endColumn < startColumn) {
    fail(`${path}.endColumn`, 'must not precede startColumn on the same line')
  }
}

// --- facts -----------------------------------------------------------------

const FACT_CAPABILITY: Record<SourceAuditFactKind, SourceAuditCapability> = {
  declaration: 'declarations',
  import: 'imports',
  export: 'exports',
  'identifier-literal': 'identifier-literals',
  'test-observation': 'test-observations',
  'fixture-reference': 'fixture-references',
  'process-observation': 'process-observations',
  'api-client-call': 'api-client-calls',
}

const FACT_COMMON = ['id', 'kind', 'span', 'extractionMethod']
const LITERAL_FIELDS = ['name', 'observationKind', 'value', 'valueSha256', 'valueTruncated', 'owningSymbolId']

const FACT_FIELDS: Record<SourceAuditFactKind, { allowed: string[]; required: string[] }> = {
  declaration: {
    allowed: ['name', 'symbolId', 'declarationKind', 'ownerKey', 'visibility', 'exported', 'exportOrigin', 'owningSymbolId', 'jvmDeclaration'],
    required: ['name', 'declarationKind'],
  },
  import: {
    allowed: ['name', 'sourceSpecifier', 'importedNames', 'importResolution', 'targetPaths', 'owningSymbolId', 'jvmImportTarget'],
    required: ['sourceSpecifier', 'importResolution'],
  },
  export: {
    allowed: ['name', 'symbolId', 'visibility', 'exported', 'exportOrigin', 'sourceSpecifier', 'owningSymbolId'],
    required: ['name', 'exportOrigin'],
  },
  'identifier-literal': { allowed: LITERAL_FIELDS, required: ['value'] },
  'test-observation': { allowed: LITERAL_FIELDS, required: ['observationKind'] },
  'fixture-reference': { allowed: LITERAL_FIELDS, required: ['observationKind', 'value'] },
  'process-observation': { allowed: LITERAL_FIELDS, required: ['observationKind'] },
  'api-client-call': {
    allowed: ['name', 'httpMethod', 'httpClientKind', 'staticUrl', 'owningSymbolId'],
    required: ['httpMethod', 'httpClientKind'],
  },
}

function validateFact(
  value: unknown,
  path: string,
  filePath: string,
  capabilities: Record<string, unknown>,
): Obj {
  const fact = requireObj(value, path)
  if (fact.kind === 'dynamic-import-expression' && 'dynamic-import-expressions' in capabilities) {
    const keys = [...FACT_COMMON, 'operandForm', 'operandSpan']
    requireClosed(fact, path, [...keys, 'literalImportFactId'], keys)
    requireText(fact.id, `${path}.id`)
    validateSpan(fact.span, `${path}.span`, filePath)
    validateSpan(fact.operandSpan, `${path}.operandSpan`, filePath)
    requireOneOf(fact.operandForm, DYNAMIC_OPERAND_FORMS, `${path}.operandForm`)
    if (fact.extractionMethod !== 'typescript-ast') fail(path, 'requires TypeScript AST evidence')
    if (!['complete', 'partial'].includes(String(capabilities['dynamic-import-expressions']))) fail(path, 'requires dynamic-import-expressions coverage')
    if (fact.literalImportFactId !== undefined) {
      requireText(fact.literalImportFactId, `${path}.literalImportFactId`)
      if (fact.operandForm === 'computed') fail(path, 'computed operands cannot link an ordinary import')
    }
    const call = fact.span as Obj
    const operand = fact.operandSpan as Obj
    const compare = (line: unknown, col: unknown, otherLine: unknown, otherCol: unknown) =>
      Number(line) - Number(otherLine) || Number(col) - Number(otherCol)
    if (compare(operand.startLine, operand.startColumn, call.startLine, call.startColumn) <= 0 ||
        (call.endLine !== null && (operand.endLine === null || compare(operand.endLine, operand.endColumn, call.endLine, call.endColumn) > 0))) {
      fail(path, 'operand must be nested in its call')
    }
    return fact
  }
  const kind = requireOneOf(fact.kind, SOURCE_AUDIT_FACT_KINDS, `${path}.kind`)
  const fields = FACT_FIELDS[kind]
  requireClosed(fact, path, [...FACT_COMMON, ...fields.allowed], [...FACT_COMMON, ...fields.required])
  if (kind === 'declaration') {
    if (fact.declarationKind !== 'ambient-module') {
      requireText(fact.symbolId, `${path}.symbolId`)
    } else if (fact.symbolId !== undefined || fact.extractionMethod !== 'typescript-ast') {
      fail(path, 'ambient modules require TypeScript AST evidence without a graph symbol')
    }
  }
  requireText(fact.id, `${path}.id`)
  validateSpan(fact.span, `${path}.span`, filePath)
  requireOneOf(fact.extractionMethod, SOURCE_AUDIT_EXTRACTION_METHODS, `${path}.extractionMethod`)

  const capabilityStatus = capabilities[FACT_CAPABILITY[kind]]
  if (capabilityStatus !== 'complete' && capabilityStatus !== 'partial') {
    fail(path, `kind ${kind} requires its capability to be complete or partial`)
  }

  if (fact.name !== undefined) requireText(fact.name, `${path}.name`)
  if (fact.jvmDeclaration !== undefined) {
    const identity = requireObj(fact.jvmDeclaration, `${path}.jvmDeclaration`)
    requireClosed(identity, `${path}.jvmDeclaration`, ['packageName', 'qualifiedName', 'role'], ['packageName', 'qualifiedName', 'role'])
    validateJvmName(identity.packageName, `${path}.jvmDeclaration.packageName`, true)
    validateJvmName(identity.qualifiedName, `${path}.jvmDeclaration.qualifiedName`)
    requireOneOf(identity.role, ['type', 'kotlin-top-level-function', 'kotlin-top-level-property'], `${path}.jvmDeclaration.role`)
    const prefix = identity.packageName === '' ? '' : `${identity.packageName}.`
    const qualified = identity.qualifiedName as string
    if (!qualified.startsWith(prefix) || qualified.slice(prefix.length).split('.').at(-1) !== fact.name) fail(path, 'JVM declaration identity must match its package and declared name')
    if (fact.ownerKey && qualified.slice(prefix.length).split('.').length < 2) fail(path, 'nested JVM declaration requires its enclosing owner identity')
    if (typeof fact.ownerKey === 'string') {
      const owners = fact.ownerKey.split('/').slice(1).map((part) => part.slice(part.indexOf(':') + 1))
      if (qualified !== [identity.packageName, ...owners, fact.name].filter(Boolean).join('.')) fail(path, 'JVM declaration identity must preserve its exact enclosing owner chain')
    }
    if (!fact.ownerKey && qualified.slice(prefix.length) !== fact.name) fail(path, 'top-level JVM declaration must have no enclosing owner')
    if (identity.role !== 'type' && fact.ownerKey) fail(path, 'Kotlin top-level roles cannot have an enclosing owner')
  }
  if (fact.jvmImportTarget !== undefined) {
    const target = requireObj(fact.jvmImportTarget, `${path}.jvmImportTarget`)
    requireClosed(target, `${path}.jvmImportTarget`, ['kind', 'qualifiedName'], ['kind', 'qualifiedName'])
    requireOneOf(target.kind, ['java-type', 'java-static-owner', 'kotlin-direct', 'unsupported'], `${path}.jvmImportTarget.kind`)
    if (target.qualifiedName !== null) validateJvmName(target.qualifiedName, `${path}.jvmImportTarget.qualifiedName`)
    if (target.kind === 'unsupported' && target.qualifiedName !== null) fail(path, 'unsupported JVM target cannot claim a qualified name')
  }
  if (fact.observationKind !== undefined) {
    requireOneOf(fact.observationKind, SOURCE_AUDIT_OBSERVATION_KINDS, `${path}.observationKind`)
  }
  if (fact.symbolId !== undefined) requireText(fact.symbolId, `${path}.symbolId`)
  if (fact.declarationKind !== undefined) requireText(fact.declarationKind, `${path}.declarationKind`)
  if (fact.ownerKey !== undefined) requireNullable(fact.ownerKey, `${path}.ownerKey`, requireText)
  if (fact.visibility !== undefined) requireOneOf(fact.visibility, SOURCE_AUDIT_VISIBILITIES, `${path}.visibility`)
  if (fact.exported !== undefined) requireNullable(fact.exported, `${path}.exported`, requireBool)
  if (fact.exportOrigin !== undefined) requireOneOf(fact.exportOrigin, SOURCE_AUDIT_EXPORT_ORIGINS, `${path}.exportOrigin`)
  if (fact.sourceSpecifier !== undefined) requireText(fact.sourceSpecifier, `${path}.sourceSpecifier`)
  if (fact.owningSymbolId !== undefined) requireNullable(fact.owningSymbolId, `${path}.owningSymbolId`, requireText)
  if (fact.httpMethod !== undefined) requireOneOf(fact.httpMethod, SOURCE_AUDIT_HTTP_METHODS, `${path}.httpMethod`)
  if (fact.httpClientKind !== undefined) {
    requireOneOf(fact.httpClientKind, SOURCE_AUDIT_HTTP_CLIENT_KINDS, `${path}.httpClientKind`)
  }
  if (fact.staticUrl !== undefined) requireNullable(fact.staticUrl, `${path}.staticUrl`, requireText)
  if (fact.importedNames !== undefined) requireStringArray(fact.importedNames, `${path}.importedNames`, false)
  if (fact.importResolution !== undefined) {
    requireOneOf(fact.importResolution, SOURCE_AUDIT_IMPORT_RESOLUTIONS, `${path}.importResolution`)
  }
  if (fact.targetPaths !== undefined) {
    const targets = requireArray(fact.targetPaths, `${path}.targetPaths`)
    const seen = new Set<string>()
    targets.forEach((target, i) => {
      const p = requirePath(target, `${path}.targetPaths[${i}]`)
      if (seen.has(p)) fail(`${path}.targetPaths[${i}]`, 'is duplicated')
      seen.add(p)
    })
  }
  if (kind === 'import') {
    const resolution = fact.importResolution
    const count = Array.isArray(fact.targetPaths) ? fact.targetPaths.length : 0
    if (resolution === 'resolved-local' && count === 0) fail(`${path}.targetPaths`, 'is required for resolved-local imports')
    if (resolution !== 'resolved-local' && resolution !== 'ambiguous' && count > 0) {
      fail(`${path}.targetPaths`, 'is only allowed for resolved-local or ambiguous imports')
    }
  }

  validateLiteral(fact, path)
  return fact
}

function validateLiteral(fact: Obj, path: string): void {
  const { value, valueSha256, valueTruncated } = fact
  if (value !== undefined) requireNullable(value, `${path}.value`, (v, p) => {
    if (typeof v !== 'string') fail(p, 'must be a string or null')
    return v
  })
  if (valueSha256 !== undefined) requireSha(valueSha256, `${path}.valueSha256`)
  if (valueTruncated !== undefined) requireBool(valueTruncated, `${path}.valueTruncated`)
  if (valueTruncated === true) {
    // A known oversized literal exposes no prefix: value is null and valueSha256 identifies the exact original.
    if (value !== null) fail(`${path}.value`, 'must be null when valueTruncated is true (no prefix is exposed)')
    if (valueSha256 === undefined) fail(`${path}.valueSha256`, 'is required when valueTruncated is true')
    return
  }
  if (valueTruncated !== undefined && value === undefined) fail(`${path}.value`, 'is required when valueTruncated is set')
  if (typeof value === 'string' && value.length > AUDIT_LITERAL_MAX_CHARS) {
    fail(`${path}.value`, `exceeds ${AUDIT_LITERAL_MAX_CHARS} characters without valueTruncated`)
  }
}

function compareFacts(a: Obj, b: Obj): number {
  const sa = a.span as Obj
  const sb = b.span as Obj
  const line = (sa.startLine as number) - (sb.startLine as number)
  if (line !== 0) return line
  const col = ((sa.startColumn as number | null) ?? -1) - ((sb.startColumn as number | null) ?? -1)
  if (col !== 0) return col
  const ia = a.id as string
  const ib = b.id as string
  return ia < ib ? -1 : ia > ib ? 1 : 0
}

function validateFacts(value: unknown, path: string, filePath: string, capabilities: Record<string, unknown>): Obj[] {
  const arr = requireArray(value, path)
  const facts = arr.map((item, i) => validateFact(item, `${path}[${i}]`, filePath, capabilities))
  for (let i = 1; i < facts.length; i++) {
    if (compareFacts(facts[i - 1] as Obj, facts[i] as Obj) >= 0) {
      fail(`${path}[${i}]`, 'is out of order or duplicated (expected ascending line, column, id)')
    }
  }
  return facts
}

// --- files -----------------------------------------------------------------

type FileMode = 'full' | 'inventory' | 'file-page'

const FILE_BASE_KEYS = [
  'path',
  'language',
  'role',
  'status',
  'contentSha256',
  'sizeBytes',
  'lineCount',
  'analyzerId',
  'capabilities',
  'warnings',
]

function validateJvmName(value: unknown, path: string, allowDefault = false): void {
  if (typeof value !== 'string' || !(allowDefault && value === '') && !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value)) fail(path, 'must be a qualified JVM identifier')
}

function validateFileRecord(value: unknown, path: string, mode: FileMode, feature = false): Obj {
  const file = requireObj(value, path)
  const extra = mode === 'full' ? ['facts', 'diagnostics'] : mode === 'file-page' ? ['diagnostics'] : []
  requireClosed(file, path, [...FILE_BASE_KEYS, ...extra, 'jvmPackageName', ...(feature ? ['ambientClassification'] : [])], [...FILE_BASE_KEYS, ...extra])
  if (file.jvmPackageName !== undefined) validateJvmName(file.jvmPackageName, `${path}.jvmPackageName`, true)
  const filePath = requirePath(file.path, `${path}.path`)
  requireText(file.language, `${path}.language`)
  requireOneOf(file.role, SOURCE_AUDIT_ROLES, `${path}.role`)
  const status = requireOneOf(file.status, SOURCE_AUDIT_FILE_STATUSES, `${path}.status`)
  requireNullable(file.contentSha256, `${path}.contentSha256`, requireSha)
  requireNullable(file.sizeBytes, `${path}.sizeBytes`, requireNonNegInt)
  requireNullable(file.lineCount, `${path}.lineCount`, requireNonNegInt)
  requireNullable(file.analyzerId, `${path}.analyzerId`, requireText)

  const capabilities = requireObj(file.capabilities, `${path}.capabilities`)
  const capabilityKeys = feature ? [...SOURCE_AUDIT_CAPABILITIES, 'dynamic-import-expressions'] : SOURCE_AUDIT_CAPABILITIES
  requireClosed(capabilities, `${path}.capabilities`, feature ? [...capabilityKeys, 'direct-test-modifiers'] : capabilityKeys, capabilityKeys)
  if (capabilities['direct-test-modifiers'] !== undefined) {
    const modifier = requireOneOf(capabilities['direct-test-modifiers'], ['complete', 'partial'] as const, path)
    if (!feature || !['typescript', 'javascript'].includes(String(file.language)) || file.analyzerId !== 'typescript-ast' ||
        (modifier === 'complete' && (status !== 'parsed' || typeof file.contentSha256 !== 'string' ||
          !['complete', 'partial'].includes(String(capabilities['test-observations']))))) fail(path, 'invalid direct-test-modifiers proof')
  }
  for (const capability of capabilityKeys) {
    const capabilityStatus = requireOneOf(
      capabilities[capability],
      SOURCE_AUDIT_CAPABILITY_STATUSES,
      `${path}.capabilities.${capability}`,
    )
    if (capabilityStatus === 'complete' && status !== 'parsed' && status !== 'partial') {
      fail(`${path}.capabilities.${capability}`, `cannot be complete for a ${status} file`)
    }
  }

  if (file.ambientClassification !== undefined) {
    const a = requireObj(file.ambientClassification, `${path}.ambientClassification`)
    const keys = ['profile', 'contentSha256', 'scope', 'outcome', 'witnessFactIds', 'reasonCode']
    requireClosed(a, path, keys, keys)
    if (a.profile !== 'typescript-ambient-stub-v1' || a.scope !== 'entire-file' || file.language !== 'typescript') fail(path, 'invalid ambient classification profile')
    requireSha(a.contentSha256, `${path}.ambientClassification.contentSha256`)
    if (a.contentSha256 !== file.contentSha256) fail(path, 'ambient classification hash mismatch')
    const outcome = requireOneOf(a.outcome, ['proven-ambient-only', 'not-ambient-only', 'undetermined'] as const, path)
    const ids = requireArray(a.witnessFactIds, path).map(id => requireText(id, path))
    if (new Set(ids).size !== ids.length) fail(path, 'duplicate ambient witness')
    if (outcome === 'proven-ambient-only') {
      if (a.reasonCode !== null || ids.length === 0 || status !== 'parsed' || capabilities.declarations !== 'complete') fail(path, 'invalid ambient proof')
    } else {
      if (ids.length > 0) fail(path, 'unproven classification cannot claim witnesses')
      requireOneOf(a.reasonCode, outcome === 'not-ambient-only'
        ? ['EXECUTABLE_SYNTAX_PRESENT'] as const : ['UNSUPPORTED_AMBIENT_PROFILE', 'PARSE_UNCERTAINTY'] as const, path)
    }
  }
  requireStringArray(file.warnings, `${path}.warnings`, false)
  if (capabilities.jvmDeclarations === 'complete') {
    if (!/\.(java|kt)$/i.test(filePath) || file.jvmPackageName === undefined || capabilities.declarations !== 'complete') fail(path, 'complete JVM declarations require an ordinary JVM file, known package and complete declarations')
  }

  if (mode !== 'inventory') {
    requireArray(file.diagnostics, `${path}.diagnostics`).forEach((entry, i) => {
      const dp = `${path}.diagnostics[${i}]`
      const diag = requireObj(entry, dp)
      requireClosed(diag, dp, ['code', 'message', 'span'], ['code', 'message', 'span'])
      requireText(diag.code, `${dp}.code`)
      requireText(diag.message, `${dp}.message`)
      if (diag.span !== null) validateSpan(diag.span, `${dp}.span`, filePath)
    })
  }
  if (mode === 'full' && (status === 'failed' || status === 'skipped' || status === 'unsupported')) {
    if (requireArray(file.facts, `${path}.facts`).length > 0) fail(`${path}.facts`, `must be empty for a ${status} file`)
  }
  return file
}

// --- coverage --------------------------------------------------------------

type Coverage = SourceAuditEvidenceArtifact['coverage']

function validateCoverage(value: unknown, path: string): Coverage {
  const coverage = requireObj(value, path)
  const keys = [
    'selectedFileCount',
    'recordedFileCount',
    'unreadableFileCount',
    'excludedPathCount',
    'unsupportedFileCount',
    'inventoryComplete',
    'exclusionsAreExplicit',
  ]
  requireClosed(coverage, path, keys, keys)
  const selected = requireNonNegInt(coverage.selectedFileCount, `${path}.selectedFileCount`)
  const recorded = requireNonNegInt(coverage.recordedFileCount, `${path}.recordedFileCount`)
  const unreadable = requireNonNegInt(coverage.unreadableFileCount, `${path}.unreadableFileCount`)
  requireNonNegInt(coverage.excludedPathCount, `${path}.excludedPathCount`)
  const unsupported = requireNonNegInt(coverage.unsupportedFileCount, `${path}.unsupportedFileCount`)
  const complete = requireBool(coverage.inventoryComplete, `${path}.inventoryComplete`)
  requireBool(coverage.exclusionsAreExplicit, `${path}.exclusionsAreExplicit`)
  if (recorded > selected) fail(`${path}.recordedFileCount`, 'must not exceed selectedFileCount')
  if (unreadable > recorded) fail(`${path}.unreadableFileCount`, 'must not exceed recordedFileCount')
  if (unsupported > recorded) fail(`${path}.unsupportedFileCount`, 'must not exceed recordedFileCount')
  if (complete && recorded !== selected) {
    fail(`${path}.inventoryComplete`, 'cannot be true unless recordedFileCount equals selectedFileCount')
  }
  return coverage as unknown as Coverage
}

// --- artifact --------------------------------------------------------------

export function validateSourceAuditEvidence(value: unknown): asserts value is SourceAuditEvidenceArtifact {
  const root = requireObj(value, '$')
  requireClosed(root, '$', ['artifactKind', 'schemaVersion', 'producer', 'source', 'coverage', 'files'], [
    'artifactKind',
    'schemaVersion',
    'producer',
    'source',
    'coverage',
    'files',
  ])
  if (root.artifactKind !== SOURCE_AUDIT_ARTIFACT_KIND) fail('$.artifactKind', 'must equal the source-audit artifact kind')
  if (root.schemaVersion !== SOURCE_AUDIT_SCHEMA_VERSION && root.schemaVersion !== '1.2.0') fail('$.schemaVersion', 'must equal the source-audit schema version')

  const producer = requireObj(root.producer, '$.producer')
  requireClosed(producer, '$.producer', ['packageName', 'packageVersion'], ['packageName', 'packageVersion'])
  if (producer.packageName !== '@dailephd/my-dev-kit') fail('$.producer.packageName', 'must be @dailephd/my-dev-kit')
  requireText(producer.packageVersion, '$.producer.packageVersion')

  const source = requireObj(root.source, '$.source')
  const sourceKeys = [
    'projectRoot',
    'sourceRoots',
    'excludes',
    'symbolIndexSchemaVersion',
    'codeGraphSchemaVersion',
    'selectionFingerprint',
    'snapshotId',
  ]
  requireClosed(source, '$.source', sourceKeys, sourceKeys)
  requireText(source.projectRoot, '$.source.projectRoot')
  requireArray(source.sourceRoots, '$.source.sourceRoots').forEach((root, i) => {
    if (root !== '.') requirePath(root, `$.source.sourceRoots[${i}]`)
  })
  const excludes = requireStringArray(source.excludes, '$.source.excludes', false)
  if (source.symbolIndexSchemaVersion !== '3') fail('$.source.symbolIndexSchemaVersion', 'must equal "3"')
  if (source.codeGraphSchemaVersion !== '1.1.0') fail('$.source.codeGraphSchemaVersion', 'must equal "1.1.0"')
  requireSha(source.selectionFingerprint, '$.source.selectionFingerprint')
  requireSha(source.snapshotId, '$.source.snapshotId')

  const coverage = validateCoverage(root.coverage, '$.coverage')

  const files = requireArray(root.files, '$.files')
  const seenFactIds = new Set<string>()
  let unsupported = 0
  let failed = 0
  let previousPath: string | null = null
  files.forEach((entry, i) => {
    const path = `$.files[${i}]`
    const file = validateFileRecord(entry, path, 'full', root.schemaVersion === '1.2.0')
    const filePath = file.path as string
    if (previousPath !== null && filePath <= previousPath) {
      fail(`${path}.path`, filePath === previousPath ? 'is duplicated' : 'is out of order (expected ascending path)')
    }
    previousPath = filePath
    if (file.status === 'unsupported') unsupported++
    if (file.status === 'failed') failed++
    const facts = validateFacts(file.facts, `${path}.facts`, filePath, file.capabilities as Obj)
    const byId = new Map(facts.map(fact => [fact.id, fact]))
    for (const fact of facts) {
      if (fact.literalImportFactId === undefined) continue
      const linked = byId.get(fact.literalImportFactId)
      if (linked?.kind !== 'import' || JSON.stringify(linked.span) !== JSON.stringify(fact.span)) fail(path, 'invalid expression/import linkage')
    }
    const ambient = file.ambientClassification as Obj | undefined
    if (ambient && (ambient.witnessFactIds as string[]).some(id => {
      const witness = byId.get(id)
      return witness?.kind !== 'declaration' || witness.declarationKind !== 'ambient-module'
    })) fail(path, 'ambient witness is not an ambient declaration')
    for (const fact of facts) {
      if (fact.jvmDeclaration !== undefined) {
        const identity = fact.jvmDeclaration as Obj
        if (identity.packageName !== file.jvmPackageName || !/\.(java|kt)$/i.test(filePath)) fail(path, 'JVM declaration package must match its ordinary source file')
        if (file.language === 'java' && identity.role !== 'type') fail(path, 'Java declarations must use type role')
        if (identity.role === 'kotlin-top-level-function' && fact.declarationKind !== 'function' || identity.role === 'kotlin-top-level-property' && fact.declarationKind !== 'const' && fact.declarationKind !== 'variable') fail(path, 'JVM declaration role contradicts its declaration kind')
        if (fact.ownerKey && !(fact.ownerKey as string).startsWith(`${file.language}/`)) fail(path, 'JVM enclosing owner reference must belong to its language')
      }
      if (fact.jvmImportTarget !== undefined) {
        const target = fact.jvmImportTarget as Obj
        if (!/\.(java|kt|kts)$/i.test(filePath) || file.language === 'java' && target.kind === 'kotlin-direct' || file.language === 'kotlin' && (target.kind === 'java-type' || target.kind === 'java-static-owner')) fail(path, 'JVM import target kind contradicts its source language')
        if (target.qualifiedName !== null && target.kind !== 'unsupported') {
          const specifier = fact.sourceSpecifier as string
          if (target.kind === 'java-static-owner' ? !specifier.startsWith(`${target.qualifiedName}.`) || specifier.slice((target.qualifiedName as string).length + 1).includes('.') : specifier !== target.qualifiedName) fail(path, 'JVM target identity contradicts its import fact')
        }
      }
      if ((file.capabilities as Obj).jvmDeclarations === 'complete' && fact.kind === 'declaration' && !fact.jvmDeclaration) fail(path, 'complete JVM declaration extraction cannot omit declaration identity')
    }
    for (const fact of facts) {
      const id = fact.id as string
      if (seenFactIds.has(id)) fail(`${path}.facts`, 'contains a fact id duplicated across the artifact')
      seenFactIds.add(id)
    }
  })

  if (coverage.recordedFileCount !== files.length) fail('$.coverage.recordedFileCount', 'must equal the number of file records')
  if (coverage.unsupportedFileCount !== unsupported) {
    fail('$.coverage.unsupportedFileCount', 'must equal the number of unsupported file records')
  }
  if (coverage.unreadableFileCount > failed) fail('$.coverage.unreadableFileCount', 'requires a failed record for each unreadable file')
  if (coverage.exclusionsAreExplicit && coverage.excludedPathCount > 0 && excludes.length === 0) {
    fail('$.coverage.exclusionsAreExplicit', 'cannot be true with excluded paths and no recorded excludes')
  }
}

// --- pages -----------------------------------------------------------------

const ENVELOPE_KEYS = ['schemaVersion', 'snapshotId', 'pageIndex', 'pageSize', 'totalItems', 'totalPages', 'nextPageIndex']

/** Validates the shared envelope and returns the expected item count for this page. */
function validateEnvelope(page: Obj, path: string, expectedPageSize: number): number {
  if (page.schemaVersion !== SOURCE_AUDIT_SCHEMA_VERSION && page.schemaVersion !== '1.2.0') fail(`${path}.schemaVersion`, 'must equal the source-audit schema version')
  requireSha(page.snapshotId, `${path}.snapshotId`)
  const pageIndex = requireNonNegInt(page.pageIndex, `${path}.pageIndex`)
  const pageSize = requireNonNegInt(page.pageSize, `${path}.pageSize`)
  const totalItems = requireNonNegInt(page.totalItems, `${path}.totalItems`)
  const totalPages = requireNonNegInt(page.totalPages, `${path}.totalPages`)
  if (pageSize !== expectedPageSize) fail(`${path}.pageSize`, `must equal ${expectedPageSize}`)
  const expectedTotalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  if (totalPages !== expectedTotalPages) fail(`${path}.totalPages`, `must equal ${expectedTotalPages}`)
  if (pageIndex >= totalPages) fail(`${path}.pageIndex`, 'must be less than totalPages')
  const expectedNext = pageIndex + 1 < totalPages ? pageIndex + 1 : null
  if (page.nextPageIndex !== expectedNext) fail(`${path}.nextPageIndex`, 'must be null only on the terminal page')
  return Math.min(pageSize, Math.max(0, totalItems - pageIndex * pageSize))
}

export function validateSourceAuditInventoryPage(value: unknown): asserts value is SourceAuditInventoryPage {
  const page = requireObj(value, '$')
  const keys = [...ENVELOPE_KEYS, 'mode', 'coverage', 'files']
  requireClosed(page, '$', keys, keys)
  if (page.mode !== 'audit-files') fail('$.mode', 'must equal "audit-files"')
  const expectedItems = validateEnvelope(page, '$', AUDIT_INVENTORY_PAGE_SIZE)
  const coverage = validateCoverage(page.coverage, '$.coverage')
  if (page.totalItems !== coverage.recordedFileCount) fail('$.totalItems', 'must equal coverage.recordedFileCount')
  const files = requireArray(page.files, '$.files')
  if (files.length !== expectedItems) fail('$.files', `must contain exactly ${expectedItems} items for this page`)
  let previousPath: string | null = null
  files.forEach((entry, i) => {
    const file = validateFileRecord(entry, `$.files[${i}]`, 'inventory', page.schemaVersion === '1.2.0')
    const filePath = file.path as string
    if (previousPath !== null && filePath <= previousPath) {
      fail(`$.files[${i}].path`, filePath === previousPath ? 'is duplicated' : 'is out of order (expected ascending path)')
    }
    previousPath = filePath
  })
}

export function validateSourceAuditFilePage(value: unknown, artifact?: SourceAuditEvidenceArtifact): asserts value is SourceAuditFilePage {
  const page = requireObj(value, '$')
  const keys = [...ENVELOPE_KEYS, 'mode', 'status', 'file', 'facts']
  requireClosed(page, '$', [...keys, 'testModifierProof', 'declarationCompletenessProof', 'testModifierChainProof', 'powerShellReferenceOriginProof'], keys)
  if (page.mode !== 'audit-file') fail('$.mode', 'must equal "audit-file"')
  const status = requireOneOf(page.status, ['found', 'not-selected'] as const, '$.status')
  const expectedItems = validateEnvelope(page, '$', AUDIT_FACT_PAGE_SIZE)
  const facts = requireArray(page.facts, '$.facts')
  const hasModifierProof = Object.hasOwn(page, 'testModifierProof')
  const hasDeclarationProof = Object.hasOwn(page, 'declarationCompletenessProof')
  const hasChainProof = Object.hasOwn(page, 'testModifierChainProof')
  const hasPowerShellProof = Object.hasOwn(page, 'powerShellReferenceOriginProof')
  if (hasPowerShellProof && (hasModifierProof || hasDeclarationProof || hasChainProof ||
      status !== 'found' || page.schemaVersion !== '1.2.0' || page.pageIndex !== 0)) {
    fail('$.powerShellReferenceOriginProof', 'requires a separate found schema 1.2.0 first page')
  }
  if (hasChainProof && (hasModifierProof || hasDeclarationProof || status !== 'found' ||
      page.schemaVersion !== '1.2.0' || page.pageIndex !== 0)) {
    fail('$.testModifierChainProof', 'requires a separate found schema 1.2.0 first page')
  }
  if (hasDeclarationProof && (hasModifierProof || status !== 'found' || page.schemaVersion !== '1.2.0' || page.pageIndex !== 0)) {
    fail('$.declarationCompletenessProof', 'requires a found schema 1.2.0 first page without a modifier proof')
  }
  if (hasModifierProof && (status !== 'found' || page.schemaVersion !== '1.2.0' || page.pageIndex !== 0)) {
    fail('$.testModifierProof', 'is allowed only on a found schema 1.2.0 first page')
  }

  if (status === 'not-selected') {
    if (page.file !== null) fail('$.file', 'must be null for a not-selected result')
    if (facts.length !== 0) fail('$.facts', 'must be empty for a not-selected result')
    if (page.totalItems !== 0) fail('$.totalItems', 'must be 0 for a not-selected result')
    return
  }

  if (page.file === null) fail('$.file', 'is required for a found result')
  const file = validateFileRecord(page.file, '$.file', 'file-page', page.schemaVersion === '1.2.0')
  if (facts.length !== expectedItems) fail('$.facts', `must contain exactly ${expectedItems} items for this page`)
  const pageFacts = validateFacts(facts, '$.facts', file.path as string, file.capabilities as Obj)
  if (file.status === 'failed' || file.status === 'skipped' || file.status === 'unsupported') {
    if (pageFacts.length > 0 || page.totalItems !== 0) fail('$.facts', `must be empty for a ${file.status as string} file`)
  }
  if (hasModifierProof) validateTestModifierProof(page.testModifierProof, page, file)
  if (hasDeclarationProof) validateDeclarationCompletenessProof(page, file, pageFacts, artifact)
  if (hasChainProof) validateTestModifierChainProof(page, file, pageFacts, artifact)
  if (hasPowerShellProof) validatePowerShellReferenceOriginProof(page, file, artifact)
}

function validatePowerShellReferenceOriginProof(page: Obj, file: Obj, artifact?: SourceAuditEvidenceArtifact): void {
  const at = '$.powerShellReferenceOriginProof'
  const proof = requireObj(page.powerShellReferenceOriginProof, at)
  const identities = {
    schemaVersion: '1.0.0', profile: POWERSHELL_REFERENCE_ORIGIN_PROFILE, pathIdentityProfile: 'selected-source-path-v1',
    originFile: file.path, originContentSha256: file.contentSha256, originSizeBytes: file.sizeBytes, snapshotId: page.snapshotId,
  }
  const keys = [...Object.keys(identities), 'selectionFingerprint', 'selectedDomainDigest', 'parser', 'encoding',
    'resolutionPlatform', 'observationCoverage', 'observations', 'selectedTargetUpperBound', 'premiseRefs', 'reasonCodes']
  requireClosed(proof, at, keys, keys)
  for (const [key, expected] of Object.entries(identities)) {
    if (proof[key] !== expected) fail(at + '.' + key, 'does not match the page identity')
  }
  const origin = requirePath(proof.originFile, at + '.originFile')
  if (!/\.ps1$/i.test(origin)) fail(at + '.originFile', 'requires a selected .ps1 file')
  requireSha(proof.originContentSha256, at + '.originContentSha256')
  requireNonNegInt(proof.originSizeBytes, at + '.originSizeBytes')
  requireSha(proof.selectionFingerprint, at + '.selectionFingerprint')
  requireSha(proof.selectedDomainDigest, at + '.selectedDomainDigest')
  const selected = artifact && new Map(artifact.files.map(entry => [entry.path, entry]))
  const inventoryComplete = artifact && artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  if (artifact) {
    const entry = selected?.get(origin)
    if (artifact.schemaVersion !== '1.2.0' || artifact.source.snapshotId !== proof.snapshotId ||
        artifact.source.selectionFingerprint !== proof.selectionFingerprint ||
        declarationSelectedDomainDigest(artifact) !== proof.selectedDomainDigest ||
        !entry || entry.contentSha256 !== proof.originContentSha256 || entry.sizeBytes !== proof.originSizeBytes) {
      fail(at, 'does not match the authenticated artifact and origin')
    }
  }
  const platform = requireOneOf(proof.resolutionPlatform, ['win32', 'posix'], at)
  const encoding = requireOneOf(proof.encoding, ['utf8', 'utf8-bom', 'unsupported', 'unknown'], at)
  const coverage = requireOneOf(proof.observationCoverage, ['complete', 'partial', 'unsupported'], at)
  const observations = requireArray(proof.observations, at + '.observations')
  const { premiseRefs, states, premises } = validateReferencePremises(proof.premiseRefs, at + '.premiseRefs')
  if (observations.length > TEST_MODIFIER_PROOF_MAX_OBSERVATIONS ||
      Buffer.byteLength(JSON.stringify(proof)) > TEST_MODIFIER_PROOF_MAX_BYTES) fail(at, 'exceeds the proof budget')
  const readReasons = (value: unknown, label: string) => {
    const reasons = requireArray(value, label).map(reason => requireOneOf(reason, POWERSHELL_REFERENCE_REASONS, label))
    if (reasons.some((reason, i) => i > 0 && reason <= reasons[i - 1])) fail(label, 'requires unique sorted reasons')
    return reasons
  }
  const reasons = readReasons(proof.reasonCodes, at + '.reasonCodes')
  const open = reasons.includes('INCOMPLETE_REFERENCE_DOMAIN')
  if (open !== (proof.selectedTargetUpperBound === null) ||
      !open && (coverage !== 'complete' || observations.length !== 0 || reasons.length !== 0 ||
        requireArray(proof.selectedTargetUpperBound, at).length !== 0) ||
      inventoryComplete !== undefined && reasons.includes('INCOMPLETE_SELECTION') === inventoryComplete) {
    fail(at, 'has inconsistent domain or selection completeness')
  }
  if (proof.parser !== null) {
    const parser = requireObj(proof.parser, at + '.parser')
    const fields = ['engine', 'version', 'edition', 'assemblyIdentity', 'executableSha256']
    requireClosed(parser, at + '.parser', fields, fields)
    if (platform !== 'win32' || parser.engine !== POWERSHELL_PARSER_ENGINE || parser.edition !== 'Desktop' ||
        parser.assemblyIdentity !== POWERSHELL_DESKTOP_ASSEMBLY || !/^5\.1\.\d{1,8}\.\d{1,8}$/.test(requireText(parser.version, at)) ||
        (encoding !== 'utf8' && encoding !== 'utf8-bom')) fail(at + '.parser', 'does not identify the supported parser profile')
    requireSha(parser.executableSha256, at + '.parser.executableSha256')
  }
  if (coverage !== 'unsupported' && proof.parser === null ||
      coverage === 'unsupported' && (observations.length > 0 || !reasons.some(reason => [
        'PARSER_UNAVAILABLE', 'PARSER_UNQUALIFIED', 'UNSUPPORTED_ENCODING', 'UNSUPPORTED_PARSE_PROFILE', 'PARSE_UNCERTAINTY',
        'UNQUALIFIED_PATH_IDENTITY', 'PROOF_BUDGET_EXCEEDED',
      ].includes(reason))) ||
      coverage === 'partial' && !reasons.includes('PARSE_UNCERTAINTY') ||
      (encoding === 'unsupported') !== reasons.includes('UNSUPPORTED_ENCODING') ||
      proof.parser !== null && reasons.some(reason => reason === 'PARSER_UNAVAILABLE' || reason === 'PARSER_UNQUALIFIED' ||
        reason === 'UNSUPPORTED_PARSE_PROFILE' || reason === 'UNSUPPORTED_ENCODING')) {
    fail(at, 'has inconsistent parser coverage')
  }
  const used = new Set<string>()
  const fsPath = platform === 'win32' ? win32 : posix
  const physicalPath = (operand: string, label: string): string | undefined => {
    const absolute = platform === 'win32' ? operand.replaceAll('\\', '/') : operand
    const match = /^(?:[a-z]:)?\/(.+)$/i.exec(absolute)
    if (!match || /[:*?[\]\\\0-\x1f]/u.test(match[1]) ||
        match[1].split('/').some(part => !part || part === '.' || part === '..')) {
      fail(label, 'requires an ordinary exact physical path')
    }
    if (artifact) return fsPath.relative(artifact.source.projectRoot, operand).split(fsPath.sep).join('/')
    return undefined
  }
  let previous: ExactAuditSpan | undefined
  const compareSpans = (a: ExactAuditSpan, b: ExactAuditSpan) =>
    a.startLine - b.startLine || a.startColumn - b.startColumn || a.endLine - b.endLine || a.endColumn - b.endColumn
  for (const [i, raw] of observations.entries()) {
    const label = at + '.observations[' + i + ']'
    const row = requireObj(raw, label)
    const fields = ['observationIndex', 'commandSpan', 'operandSpan', 'mechanism', 'operand', 'evaluationProfile',
      'qualification', 'physicalState', 'target', 'selectedTargetUpperBound', 'reasonCodes']
    requireClosed(row, label, fields, fields)
    const span = requireExactModifierSpan(row.commandSpan, label + '.commandSpan', origin)
    if (row.observationIndex !== i || previous && compareSpans(previous, span) >= 0) fail(label, 'requires ordered unique AST spans')
    previous = span
    const operandSpan = requireNullable(row.operandSpan, label, value => requireExactModifierSpan(value, label + '.operandSpan', origin))
    const mechanism = requireOneOf(row.mechanism, POWERSHELL_REFERENCE_MECHANISMS, label)
    const evaluation = requireOneOf(row.evaluationProfile, ['literal', 'modeled-static-path', 'unknown'], label)
    const operand = requireNullable(row.operand, label, value => {
      if (typeof value !== 'string' || Buffer.byteLength(value) > TEST_MODIFIER_PROOF_MAX_PATH_BYTES) fail(label, 'requires a bounded operand')
      return value
    })
    const qualification = requireOneOf(row.qualification, ['complete', 'partial', 'unsupported'], label)
    const state = requireOneOf(row.physicalState, ['present', 'absent', 'indeterminate'], label)
    const rowReasons = readReasons(row.reasonCodes, label)
    if (operandSpan && !containsModifierSpan(span, operandSpan) ||
        (operand === null) !== (evaluation === 'unknown') || operand !== null && operandSpan === null ||
        evaluation === 'modeled-static-path' && (!rowReasons.includes('UNQUALIFIED_PATH_BINDING') ||
          (mechanism !== 'call-operator' && mechanism !== 'dot-source')) ||
        rowReasons.some(reason => !reasons.includes(reason)) || (qualification === 'complete') !== (rowReasons.length === 0) ||
        coverage === 'partial' && (state !== 'indeterminate' || !rowReasons.includes('PARSE_UNCERTAINTY'))) {
      fail(label, 'has inconsistent operand, coverage or qualification')
    }
    if (state === 'indeterminate') {
      if (row.target !== null || row.selectedTargetUpperBound !== null || qualification === 'complete') fail(label, 'has unqualified target evidence')
      continue
    }
    if (!operand || !/\.ps1$/i.test(operand) || !fsPath.isAbsolute(operand) ||
        (platform === 'win32' ? !/^[a-z]:[/\\]/i.test(operand) : !/^\/[^/]/.test(operand)) ||
        mechanism === 'static-command' || mechanism === 'dynamic-command' || mechanism === 'unknown' ||
        qualification === 'unsupported') fail(label, 'requires a supported physical path observation')
    const destination = physicalPath(operand, label)
    const pathSpelling = platform === 'win32' ? operand.replaceAll('\\', '/') : operand
    const matchesOperand = (entry: string) => destination !== undefined ? destination === entry : pathSpelling.endsWith('/' + entry)
    const target = requireNullable(row.target, label, requireObj)
    let bound: string[] | null = null
    if (state === 'present') {
      if (!target) fail(label, 'requires an authenticated target')
      const targetKeys = ['path', 'contentSha256', 'sizeBytes', 'selectedInventoryRelation']
      requireClosed(target, label, targetKeys, targetKeys)
      const entry = requireModifierPath(target.path, label)
      const digest = requireSha(target.contentSha256, label)
      const size = requireNonNegInt(target.sizeBytes, label)
      const relation = requireOneOf(target.selectedInventoryRelation, ['selected', 'outside-selection', 'unknown'], label)
      const indexed = selected?.get(entry)
      if (!matchesOperand(entry) || size > AUDIT_CONTENT_MAX_BYTES ||
          states.get('candidate\0' + entry) !== 'file' || premises.get('candidate\0' + entry) !== digest ||
          selected && (indexed ? relation !== 'selected' || indexed.contentSha256 !== digest || indexed.sizeBytes !== size :
            relation !== (inventoryComplete ? 'outside-selection' : 'unknown'))) fail(label, 'has inconsistent physical or selected identity')
      used.add(entry)
      bound = relation === 'selected' ? [entry] : relation === 'outside-selection' ? [] : null
    } else {
      const candidates = destination !== undefined ? [destination] : premiseRefs.map(raw => (raw as Obj).path as string)
        .filter(entry => matchesOperand(entry) && states.get('candidate\0' + entry) === 'absent')
      if (target !== null || candidates.length === 0 ||
          candidates.some(candidate => states.get('candidate\0' + candidate) !== 'absent' || selected?.has(candidate))) {
        fail(label, 'requires a qualified absent premise')
      }
      for (const candidate of candidates) used.add(candidate)
      bound = (inventoryComplete ?? !reasons.includes('INCOMPLETE_SELECTION')) ? [] : null
    }
    if (evaluation === 'modeled-static-path') bound = null
    if (JSON.stringify(row.selectedTargetUpperBound) !== JSON.stringify(bound)) fail(label, 'has an inconsistent per-observation bound')
  }
  for (const raw of premiseRefs) {
    const premise = raw as Obj
    if (premise.role !== 'candidate' || premise.state === 'directory' ||
        !used.has(premise.path as string)) fail(at, 'contains an inapplicable destination premise')
  }
}

export function declarationSelectedDomainDigest(artifact: SourceAuditEvidenceArtifact): string {
  return createHash('sha256').update(JSON.stringify(artifact.files.map(file => file.path).sort())).digest('hex')
}

function validateDeclarationCompletenessProof(
  page: Obj, file: Obj, pageFacts: Obj[], artifact?: SourceAuditEvidenceArtifact,
): void {
  const at = '$.declarationCompletenessProof'
  const proof = requireObj(page.declarationCompletenessProof, at)
  const keys = ['schemaVersion', 'profile', 'pathIdentityProfile', 'scope', 'snapshotId', 'selectionFingerprint',
    'selectedDomainDigest', 'originFile', 'originContentSha256', 'executableDeclarations', 'exportedNamedDeclarations',
    'regionObservations', 'reasonCodes']
  requireClosed(proof, at, keys, keys)
  if (proof.schemaVersion !== '1.0.0' || proof.profile !== DECLARATION_COMPLETENESS_PROFILE ||
      proof.pathIdentityProfile !== 'selected-source-path-v1' || proof.scope !== 'named-top-level') {
    fail(at, 'has an unsupported schema, profile or scope')
  }
  if ((file.language !== 'typescript' && file.language !== 'javascript') ||
      (file.status !== 'parsed' && file.status !== 'partial') || typeof file.sizeBytes !== 'number') fail(at, 'requires an eligible JS/TS file')
  const origin = requireModifierPath(requirePath(proof.originFile, at + '.originFile'), at + '.originFile')
  const selection = requireSha(proof.selectionFingerprint, at + '.selectionFingerprint')
  const digest = requireSha(proof.selectedDomainDigest, at + '.selectedDomainDigest')
  const hash = requireSha(proof.originContentSha256, at + '.originContentSha256')
  if (proof.snapshotId !== page.snapshotId || origin !== file.path || hash !== file.contentSha256) {
    fail(at, 'must match the file page identity')
  }
  const selected = artifact?.files.find(candidate => candidate.path === origin)
  if (artifact && (!selected || artifact.schemaVersion !== page.schemaVersion || selected.contentSha256 !== hash ||
      selected.facts.length !== page.totalItems || selected.sizeBytes !== file.sizeBytes || selected.lineCount !== file.lineCount ||
      selected.status !== file.status || selected.language !== file.language ||
      artifact.source.snapshotId !== proof.snapshotId || artifact.source.selectionFingerprint !== selection ||
      declarationSelectedDomainDigest(artifact) !== digest)) fail(at, 'must match the authenticated artifact and selected file')

  const facts = new Map((selected?.facts ?? pageFacts).map(fact => [fact.id, fact]))
  const fullInventory = !!selected || page.totalPages === 1
  const checkedSpan = (value: unknown, path: string) => {
    const span = requireExactModifierSpan(value, path, origin)
    const size = file.sizeBytes as number
    if (span.endLine > size + 1 || span.startColumn > size || span.endColumn > size) fail(path, 'is outside the source bounds')
    return span
  }
  const reasons = (value: unknown, path: string): string[] => {
    const list = requireArray(value, path)
    if (list.length > DECLARATION_COMPLETENESS_REASONS.length) fail(path, 'exceeds the reason budget')
    return list.map((item, index) => {
      const reason = requireOneOf(item, DECLARATION_COMPLETENESS_REASONS, path)
      if (index && reason <= String(list[index - 1])) fail(path, 'must be sorted and unique')
      return reason
    })
  }
  const witnessSpans = { executableDeclarations: [] as ExactAuditSpan[], exportedNamedDeclarations: [] as ExactAuditSpan[] }
  const dimension = (key: 'executableDeclarations' | 'exportedNamedDeclarations', kinds: readonly string[]) => {
    const path = at + '.' + key
    const claim = requireObj(proof[key], path)
    const keys = ['coverage', 'witnessFactIds', 'reasonCodes']
    requireClosed(claim, path, keys, keys)
    const coverage = requireOneOf(claim.coverage, ['complete', 'partial', 'unsupported'], path + '.coverage')
    const codes = reasons(claim.reasonCodes, path + '.reasonCodes')
    const witnesses = requireArray(claim.witnessFactIds, path + '.witnessFactIds')
    if ((coverage === 'complete') !== (codes.length === 0) || coverage === 'unsupported' && witnesses.length ||
        witnesses.length > Math.min(DECLARATION_COMPLETENESS_MAX_ENTRIES, page.totalItems as number)) {
      fail(path, 'has inconsistent coverage or exceeds the witness budget')
    }
    if (coverage === 'complete' && (file.capabilities as Obj)['source-ranges'] !== 'complete') {
      fail(path, 'requires complete source ranges')
    }
    for (const [index, raw] of witnesses.entries()) {
      const id = requireText(raw, path + '.witnessFactIds')
      const prefix = 'audit-fact:' + encodeURIComponent(origin) + '#declaration#'
      const position = /^([1-9]\d*)#(0|[1-9]\d*)#(0|[1-9]\d*)$/.exec(id.slice(prefix.length))
      if (!id.startsWith(prefix) || !position || Number(position[1]) > (file.sizeBytes as number) + 1 ||
          Number(position[2]) > (file.sizeBytes as number) || !Number.isSafeInteger(Number(position[3])) ||
          (index > 0 && id <= String(witnesses[index - 1]))) {
        fail(path, 'witness IDs must be valid, sorted and unique')
      }
      const fact = facts.get(id)
      if (!fact) {
        if (fullInventory) fail(path, 'witness is missing from the file inventory')
        continue
      }
      if (fact.kind !== 'declaration' || fact.extractionMethod !== 'typescript-ast' ||
          typeof fact.symbolId !== 'string' || fact.ownerKey || !kinds.includes(String(fact.declarationKind)) ||
          key === 'exportedNamedDeclarations' && (fact.exported !== true || fact.exportOrigin !== 'declared-export')) {
        fail(path, 'witness is not an eligible declaration fact')
      }
      let binding: ReturnType<typeof parseDeclarationNodeId> = null
      try {
        binding = parseDeclarationNodeId(fact.symbolId)
      } catch {
        fail(path, 'witness has an invalid binding identity')
      }
      if (!binding || binding.filePath !== origin || binding.symbolName !== fact.name || binding.ownerKey) {
        fail(path, 'witness must bind the named top-level declaration')
      }
      const span = checkedSpan(fact.span, path + '.witnessFactIds')
      if (span.startLine !== Number(position[1]) || span.startColumn !== Number(position[2])) fail(path, 'witness ID does not match its span')
      witnessSpans[key].push(span)
    }
    return codes
  }
  const executable = dimension('executableDeclarations', EXECUTABLE_DECLARATION_KINDS)
  const exported = dimension('exportedNamedDeclarations', EXPORTED_NAMED_DECLARATION_KINDS)
  const aggregate = [...new Set([...executable, ...exported])].sort()
  if (!sameMembers(reasons(proof.reasonCodes, at + '.reasonCodes'), aggregate) ||
      executable.includes('UNQUALIFIED_EXPORT_ATTRIBUTION') ||
      exported.some(reason => reason === 'UNESTABLISHED_CONST_ENUM_RUNTIME' || reason === 'UNSUPPORTED_EXECUTABLE_DECLARATION_REGION') ||
      ['PARSE_UNCERTAINTY', 'UNQUALIFIED_AMBIENT_REGION', 'UNSUPPORTED_DECLARATION_REGION'].some(reason =>
        executable.includes(reason) !== exported.includes(reason))) {
    fail(at, 'has inconsistent reasons for the admitted dimensions')
  }

  const regions = requireArray(proof.regionObservations, at + '.regionObservations')
  if (regions.length > DECLARATION_COMPLETENESS_MAX_ENTRIES ||
      Buffer.byteLength(JSON.stringify(proof)) > DECLARATION_COMPLETENESS_MAX_BYTES) fail(at, 'exceeds the proof budget')
  let previous: DeclarationRegionObservation | undefined
  for (const [index, item] of regions.entries()) {
    const path = at + '.regionObservations[' + index + ']'
    const region = requireObj(item, path)
    const keys = ['span', 'classification', 'reasonCode']
    requireClosed(region, path, keys, keys)
    const span = checkedSpan(region.span, path + '.span')
    const classification = requireOneOf(region.classification, ['ambient', 'type-only', 'unsupported'], path + '.classification')
    let current: DeclarationRegionObservation
    if (classification === 'unsupported') {
      const reasonCode = requireOneOf(region.reasonCode, DECLARATION_COMPLETENESS_REASONS, path + '.reasonCode')
      if (!aggregate.includes(reasonCode)) fail(path, 'contradicts dimension coverage')
      current = { span, classification, reasonCode }
    } else {
      if (region.reasonCode !== null) fail(path, 'recognized regions require a null reason')
      if (witnessSpans.executableDeclarations.some(witness => containsModifierSpan(span, witness)) ||
          classification === 'ambient' && witnessSpans.exportedNamedDeclarations.some(witness => containsModifierSpan(span, witness))) {
        fail(path, 'contains an ineligible declaration witness')
      }
      current = { span, classification, reasonCode: null }
    }
    if (previous && compareDeclarationRegions(previous, current) >= 0) fail(path, 'must have a unique, sorted identity')
    previous = current
  }
}

function requireModifierPath(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.includes('\0') || value.includes('\\') || /^[A-Za-z]:/.test(value) ||
      Buffer.byteLength(value) > TEST_MODIFIER_PROOF_MAX_PATH_BYTES ||
      value.split('/').some(part => part === '' || part === '.' || part === '..')) {
    fail(path, 'must be a bounded canonical path')
  }
  return value
}

function requireExactModifierSpan(value: unknown, path: string, file: string): ExactAuditSpan {
  validateSpan(value, path, file)
  const span = value as ExactAuditSpan
  if (span.startColumn === null || span.endLine === null || span.endColumn === null ||
      (span.startLine === span.endLine && span.startColumn === span.endColumn)) fail(path, 'must be an exact nonempty span')
  return span
}

function validateReferenceIdentity(
  proof: Obj, path: string, artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact, profile: string,
) {
  if (artifact.schemaVersion !== '1.2.0' || artifact.files.find(entry => entry.path === file.path) !== file ||
      file.facts.find(entry => entry.id === fact.id) !== fact || fact.extractionMethod !== 'typescript-ast' ||
      !(fact.kind === 'import' || fact.kind === 'export' && fact.exportOrigin === 're-export')) {
    fail(path, 'requires an eligible fact from the authenticated schema 1.2.0 artifact')
  }
  const selected = new Map(artifact.files.map(entry => [entry.path, entry]))
  const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const digest = createHash('sha256').update(JSON.stringify([...selected.keys()].sort())).digest('hex')
  const identities = {
    schemaVersion: '1.0.0', profile, pathIdentityProfile: 'selected-source-path-v1',
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: digest, originFile: file.path, originContentSha256: file.contentSha256,
    importFactId: fact.id, sourceSpecifier: fact.sourceSpecifier,
  }
  for (const [key, expected] of Object.entries(identities)) {
    if (proof[key] !== expected) fail(`${path}.${key}`, 'does not match the authenticated proof identity')
  }
  requireSha(proof.originContentSha256, path + '.originContentSha256')
  requireText(proof.sourceSpecifier, path + '.sourceSpecifier')
  const span = requireExactModifierSpan(proof.originSpan, path + '.originSpan', file.path)
  for (const key of ['startLine', 'startColumn', 'endLine', 'endColumn'] as const) {
    if (span[key] !== fact.span[key]) fail(path + '.originSpan', 'does not match the authenticated fact span')
  }
  const platform = requireOneOf(proof.resolutionPlatform, ['win32', 'posix'], path + '.resolutionPlatform')
  return { selected, inventoryComplete, platform }
}

function validateReferencePremises(value: unknown, path: string) {
  const premiseRefs = requireArray(value, path)
  if (premiseRefs.length > 1024) fail(path, 'exceeds the premise budget')
  const premises = new Map<string, string | null>()
  const states = new Map<string, string>()
  const observations = new Map<string, string>()
  let previousPremise = ''
  for (const item of premiseRefs) {
    const premise = requireObj(item, path)
    const keys = ['role', 'path', 'state', 'contentSha256']
    requireClosed(premise, path, keys, keys)
    const role = requireOneOf(premise.role, ['config', 'package-metadata', 'candidate', 'path'], path + '.role')
    const entry = requireModifierPath(premise.path, path + '.path')
    const state = requireOneOf(premise.state, ['file', 'directory', 'absent'], path + '.state')
    const hash = state === 'file' ? requireSha(premise.contentSha256, path + '.contentSha256') : null
    const key = role + '\0' + entry
    const identity = state + ':' + (hash ?? '')
    if (hash !== premise.contentSha256 || previousPremise >= key ||
        observations.has(entry) && observations.get(entry) !== identity) fail(path, 'duplicate, inconsistent or unordered premise')
    premises.set(key, hash)
    states.set(key, state)
    observations.set(entry, identity)
    previousPremise = key
  }
  return { premiseRefs, premises, states }
}

/** Check the closed resource supplement against an authenticated inventory and fact. */
export function validateResourceReferenceProof(
  value: unknown, artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
): asserts value is ResourceReferenceProof {
  const path = '$.resourceReferenceProof'
  const proof = requireObj(value, path)
  const fields = ['schemaVersion', 'profile', 'pathIdentityProfile', 'snapshotId', 'selectionFingerprint',
    'selectedDomainDigest', 'originFile', 'originContentSha256', 'importFactId', 'originSpan', 'sourceSpecifier',
    'resolutionPlatform', 'resolutionMode', 'routeKind', 'resourceKind', 'candidateObservations',
    'routeComplete', 'physicalState', 'target', 'selectedExecutableTargetUpperBound', 'loaderSemantics',
    'premiseRefs', 'reasonCodes']
  requireClosed(proof, path, fields, fields)
  const { platform } = validateReferenceIdentity(proof, path, artifact, file, fact, RESOURCE_REFERENCE_PROFILE)
  validateResourceRoute(proof, path, artifact, file, proof.sourceSpecifier as string, platform, fact.targetPaths)
  if (Buffer.byteLength(JSON.stringify(proof)) > 1024 * 1024) fail(path, 'exceeds the response budget')
}

function validateResourceRoute(proof: Obj, path: string, artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile,
  specifier: string, platform: 'win32' | 'posix', targetPaths: readonly string[] | undefined,
): void {
  const selected = new Map(artifact.files.map(item => [item.path, item]))
  const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  if (file.language !== 'javascript' && file.language !== 'typescript') fail(path, 'requires a JS/TS resource reference')
  const mode = requireNullable(proof.resolutionMode, path + '.resolutionMode',
    (entry, field) => requireOneOf(entry, ['legacy', 'bundler-esm', 'nodenext-esm'], field))
  const route = requireOneOf(proof.routeKind, ['relative', 'configured', 'unknown'], path + '.routeKind')
  const kind = requireOneOf(proof.resourceKind, ['json', 'css', 'unknown'], path + '.resourceKind')
  const physicalState = requireOneOf(proof.physicalState, ['present', 'absent', 'indeterminate'], path + '.physicalState')
  const complete = requireBool(proof.routeComplete, path + '.routeComplete')
  if (proof.loaderSemantics !== 'not-established' || complete !== (physicalState !== 'indeterminate')) {
    fail(path, 'inconsistent physical or loader semantics')
  }
  const relative = /^(?:\.\.?)(?:\/|$)/.test(specifier)
  const literal = relative ? posix.join(posix.dirname(file.path), specifier) : null
  if (route !== 'unknown' && relative !== (route === 'relative') ||
      mode !== null && route === 'unknown' || (mode !== null || complete) && /[%?#\\:\x00-\x20]|\s$/.test(specifier)) {
    fail(path, 'route kind does not match the source specifier')
  }
  const reasons = requireStringArray(proof.reasonCodes, path + '.reasonCodes', true)
  if (reasons.some((reason, index) => index > 0 && reasons[index - 1] >= reason ||
      !(RESOURCE_REFERENCE_REASON_CODES as readonly string[]).includes(reason))) fail(path + '.reasonCodes', 'invalid reason order or code')
  if ((!complete || !inventoryComplete) && !reasons.length ||
      (complete && (reasons.includes('REFERENCE_PREMISE_CHANGED') || reasons.includes('REFERENCE_RESPONSE_BUDGET_EXCEEDED')))) {
    fail(path, 'incomplete evidence requires an applicable reason')
  }
  const { premises, states, premiseRefs } = validateReferencePremises(proof.premiseRefs, path + '.premiseRefs')
  const candidates = requireArray(proof.candidateObservations, path + '.candidateObservations')
  if (candidates.length > 256 || route === 'relative' && candidates.length > 1 ||
      reasons.some(reason => reason === 'REFERENCE_PREMISE_CHANGED' || reason === 'REFERENCE_RESPONSE_BUDGET_EXCEEDED') &&
        (premiseRefs.length || candidates.length)) {
    fail(path + '.candidateObservations', 'invalid candidate or premise domain')
  }
  if (candidates.length && (mode === null || premises.get('path\0' + file.path) !== file.contentSha256 ||
      !premiseRefs.some(item => (item as Obj).role === 'config' && (route === 'relative' || (item as Obj).state === 'file')) ||
      mode === 'nodenext-esm' && !premiseRefs.some(item => (item as Obj).role === 'package-metadata'))) {
    fail(path + '.candidateObservations', 'missing authenticated origin, configuration or scope')
  }
  const seen = new Set<string>()
  let terminal: Obj | undefined
  for (const [index, item] of candidates.entries()) {
    const observation = requireObj(item, path + '.candidateObservations')
    const keys = ['path', 'state', 'contentSha256', 'sizeBytes']
    requireClosed(observation, path + '.candidateObservations', keys, keys)
    const entry = requireModifierPath(observation.path, path + '.candidateObservations.path')
    const state = requireOneOf(observation.state, ['file', 'absent', 'directory', 'unknown'], path + '.candidateObservations.state')
    const digest = state === 'file' ? requireSha(observation.contentSha256, path + '.candidateObservations.contentSha256') : null
    const size = state === 'file' ? requireNonNegInt(observation.sizeBytes, path + '.candidateObservations.sizeBytes') : null
    const key = 'candidate\0' + entry
    if (!/\.(json|css)$/i.test(entry) || /[%?#:\x00-\x20]/.test(entry) ||
        entry.split('/').some(segment => segment.toLowerCase() === 'node_modules') ||
        (route === 'relative' && entry !== literal) || seen.has(entry) ||
        (state !== 'absent' && index !== candidates.length - 1) || digest !== observation.contentSha256 ||
        size !== observation.sizeBytes || (size !== null && size > 1024 * 1024) ||
        (state !== 'unknown' && (states.get(key) !== state || premises.get(key) !== digest))) {
      fail(path + '.candidateObservations', 'candidate is inconsistent with the exact route or premises')
    }
    seen.add(entry)
    terminal = observation
  }
  const target = proof.target === null ? null : requireObj(proof.target, path + '.target')
  if (physicalState === 'present') {
    if (!target || !terminal || terminal.state !== 'file') fail(path, 'present evidence requires a qualified target')
    const keys = ['path', 'contentSha256', 'sizeBytes', 'selectedInventoryRelation']
    requireClosed(target, path + '.target', keys, keys)
    const entry = terminal.path as string
    if (target.path !== entry || target.contentSha256 !== terminal.contentSha256 || target.sizeBytes !== terminal.sizeBytes ||
        !entry.toLowerCase().endsWith('.' + kind)) fail(path + '.target', 'does not match the terminal file observation')
    const record = selected.get(entry)
    const foldedConflict = platform === 'win32' && !record && [...selected.keys()].some(key => key.toLowerCase() === entry.toLowerCase())
    if (foldedConflict || record && (record.contentSha256 !== target.contentSha256 || record.sizeBytes !== target.sizeBytes) ||
        target.selectedInventoryRelation !== (record ? 'selected' : inventoryComplete ? 'outside-selection' : 'unknown')) {
      fail(path + '.target', 'contradicts the authenticated inventory')
    }
  } else if (target !== null) fail(path + '.target', 'requires physical presence')
  if (physicalState === 'absent' && (route !== 'relative' || terminal?.state !== 'absent' ||
      !String(terminal.path).toLowerCase().endsWith('.' + kind) ||
      selected.has(terminal.path as string) || platform === 'win32' && [...selected.keys()].some(
        entry => entry.toLowerCase() === String(terminal.path).toLowerCase()))) fail(path, 'absence requires an exact qualified relative candidate')
  const persistedConflict = targetPaths?.some(candidate => candidate !== target?.path)
  const staleEarlier = candidates.some(item => {
    const observation = item as Obj
    const recorded = selected.get(observation.path as string)
    return recorded && (observation.state !== 'file' || recorded.contentSha256 !== observation.contentSha256 ||
      recorded.sizeBytes !== observation.sizeBytes)
  })
  if (complete && staleEarlier) fail(path, 'a stale candidate prevents a complete resource route')
  if (proof.selectedExecutableTargetUpperBound === null) {
    if (!reasons.length) fail(path, 'requires a reason for the open executable bound')
  } else if (!Array.isArray(proof.selectedExecutableTargetUpperBound) || proof.selectedExecutableTargetUpperBound.length ||
      !complete || !inventoryComplete || reasons.length || persistedConflict || staleEarlier) {
    fail(path, 'invalid executable-domain exclusion')
  }
}

/** Validate negotiated evidence against the caller's already authenticated artifact and fact. */
export function validatePackageReferenceProof(
  value: unknown, artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
): asserts value is PackageReferenceProof {
  const path = '$.packageReferenceProof'
  const proof = requireObj(value, path)
  const fields = ['schemaVersion', 'profile', 'pathIdentityProfile', 'snapshotId', 'selectionFingerprint',
    'selectedDomainDigest', 'originFile', 'originContentSha256', 'importFactId', 'originSpan', 'sourceSpecifier',
    'resolutionPlatform', 'resolutionMode', 'compilerVersion', 'nodeVersion', 'referenceKind', 'routeKind',
    'packageScope', 'packageName', 'packageRoot', 'packageVersion', 'routes', 'routeCompleteness',
    'selectedTargetUpperBound', 'premiseRefs', 'reasonCodes']
  requireClosed(proof, path, fields, fields)
  const { platform } = validateReferenceIdentity(proof, path, artifact, file, fact, PACKAGE_REFERENCE_PROFILE)
  validatePackageRoute(proof, path, artifact, file, proof.sourceSpecifier as string, platform, fact.targetPaths)
  if (Buffer.byteLength(JSON.stringify(proof)) > 1024 * 1024) fail(path, 'exceeds the response budget')
}

function validatePackageRoute(proof: Obj, path: string, artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile,
  specifier: string, platform: 'win32' | 'posix', targetPaths: readonly string[] | undefined,
): void {
  const selected = new Map(artifact.files.map(item => [item.path, item]))
  const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const mode = requireNullable(proof.resolutionMode, path + '.resolutionMode',
    (entry, field) => requireOneOf(entry, ['bundler-esm', 'nodenext-esm'], field))
  const kind = requireOneOf(proof.referenceKind, ['type-only', 'value-bearing', 'unknown'], path + '.referenceKind')
  const routeKind = requireOneOf(proof.routeKind,
    ['configured-local', 'package-imports', 'package-self-reference', 'installed-package', 'node-builtin', 'unknown'], path + '.routeKind')
  const completeness = requireOneOf(proof.routeCompleteness, ['complete', 'partial', 'unsupported'], path + '.routeCompleteness')
  for (const [key, prefix] of [['compilerVersion', ''], ['nodeVersion', 'v']]) {
    if (!new RegExp('^' + prefix + '\\d+\\.\\d+\\.\\d+(?:[-+][a-zA-Z0-9.+-]+)?$').test(requireText(proof[key], path + '.' + key))) {
      fail(path + '.' + key, 'must identify a concrete version')
    }
  }
  const scope = requireNullable(proof.packageScope, path + '.packageScope', requireModifierPath)
  const root = proof.packageRoot === '.' ? '.' : requireNullable(proof.packageRoot, path + '.packageRoot', requireModifierPath)
  const name = requireNullable(proof.packageName, path + '.packageName', requireText)
  const version = requireNullable(proof.packageVersion, path + '.packageVersion', requireText)
  if (name !== null && !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) fail(path, 'invalid package name')
  if (version !== null && !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(version)) fail(path, 'invalid package version')
  if (root === null && (name !== null || version !== null) ||
      ['configured-local', 'node-builtin', 'unknown'].includes(routeKind) && root !== null) fail(path, 'inconsistent package identity')
  if (routeKind === 'package-imports' && !specifier.startsWith('#') ||
      routeKind === 'package-self-reference' && root !== null &&
        (!name || specifier !== name && !specifier.startsWith(name + '/'))) {
    fail(path, 'route kind does not match the source specifier')
  }

  const reasons = requireStringArray(proof.reasonCodes, path + '.reasonCodes', true)
  if (reasons.some((reason, index) => index > 0 && reasons[index - 1] >= reason ||
      !(PACKAGE_REFERENCE_REASON_CODES as readonly string[]).includes(reason))) fail(path + '.reasonCodes', 'invalid reason order or code')
  const { premiseRefs, premises } = validateReferencePremises(proof.premiseRefs, path + '.premiseRefs')
  const packageMetadata = (entry: string) => premises.get('package-metadata\0' + entry)
  if (scope !== null && (!(scope === 'package.json' || scope.endsWith('/package.json')) || !packageMetadata(scope)) ||
      root !== null && !packageMetadata(root === '.' ? 'package.json' : root + '/package.json')) {
    fail(path, 'missing authenticated package metadata premise')
  }
  if (root !== null && ['package-imports', 'package-self-reference'].includes(routeKind) &&
      scope !== (root === '.' ? 'package.json' : root + '/package.json')) fail(path, 'inconsistent originating package scope')

  const routes = requireArray(proof.routes, path + '.routes')
  const required = kind === 'value-bearing' ? ['compiler', 'value'] : kind === 'type-only' ? ['compiler'] : []
  if (routes.length !== required.length) fail(path + '.routes', 'requires exactly the applicable routes')
  const bound = new Set<string>()
  let qualified = 0
  let unknownRelation = false
  const authenticatedConfig = premiseRefs.some(item => (item as Obj).role === 'config' && (item as Obj).state === 'file')
  for (const [index, item] of routes.entries()) {
    const route = requireObj(item, path + '.routes')
    if (route.role !== required[index]) fail(path + '.routes', 'invalid or repeated route role')
    if (route.status === 'indeterminate') {
      const keys = ['role', 'status', 'reasonCode']
      requireClosed(route, path + '.routes', keys, keys)
      if (!reasons.includes(route.reasonCode as string)) fail(path + '.routes', 'missing route reason')
      continue
    }
    if (route.status !== 'qualified' || mode === null || routeKind === 'unknown' ||
        !authenticatedConfig || premises.get('path\0' + file.path) !== file.contentSha256 ||
        reasons.includes('REFERENCE_PREMISE_CHANGED') || reasons.includes('REFERENCE_RESPONSE_BUDGET_EXCEEDED') ||
        ['package-imports', 'package-self-reference'].includes(routeKind) && (scope === null || root === null)) {
      fail(path + '.routes', 'unqualified route context')
    }
    qualified++
    if (route.entryKind === 'builtin') {
      const keys = ['role', 'status', 'entryKind', 'builtinSpecifier']
      requireClosed(route, path + '.routes', keys, keys)
      if (route.role !== 'value' || mode !== 'nodenext-esm' || routeKind !== 'node-builtin' ||
          route.builtinSpecifier !== specifier) fail(path + '.routes', 'inconsistent built-in observation')
      continue
    }
    const keys = ['role', 'status', 'entryKind', 'path', 'contentSha256', 'selectedDomainRelation']
    requireClosed(route, path + '.routes', keys, keys)
    const entry = requireModifierPath(route.path, path + '.routes.path')
    const hash = requireSha(route.contentSha256, path + '.routes.contentSha256')
    if (premises.get('candidate\0' + entry) !== hash) fail(path + '.routes', 'missing physical entry premise')
    const entryKind = requireOneOf(route.entryKind, ['source', 'declaration', 'value'], path + '.routes.entryKind')
    const declaration = /\.d\.[cm]?ts$/.test(entry)
    if (route.role === 'compiler' ? entryKind !== (declaration ? 'declaration' : 'source') || !/\.[cm]?[jt]sx?$/.test(entry)
      : entryKind !== 'value' || !/\.[cm]?js$/.test(entry) || routeKind === 'node-builtin') {
      fail(path + '.routes', 'entry kind is incompatible with the route role or path')
    }
    if (routeKind === 'installed-package' && (!root || !name || !version || !scope ||
        !(root === 'node_modules/' + name || root.endsWith('/node_modules/' + name)) || !entry.startsWith(root + '/'))) {
      fail(path + '.routes', 'entry lacks a matching installed package identity')
    }
    const inventoryEntry = selected.get(entry)
    const foldedConflict = platform === 'win32' && !inventoryEntry &&
      artifact.files.some(file => file.path.toLowerCase() === entry.toLowerCase())
    const relation = inventoryEntry ? inventoryEntry.contentSha256 === hash ? 'selected' : 'unknown' :
      inventoryComplete && !foldedConflict ? 'outside-selection' : 'unknown'
    if (route.selectedDomainRelation !== relation &&
        !(relation === 'selected' && route.selectedDomainRelation === 'unknown' && reasons.includes('RECORDED_TARGET_CONFLICT'))) {
      fail(path + '.routes', 'selected relation contradicts the inventory')
    }
    if (route.selectedDomainRelation === 'selected') bound.add(entry)
    if (route.selectedDomainRelation === 'unknown') unknownRelation = true
  }
  if (completeness === 'complete') {
    const upper = requireArray(proof.selectedTargetUpperBound, path + '.selectedTargetUpperBound')
    const expected = [...bound].sort()
    const fold = (entry: string) => platform === 'win32' ? entry.toLowerCase() : entry
    if (!inventoryComplete || unknownRelation || !required.length || qualified !== required.length || reasons.length ||
        upper.length !== expected.length || upper.some((entry, index) => entry !== expected[index]) ||
        targetPaths?.some(entry => !bound.has(entry)) || routeKind === 'configured-local' && !upper.length ||
        routeKind === 'installed-package' && !upper.length && root !== null &&
          artifact.files.some(entry => fold(entry.path).startsWith(fold(root) + '/'))) {
      fail(path + '.selectedTargetUpperBound', 'invalid complete selected-domain bound')
    }
  } else if (proof.selectedTargetUpperBound !== null || !reasons.length ||
      (completeness === 'partial') !== (qualified > 0)) {
    fail(path, 'invalid incomplete proof')
  }
}

function containsModifierSpan(outer: ExactAuditSpan, inner: ExactAuditSpan): boolean {
  return (outer.startLine < inner.startLine || outer.startLine === inner.startLine && outer.startColumn <= inner.startColumn) &&
    (outer.endLine > inner.endLine || outer.endLine === inner.endLine && outer.endColumn >= inner.endColumn)
}

function sameMembers(value: unknown, expected: readonly unknown[]): boolean {
  return Array.isArray(value) && value.length === expected.length && value.every((entry, index) => entry === expected[index])
}

function destinationReasons(value: unknown, path: string): string[] {
  const reasons = requireStringArray(value, path, true)
  if (reasons.some((reason, index) => !(DESTINATION_DOMAIN_REASONS as readonly string[]).includes(reason) ||
      index > 0 && reasons[index - 1]! >= reason)) fail(path, 'invalid or unordered reason codes')
  return reasons
}

function domainRelativePath(root: string, absolute: string, platform: 'win32' | 'posix'): string | null {
  const base = root.replace(/\\/g, '/').replace(/\/$/, '')
  const normalized = posix.normalize(absolute.replace(/\\/g, '/'))
  const prefix = normalized.slice(0, base.length + 1)
  const matches = platform === 'win32' ? prefix.toLowerCase() === (base + '/').toLowerCase() : prefix === base + '/'
  return matches ? normalized.slice(base.length + 1) || null : null
}

function domainUrlRelativePath(root: string, value: string, platform: 'win32' | 'posix'): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'file:' || url.host || url.search || url.hash || url.href !== value ||
        /%2f|%5c/i.test(url.pathname)) return null
    const absolute = decodeURIComponent(platform === 'win32' ? url.pathname.slice(1) : url.pathname)
    return domainRelativePath(root, absolute, platform)
  } catch {
    return null
  }
}

/** Verify closed destination evidence against the authenticated expression and inventory. */
export function validateDestinationDomainProof(
  value: unknown, artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
): asserts value is DestinationDomainProof {
  const path = '$.destinationDomainProof'
  const proof = requireObj(value, path)
  const fields = ['schemaVersion', 'profile', 'pathIdentityProfile', 'snapshotId', 'selectionFingerprint',
    'selectedDomainDigest', 'originFile', 'originContentSha256', 'importExpressionFactId', 'originSpan', 'operandSpan',
    'resolutionPlatform', 'evaluationProfile', 'operandCompleteness', 'operandPremiseRefs', 'alternatives',
    'selectedTargetUpperBound', 'reasonCodes']
  requireClosed(proof, path, fields, fields)
  if (artifact.schemaVersion !== '1.2.0' || !artifact.files.includes(file) || !file.facts.includes(fact) ||
      fact.kind !== 'dynamic-import-expression' || fact.extractionMethod !== 'typescript-ast' ||
      (file.language !== 'typescript' && file.language !== 'javascript')) fail(path, 'requires an authenticated JS/TS expression')
  const selected = new Map(artifact.files.map(entry => [entry.path, entry]))
  const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const digest = createHash('sha256').update(JSON.stringify([...selected.keys()].sort())).digest('hex')
  const identity = {
    schemaVersion: '1.0.0', profile: DESTINATION_DOMAIN_PROFILE, pathIdentityProfile: 'selected-source-path-v1',
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: digest, originFile: file.path, originContentSha256: file.contentSha256, importExpressionFactId: fact.id,
  }
  for (const [key, expected] of Object.entries(identity)) {
    if (proof[key] !== expected) fail(path + '.' + key, 'does not match the authenticated identity')
  }
  requireSha(proof.originContentSha256, path + '.originContentSha256')
  const checkSpan = (value: unknown, expected: SourceAuditFact['span'] | undefined, field: string) => {
    const span = requireExactModifierSpan(value, path + '.' + field, file.path)
    if (!expected || (['startLine', 'startColumn', 'endLine', 'endColumn'] as const).some(key => span[key] !== expected[key])) {
      fail(path + '.' + field, 'does not match the authenticated span')
    }
    return span
  }
  const originSpan = checkSpan(proof.originSpan, fact.span, 'originSpan')
  const operandSpan = checkSpan(proof.operandSpan, fact.operandSpan, 'operandSpan')
  if (!containsModifierSpan(originSpan, operandSpan)) fail(path, 'operand escapes the recorded call')
  const platform = requireOneOf(proof.resolutionPlatform, ['win32', 'posix'], path + '.resolutionPlatform')
  const evaluation = requireOneOf(proof.evaluationProfile, ['bounded-string', 'bounded-static-path', 'mixed', 'unknown'], path)
  const completeness = requireOneOf(proof.operandCompleteness, ['complete', 'modeled', 'incomplete'], path)
  const reasons = destinationReasons(proof.reasonCodes, path + '.reasonCodes')
  const operands = requireArray(proof.operandPremiseRefs, path + '.operandPremiseRefs')
  const alternatives = requireArray(proof.alternatives, path + '.alternatives')
  if (operands.length > 256 || alternatives.length > 64 || Buffer.byteLength(JSON.stringify(proof)) > 1024 * 1024) {
    fail(path, 'exceeds the destination evidence budget')
  }
  if (completeness === 'incomplete') {
    if (evaluation !== 'unknown' || !reasons.length ||
        proof.selectedTargetUpperBound !== null) fail(path, 'inconsistent incomplete operand evidence')
    if (!alternatives.length) {
      if (operands.length) fail(path, 'orphaned operand premises')
      return
    }
  }
  if (!alternatives.length || !operands.length || file.status !== 'parsed' ||
      file.capabilities['dynamic-import-expressions'] !== 'complete' ||
      (completeness === 'complete' && evaluation !== 'bounded-string' ||
      completeness === 'modeled' && evaluation !== 'mixed' && evaluation !== 'bounded-static-path')) {
    fail(path, 'inconsistent operand evaluation and completeness')
  }
  const seenPremises = new Set<string>()
  let hasOperation = false
  for (const [index, item] of operands.entries()) {
    const premise = requireObj(item, path)
    const keys = ['type', 'filePath', 'contentSha256', 'span', 'role']
    requireClosed(premise, path, keys, keys)
    const role = requireOneOf(premise.role, ['operand', 'binding', 'operation', 'guard'], path)
    const span = requireExactModifierSpan(premise.span, path, file.path)
    const key = [role, span.startLine, span.startColumn].join(':')
    if (premise.type !== 'source-span' || premise.filePath !== file.path || premise.contentSha256 !== file.contentSha256 ||
        seenPremises.has(key) || (index === 0) !== (role === 'operand')) fail(path, 'invalid operand premise identity')
    if (!index) checkSpan(span, operandSpan, 'operandPremiseRefs[0].span')
    if (role === 'operation') hasOperation = true
    seenPremises.add(key)
  }
  if (completeness !== 'incomplete' && hasOperation !== (completeness === 'modeled')) {
    fail(path, 'operand profile contradicts its operation premises')
  }

  const linked = fact.literalImportFactId ? file.facts.find(entry => entry.id === fact.literalImportFactId) : undefined
  if (fact.literalImportFactId && (!linked || alternatives.length !== 1 || (alternatives[0] as Obj)?.value !== linked.sourceSpecifier)) {
    fail(path, 'contradicts the linked literal operand')
  }
  const targetPaths = [...(fact.targetPaths ?? []), ...(linked?.targetPaths ?? [])]
  const folded = platform === 'win32' ? new Set([...selected.keys()].map(entry => entry.toLowerCase())) : null
  const seen = new Set<string>()
  const union = new Set<string>()
  const allReasons = new Set<string>(inventoryComplete ? [] : ['INCOMPLETE_SELECTION'])
  let allBounded = inventoryComplete && completeness === 'complete'
  let modeled = 0
  let physicalCount = 0
  let premiseCount = 0
  for (const [index, item] of alternatives.entries()) {
    const alternative = requireObj(item, path)
    const keys = ['alternativeIndex', 'value', 'valueKind', 'premiseIndexes', 'destinationKind', 'qualification',
      'selectedSourceWitnesses', 'physicalEntries', 'selectedTargetUpperBound', 'resolutionPremiseRefs', 'routeEvidence', 'reasonCodes']
    requireClosed(alternative, path, keys, keys)
    const operandValue = alternative.value
    const valueKind = requireOneOf(alternative.valueKind, ['module-specifier', 'physical-path', 'file-url'], path)
    const destination = requireOneOf(alternative.destinationKind, ['selected-source', 'package', 'resource', 'builtin', 'unknown'], path)
    const qualification = requireOneOf(alternative.qualification, ['complete', 'partial', 'unsupported'], path)
    if (typeof operandValue !== 'string' || Buffer.byteLength(operandValue) > 4096 || alternative.alternativeIndex !== index ||
        seen.has(operandValue) || !sameMembers(alternative.premiseIndexes, operands.map((_, i) => i)) ||
        /^file:/i.test(operandValue) !== (valueKind === 'file-url')) fail(path, 'invalid alternative identity or premise indexes')
    seen.add(operandValue)
    const altReasons = destinationReasons(alternative.reasonCodes, path)
    altReasons.forEach(reason => allReasons.add(reason))
    const isModeled = altReasons.includes('STATIC_MODEL_ONLY')
    const absolute = operandValue.startsWith('/') || /^[A-Za-z]:[\\/]/.test(operandValue) ||
      platform === 'win32' && operandValue.startsWith('\\')
    if (absolute && valueKind === 'module-specifier' || !absolute && valueKind === 'physical-path' && !isModeled) {
      fail(path, 'path-valued operand contradicts its value kind')
    }
    if (isModeled) modeled++
    const { states, premises, premiseRefs } = validateReferencePremises(alternative.resolutionPremiseRefs, path)
    premiseCount += premiseRefs.length
    const physical = requireArray(alternative.physicalEntries, path)
    physicalCount += physical.length
    const physicalByPath = new Map<string, Obj>()
    let previous = ''
    for (const raw of physical) {
      const entry = requireObj(raw, path)
      const fields = ['path', 'state', 'contentSha256', 'sizeBytes', 'entryKind', 'selectedInventoryRelation']
      requireClosed(entry, path, fields, fields)
      const name = requireModifierPath(entry.path, path)
      const state = requireOneOf(entry.state, ['file', 'absent', 'directory', 'unknown'], path)
      const hash = state === 'file' ? requireSha(entry.contentSha256, path) : null
      const size = state === 'file' ? requireNonNegInt(entry.sizeBytes, path) : null
      const kind = requireOneOf(entry.entryKind, ['source', 'declaration', 'value', 'json', 'css', 'unknown'], path)
      const recorded = selected.get(name)
      const relation = recorded && recorded.contentSha256 === hash && recorded.sizeBytes === size && state === 'file'
        ? 'selected' : !recorded && inventoryComplete && !folded?.has(name.toLowerCase()) ? 'outside-selection' : 'unknown'
      const candidate = 'candidate\0' + name
      if (name <= previous || size !== entry.sizeBytes || hash !== entry.contentSha256 ||
          (state !== 'unknown' && (states.get(candidate) !== state || premises.get(candidate) !== hash)) ||
          (state === 'unknown' && states.has(candidate)) || relation !== entry.selectedInventoryRelation ||
          (kind === 'source' && !/\.[cm]?[jt]sx?$/.test(name)) ||
          (kind === 'declaration' && !/\.d\.[cm]?ts$/i.test(name)) ||
          ((kind === 'json' || kind === 'css') && !name.toLowerCase().endsWith('.' + kind))) fail(path, 'invalid physical entry')
      previous = name
      physicalByPath.set(name, entry)
    }
    if (premiseRefs.some(ref => (ref as Obj).role === 'candidate' && !physicalByPath.has((ref as Obj).path as string))) {
      fail(path, 'physical observations omit a candidate premise')
    }
    const exact = valueKind === 'file-url' ? domainUrlRelativePath(artifact.source.projectRoot, operandValue, platform) : null
    const expectedWitnesses = new Set<string>()
    let routeBound: readonly string[] | null = null
    let qualifiedRoute = false
    if (alternative.routeEvidence !== null) {
      const route = requireObj(alternative.routeEvidence, path)
      if (route.kind === 'package') {
        const fields = ['kind', 'resolutionMode', 'compilerVersion', 'nodeVersion', 'referenceKind', 'routeKind', 'packageScope',
          'packageName', 'packageRoot', 'packageVersion', 'routes', 'routeCompleteness', 'selectedTargetUpperBound', 'reasonCodes']
        requireClosed(route, path, fields, fields)
        if (valueKind !== 'module-specifier' || route.referenceKind !== 'value-bearing' ||
            destination !== (route.routeKind === 'node-builtin' ? 'builtin' : 'package')) fail(path, 'invalid package occurrence')
        validatePackageRoute({ ...route, premiseRefs }, path, artifact, file, operandValue, platform, targetPaths)
        for (const item of route.routes as Obj[]) {
          if (item.status !== 'qualified') continue
          qualifiedRoute = true
          if (item.entryKind === 'builtin') continue
          const observed = physicalByPath.get(item.path as string)
          if (!observed || observed.contentSha256 !== item.contentSha256 || observed.selectedInventoryRelation !== item.selectedDomainRelation) {
            fail(path, 'package route is missing its matching physical entry')
          }
          if (item.selectedDomainRelation === 'selected' && !/\.d\.[cm]?ts$/i.test(String(item.path)) &&
              !(route.reasonCodes as string[]).includes('RECORDED_TARGET_CONFLICT')) expectedWitnesses.add(item.path as string)
        }
        routeBound = route.selectedTargetUpperBound === null ? null :
          (route.selectedTargetUpperBound as string[]).filter(entry => !/\.d\.[cm]?ts$/i.test(entry))
      } else {
        const fields = ['kind', 'resolutionMode', 'routeKind', 'resourceKind', 'candidateObservations',
          'routeComplete', 'physicalState', 'target', 'selectedExecutableTargetUpperBound', 'loaderSemantics', 'reasonCodes']
        requireClosed(route, path, fields, fields)
        if (route.kind !== 'resource' || destination !== 'resource' || valueKind === 'physical-path' ||
            (valueKind === 'file-url' && !exact)) fail(path, 'invalid resource occurrence')
        const relative = exact ? posix.relative(posix.dirname(file.path), exact) : null
        const specifier = relative && !relative.startsWith('../') ? './' + relative : relative ?? operandValue
        validateResourceRoute({ ...route, premiseRefs }, path, artifact, file, specifier, platform, targetPaths)
        for (const item of route.candidateObservations as Obj[]) {
          if (item.state === 'unknown') continue
          const observed = physicalByPath.get(item.path as string)
          if (!observed || observed.state !== item.state || observed.contentSha256 !== item.contentSha256 ||
              observed.sizeBytes !== item.sizeBytes) fail(path, 'resource route is missing its matching physical entry')
        }
        routeBound = route.selectedExecutableTargetUpperBound as [] | null
      }
    } else if (destination === 'selected-source') {
      const relative = /^\.\.?\//.test(operandValue)
      if (valueKind === 'physical-path' || (valueKind === 'file-url' && !exact) ||
          platform !== (process.platform === 'win32' ? 'win32' : 'posix')) fail(path, 'unqualified source route context')
      // Rebuild the qualified family and its live premises without using any
      // candidate, witness or bound supplied by the serialized alternative.
      const qualified = qualifySourceReference({
        mechanism: 'dynamic-import', artifact, file, fact, linkedFact: linked,
        originContentSha256: file.contentSha256!,
      }, exact ? relativeCandidate(file.path, exact) : operandValue, {
        status: 'indeterminate', candidatePaths: [], selectionComplete: inventoryComplete,
      }, exact !== null)
      if (!qualified.candidateDomain || !sameMembers([...physicalByPath.keys()], qualified.candidateDomain)) {
        fail(path, 'invalid source candidate family')
      }
      for (const ref of qualified.premiseRefs) {
        const key = ref.role + '\0' + ref.path
        if (states.get(key) !== ref.state || premises.get(key) !== ref.contentSha256) {
          fail(path, 'missing or stale source route premise')
        }
      }
      let outsideFile = false
      for (const [name, entry] of physicalByPath) {
        if (entry.entryKind !== 'source' || entry.state !== 'file' && entry.state !== 'absent' ||
            entry.selectedInventoryRelation === 'unknown' && inventoryComplete) fail(path, 'invalid source candidate family')
        if (entry.selectedInventoryRelation === 'selected') expectedWitnesses.add(name)
        else if (entry.state === 'file') outsideFile = true
      }
      if (!sameMembers([...expectedWitnesses], qualified.targets.map(target => target.path).sort())) {
        fail(path, 'invalid qualified source witness set')
      }
      routeBound = inventoryComplete && !outsideFile && (relative || exact) && !targetPaths.some(entry => !expectedWitnesses.has(entry)) ?
        [...expectedWitnesses].sort() : null
    } else if (destination !== 'unknown' ||
        physical.length && (valueKind !== 'physical-path' || physical.length !== 1 ||
          !physicalByPath.has(domainRelativePath(artifact.source.projectRoot, operandValue, platform) ?? ''))) {
      fail(path, 'missing or incompatible destination route')
    }
    const witnesses = requireArray(alternative.selectedSourceWitnesses, path)
    const expected = [...expectedWitnesses].sort()
    if (witnesses.length !== expected.length) fail(path, 'incomplete selected witness set')
    for (const [i, item] of witnesses.entries()) {
      const witness = requireObj(item, path)
      requireClosed(witness, path, ['path', 'contentSha256'], ['path', 'contentSha256'])
      const entry = selected.get(expected[i]!)
      if (!entry?.contentSha256 || witness.path !== entry.path || witness.contentSha256 !== entry.contentSha256 ||
          !['javascript', 'typescript'].includes(entry.language) || physicalByPath.get(entry.path)?.state !== 'file') {
        fail(path, 'fabricated selected witness')
      }
    }
    const bound = alternative.selectedTargetUpperBound
    const expectedBound = isModeled ? null : routeBound
    const expectedQualification = expectedBound !== null ? 'complete' : physical.length || qualifiedRoute ? 'partial' : 'unsupported'
    if (qualification !== expectedQualification || (qualification === 'complete') !== (altReasons.length === 0) ||
        (expectedBound === null ? bound !== null : !sameMembers(bound, expectedBound))) fail(path, 'invalid alternative bound')
    if (bound === null) allBounded = false
    else for (const entry of bound as string[]) union.add(entry)
  }
  if (physicalCount > 256 || premiseCount > 1024 ||
      (evaluation === 'bounded-static-path' ? modeled !== alternatives.length : evaluation === 'mixed' ? modeled === 0 ||
        modeled === alternatives.length : evaluation === 'bounded-string' && modeled !== 0) ||
      (completeness === 'incomplete' ? [...allReasons].some(reason => !reasons.includes(reason)) ||
        !reasons.some(reason => !allReasons.has(reason)) : !sameMembers(reasons, [...allReasons].sort())) ||
      (allBounded ? !sameMembers(proof.selectedTargetUpperBound, [...union].sort()) : proof.selectedTargetUpperBound !== null)) {
    fail(path, 'invalid aggregate evidence or selected-target bound')
  }
}

function validateTestModifierProof(value: unknown, page: Obj, file: Obj): void {
  const path = '$.testModifierProof'
  if ((file.language !== 'typescript' && file.language !== 'javascript') ||
      (file.status !== 'parsed' && file.status !== 'partial')) fail(path, 'requires an eligible JS/TS file')
  const proof = requireObj(value, path)
  const keys = ['schemaVersion', 'profile', 'snapshotId', 'selectionFingerprint', 'selectedDomainDigest',
    'originFile', 'originContentSha256', 'coverage', 'runnerBinding', 'observations', 'reasonCodes']
  requireClosed(proof, path, keys, keys)
  if (proof.schemaVersion !== '1.0.0' || proof.profile !== TEST_MODIFIER_PROOF_PROFILE) fail(path, 'has an unsupported schema or profile')
  const origin = requireModifierPath(proof.originFile, path + '.originFile')
  requireSha(proof.selectionFingerprint, path + '.selectionFingerprint')
  requireSha(proof.selectedDomainDigest, path + '.selectedDomainDigest')
  if (proof.snapshotId !== page.snapshotId || origin !== file.path ||
      requireSha(proof.originContentSha256, path + '.originContentSha256') !== file.contentSha256) fail(path, 'must bind to the page file')
  const coverage = requireOneOf(proof.coverage, ['complete', 'partial'], path + '.coverage')
  if (coverage === 'complete' && file.status !== 'parsed') fail(path + '.coverage', 'requires a parsed file for complete coverage')
  const reasons = requireArray(proof.reasonCodes, path + '.reasonCodes')
  if (reasons.length > TEST_MODIFIER_PROOF_REASONS.length || (reasons.length === 0) !== (coverage === 'complete')) {
    fail(path + '.reasonCodes', 'must agree with coverage and respect the reason budget')
  }
  let previousReason = ''
  for (const reason of reasons) {
    const code = requireOneOf(reason, TEST_MODIFIER_PROOF_REASONS, path + '.reasonCodes')
    if (code <= previousReason) fail(path + '.reasonCodes', 'must be unique and sorted')
    previousReason = code
  }

  const runnerPath = path + '.runnerBinding'
  const runner = requireObj(proof.runnerBinding, runnerPath)
  const runnerKeys = ['kind', 'localName', 'bindingSpan', 'baseLocalName', 'baseImportSpan', 'extensionSpan', 'wrapper']
  requireClosed(runner, runnerPath, runnerKeys, runnerKeys)
  const kind = requireOneOf(runner.kind, ['direct-playwright', 'local-extended-playwright', 'imported-extended-playwright'], runnerPath + '.kind')
  if (runner.localName !== 'test' || typeof runner.baseLocalName !== 'string' || !runner.baseLocalName) fail(runnerPath, 'has an invalid binding name')
  const binding = requireExactModifierSpan(runner.bindingSpan, runnerPath + '.bindingSpan', origin)
  const basePath = kind === 'imported-extended-playwright' ? validateModifierWrapper(runner.wrapper, proof, origin) : origin
  if (kind !== 'imported-extended-playwright' && runner.wrapper !== null) fail(runnerPath + '.wrapper', 'must be null for an origin binding')
  const base = requireExactModifierSpan(runner.baseImportSpan, runnerPath + '.baseImportSpan', basePath)
  if (kind === 'direct-playwright') {
    if (runner.baseLocalName !== 'test' || runner.extensionSpan !== null ||
        !containsModifierSpan(base, binding) || !containsModifierSpan(binding, base)) fail(runnerPath, 'has inconsistent direct binding spans')
  } else {
    const extension = requireExactModifierSpan(runner.extensionSpan, runnerPath + '.extensionSpan', basePath)
    const declaration = kind === 'local-extended-playwright' ? binding :
      (runner.wrapper as { exportBindingSpan: ExactAuditSpan }).exportBindingSpan
    if (!containsModifierSpan(declaration, extension)) fail(runnerPath + '.extensionSpan', 'must be inside its variable declaration')
  }

  const observations = requireArray(proof.observations, path + '.observations')
  if (observations.length > TEST_MODIFIER_PROOF_MAX_OBSERVATIONS) fail(path + '.observations', 'exceeds the observation budget')
  let previous: TestModifierObservation | undefined
  for (const [index, item] of observations.entries()) {
    const at = `${path}.observations[${index}]`
    const observation = requireObj(item, at)
    const keys = ['modifier', 'calleeSpan', 'callSpan']
    requireClosed(observation, at, keys, keys)
    const modifier = requireOneOf(observation.modifier, ['skip', 'only'] as const, at + '.modifier')
    const calleeSpan = requireExactModifierSpan(observation.calleeSpan, at + '.calleeSpan', origin)
    const callSpan = requireExactModifierSpan(observation.callSpan, at + '.callSpan', origin)
    if (!containsModifierSpan(callSpan, calleeSpan)) fail(at + '.calleeSpan', 'must be contained within the call')
    const current = { modifier, calleeSpan, callSpan }
    if (previous && compareTestModifierObservations(previous, current) >= 0) fail(at, 'must have a unique, sorted identity')
    previous = current
  }
  if (Buffer.byteLength(JSON.stringify(value)) > TEST_MODIFIER_PROOF_MAX_BYTES) fail(path, 'exceeds the serialized proof budget')
}

function validateTestModifierChainProof(page: Obj, file: Obj, pageFacts: Obj[], artifact?: SourceAuditEvidenceArtifact): void {
  const path = '$.testModifierChainProof'
  const proof = requireObj(page.testModifierChainProof, path)
  const keys = ['schemaVersion', 'profile', 'pathIdentityProfile', 'snapshotId', 'selectionFingerprint', 'selectedDomainDigest',
    'originFile', 'originContentSha256', 'coverage', 'participatingFiles', 'chains', 'observations', 'reasonCodes']
  requireClosed(proof, path, keys, keys)
  if (proof.schemaVersion !== '1.0.0' || proof.profile !== TEST_MODIFIER_CHAIN_PROFILE ||
      proof.pathIdentityProfile !== 'selected-source-path-v1') fail(path, 'has an unsupported schema or profile')
  const origin = requireModifierPath(proof.originFile, path + '.originFile')
  const originHash = requireSha(proof.originContentSha256, path + '.originContentSha256')
  requireSha(proof.selectionFingerprint, path + '.selectionFingerprint')
  requireSha(proof.selectedDomainDigest, path + '.selectedDomainDigest')
  if (proof.snapshotId !== page.snapshotId || origin !== file.path || originHash !== file.contentSha256 ||
      artifact && (artifact.schemaVersion !== '1.2.0' || proof.snapshotId !== artifact.source.snapshotId ||
        proof.selectionFingerprint !== artifact.source.selectionFingerprint ||
        proof.selectedDomainDigest !== declarationSelectedDomainDigest(artifact))) fail(path, 'does not match authenticated page or artifact identities')

  const coverage = requireOneOf(proof.coverage, ['complete', 'partial', 'unsupported'], path + '.coverage')
  const eligible = (entry: Obj | SourceAuditFile) => (entry.language === 'typescript' || entry.language === 'javascript') &&
    (entry.status === 'parsed' || entry.status === 'partial')
  if (coverage !== 'unsupported' && !eligible(file) || coverage === 'complete' && file.status !== 'parsed') {
    fail(path, 'has incompatible source analysis and coverage')
  }
  const reasons = requireStringArray(proof.reasonCodes, path + '.reasonCodes', true)
  if ((coverage === 'complete') !== (reasons.length === 0) ||
      coverage === 'unsupported' && !reasons.includes('INCOMPLETE_SOURCE_ANALYSIS') ||
      reasons.some((reason, index) => !TEST_MODIFIER_CHAIN_REASONS.some(code => code === reason) ||
        index > 0 && reason <= reasons[index - 1]!)) fail(path, 'has inconsistent or unordered reason codes')

  if (Buffer.byteLength(JSON.stringify(proof)) > TEST_MODIFIER_PROOF_MAX_BYTES) fail(path, 'exceeds the serialized proof budget')
  const selected = new Map(artifact?.files.map(entry => [entry.path, entry]))
  const participating = new Map<string, { hash: string; size: number; lines: number | null }>()
  const participants = requireArray(proof.participatingFiles, path + '.participatingFiles')
  if (participants.length > TEST_MODIFIER_CHAIN_MAX_FILES) fail(path, 'exceeds the participating-file budget')
  let previousPath = ''
  for (const item of participants) {
    const at = path + '.participatingFiles'
    const record = requireObj(item, at)
    const fields = ['path', 'contentSha256', 'sizeBytes']
    requireClosed(record, at, fields, fields)
    const relative = requireModifierPath(record.path, at + '.path')
    const hash = requireSha(record.contentSha256, at + '.contentSha256')
    const size = requireNonNegInt(record.sizeBytes, at + '.sizeBytes')
    const selectedFile = selected.get(relative)
    if (relative <= previousPath || size > AUDIT_CONTENT_MAX_BYTES ||
        relative === origin && (size !== file.sizeBytes || hash !== originHash) ||
        artifact && (!selectedFile || selectedFile.contentSha256 !== hash || selectedFile.sizeBytes !== size ||
          (relative !== origin || coverage !== 'unsupported') && !eligible(selectedFile) ||
          coverage === 'complete' && selectedFile.status !== 'parsed')) fail(at, 'has an unordered or unauthenticated file identity')
    participating.set(relative, { hash, size, lines: selectedFile?.lineCount ?? (relative === origin ? file.lineCount as number | null : null) })
    previousPath = relative
  }
  if (!participating.has(origin)) fail(path, 'requires an origin file record')

  const usedFiles = new Set([origin])
  function exactSpan(value: unknown, at: string, relative: string) {
    const witness = participating.get(relative)
    if (!witness) fail(at, 'requires a participating file')
    const span = requireExactModifierSpan(value, at, relative)
    if (span.endLine > (witness.lines ?? witness.size + 1) || span.startColumn > witness.size || span.endColumn > witness.size) {
      fail(at, 'is outside participating source bounds')
    }
    return span
  }

  function binding(value: unknown, at: string): TestModifierBindingIdentity {
    const record = requireObj(value, at)
    const fields = ['path', 'name', 'bindingKind', 'span']
    requireClosed(record, at, fields, fields)
    const relative = requireModifierPath(record.path, at + '.path')
    usedFiles.add(relative)
    return { path: relative, name: requireText(record.name, at + '.name'),
      bindingKind: requireOneOf(record.bindingKind, ['local', 'exported'], at + '.bindingKind'),
      span: exactSpan(record.span, at + '.span', relative) }
  }

  const factsByPath = new Map<string, Map<unknown, Obj | SourceAuditFact>>()
  function factRef(value: unknown, at: string, relative: string, kind: 'import' | 'export', span: ExactAuditSpan,
    specifier: unknown, name?: string, contained = false) {
    const id = requireText(value, at)
    const prefix = 'audit-fact:' + encodeURIComponent(relative) + '#' + kind + '#'
    if (!id.startsWith(prefix) || !/^\d+#\d+#\d+$/.test(id.slice(prefix.length))) fail(at, 'has an invalid fact identity')
    if (!factsByPath.has(relative)) {
      const facts = selected.get(relative)?.facts ?? (relative === origin ? pageFacts : [])
      factsByPath.set(relative, new Map(facts.map(fact => [fact.id, fact])))
    }
    const fact = factsByPath.get(relative)?.get(id)
    if (!fact) {
      if (artifact || relative === origin && page.totalItems === pageFacts.length) fail(at, 'has no authenticated fact')
      return
    }
    const spanFromFact = exactSpan(fact.span, at, relative)
    if (fact.kind !== kind || fact.extractionMethod !== 'typescript-ast' || fact.sourceSpecifier !== specifier ||
        !containsModifierSpan(spanFromFact, span) || !contained && !containsModifierSpan(span, spanFromFact) ||
        kind === 'import' && name !== undefined && !(fact.importedNames as string[] | undefined)?.includes(name) ||
        kind === 'export' && (fact.name !== name || fact.exported !== true ||
          fact.exportOrigin !== (specifier === undefined ? 'declared-export' : 're-export'))) fail(at, 'does not match the exact fact')
  }

  const bindingKey = (value: TestModifierBindingIdentity) => JSON.stringify([
    value.path, value.name, value.bindingKind, value.span.startLine, value.span.startColumn, value.span.endLine, value.span.endColumn,
  ])
  const endsBefore = (first: ExactAuditSpan, second: ExactAuditSpan) => first.endLine < second.startLine ||
    first.endLine === second.startLine && first.endColumn <= second.startColumn
  const sameStart = (a: ExactAuditSpan, b: ExactAuditSpan) => a.startLine === b.startLine && a.startColumn === b.startColumn
  const consumers = new Set<string>()
  const chains = requireArray(proof.chains, path + '.chains')
  if (chains.length > TEST_MODIFIER_PROOF_MAX_OBSERVATIONS || coverage === 'unsupported' && chains.length !== 0) {
    fail(path, 'has an invalid chain count')
  }
  for (const [index, item] of chains.entries()) {
    const at = path + '.chains[' + index + ']'
    const chain = requireObj(item, at)
    const fields = ['chainIndex', 'root', 'transitions', 'consumerBinding']
    requireClosed(chain, at, fields, fields)
    if (chain.chainIndex !== index) fail(at, 'has an invalid chain index')
    const root = requireObj(chain.root, at + '.root')
    const rootFields = ['binding', 'importFactId', 'sourceSpecifier', 'importedName']
    requireClosed(root, at + '.root', rootFields, rootFields)
    let current = binding(root.binding, at + '.root.binding')
    if (current.bindingKind !== 'local' || root.sourceSpecifier !== '@playwright/test' || root.importedName !== 'test') {
      fail(at, 'has an invalid Playwright root')
    }
    factRef(root.importFactId, at + '.root.importFactId', current.path, 'import', current.span, root.sourceSpecifier, 'test', true)
    const seen = new Set([bindingKey(current)])
    const transitions = requireArray(chain.transitions, at + '.transitions')
    if (transitions.length > TEST_MODIFIER_CHAIN_MAX_TRANSITIONS) fail(at, 'exceeds the transition budget')
    for (const [position, value] of transitions.entries()) {
      const step = at + '.transitions[' + position + ']'
      const transition = requireObj(value, step)
      const kind = requireOneOf(transition.kind, ['extend', 'local-export', 'import', 're-export'], step + '.kind')
      const fields = ['kind', 'fromBinding', 'toBinding', ...(kind === 'extend' ? ['initializerSpan', 'receiverSpan'] :
        kind === 'import' ? ['importSpan', 'importFactId', 'importTargetProof'] :
        kind === 're-export' ? ['exportSpan', 'exportFactId', 'importTargetProof'] : ['exportSpan', 'exportFactId'])]
      requireClosed(transition, step, fields, fields)
      const from = binding(transition.fromBinding, step + '.fromBinding')
      const to = binding(transition.toBinding, step + '.toBinding')
      const identity = bindingKey(to)
      if (bindingKey(from) !== bindingKey(current) || seen.has(identity)) fail(step, 'disconnects or cycles the chain')
      seen.add(identity)
      current = to
      if (kind === 'extend') {
        const initializer = exactSpan(transition.initializerSpan, step + '.initializerSpan', to.path)
        const receiver = exactSpan(transition.receiverSpan, step + '.receiverSpan', to.path)
        if (from.path !== to.path || from.bindingKind !== 'local' || to.bindingKind !== 'local' ||
            !containsModifierSpan(initializer, receiver) || !sameStart(initializer, receiver) ||
            !endsBefore(to.span, initializer) || !endsBefore(from.span, to.span)) fail(step, 'has inconsistent extension bindings or spans')
      } else if (kind === 'local-export') {
        const span = exactSpan(transition.exportSpan, step + '.exportSpan', to.path)
        if (from.path !== to.path || from.bindingKind !== 'local' || to.bindingKind !== 'exported' ||
            !containsModifierSpan(span, to.span)) fail(step, 'has inconsistent local export bindings')
        factRef(transition.exportFactId, step + '.exportFactId', to.path, 'export', span, undefined, to.name)
      } else {
        const importing = kind === 'import'
        const span = exactSpan(importing ? transition.importSpan : transition.exportSpan, step + '.referenceSpan', to.path)
        if (from.path === to.path || from.bindingKind !== 'exported' || to.bindingKind !== (importing ? 'local' : 'exported') ||
            !containsModifierSpan(span, to.span)) fail(step, 'has inconsistent cross-file bindings')
        const ordinary = validateModifierReference(transition.importTargetProof, step + '.importTargetProof', proof,
          to.path, participating.get(to.path)!.hash, from.path, participating.get(from.path)!.hash, true)
        const id = importing ? transition.importFactId : transition.exportFactId
        if (ordinary.importFactId !== id || ordinary.status === 'proven-missing' ||
            (ordinary.candidatePaths as string[]).some(candidate => candidate !== from.path)) fail(step, 'has an inconsistent reference witness')
        factRef(id, step + '.factId', to.path, importing ? 'import' : 'export', span, ordinary.sourceSpecifier,
          importing ? from.name : to.name)
      }
    }
    const consumer = binding(chain.consumerBinding, at + '.consumerBinding')
    const key = bindingKey(consumer)
    if (key !== bindingKey(current) || consumer.path !== origin || consumer.bindingKind !== 'local' ||
        consumers.has(key)) fail(at, 'has a mismatched or duplicate origin binding')
    consumers.add(key)
  }
  if (usedFiles.size !== participating.size) fail(path, 'includes unused participating files')

  const observations = requireArray(proof.observations, path + '.observations')
  if (observations.length > TEST_MODIFIER_PROOF_MAX_OBSERVATIONS) fail(path, 'exceeds the observation budget')
  const callsites = new Set<string>()
  const usedChains = new Set<number>()
  let previous: TestModifierObservation | undefined
  for (const [index, item] of observations.entries()) {
    const at = path + '.observations[' + index + ']'
    const observation = requireObj(item, at)
    const fields = ['modifier', 'calleeSpan', 'callSpan', 'chainIndex']
    requireClosed(observation, at, fields, fields)
    const modifier = requireOneOf(observation.modifier, ['skip', 'only'], at + '.modifier')
    const chainIndex = requireNonNegInt(observation.chainIndex, at + '.chainIndex')
    if (chainIndex >= chains.length || !usedChains.has(chainIndex) && chainIndex !== usedChains.size) {
      fail(at, 'must reference an existing chain in first-observation order')
    }
    usedChains.add(chainIndex)
    const calleeSpan = exactSpan(observation.calleeSpan, at + '.calleeSpan', origin)
    const callSpan = exactSpan(observation.callSpan, at + '.callSpan', origin)
    const callsite = callSpan.startLine + ':' + callSpan.startColumn
    const current = { modifier, calleeSpan, callSpan }
    if (!sameStart(callSpan, calleeSpan) || !containsModifierSpan(callSpan, calleeSpan) ||
        callSpan.endLine === calleeSpan.endLine && callSpan.endColumn === calleeSpan.endColumn ||
        callsites.has(callsite) || previous && compareTestModifierObservations(previous, current) >= 0) {
      fail(at, 'requires a distinct, ordered callsite containing its callee')
    }
    callsites.add(callsite)
    previous = current
  }
  if (usedChains.size !== chains.length) fail(path, 'includes an unobserved chain')
}

function validateModifierWrapper(value: unknown, proof: Obj, origin: string): string {
  const path = '$.testModifierProof.runnerBinding.wrapper'
  const wrapper = requireObj(value, path)
  const keys = ['path', 'contentSha256', 'exportBindingSpan', 'importTargetProof']
  requireClosed(wrapper, path, keys, keys)
  const source = requireModifierPath(wrapper.path, path + '.path')
  if (source === origin) fail(path + '.path', 'must identify a distinct selected file')
  const hash = requireSha(wrapper.contentSha256, path + '.contentSha256')
  requireExactModifierSpan(wrapper.exportBindingSpan, path + '.exportBindingSpan', source)
  validateModifierReference(wrapper.importTargetProof, path + '.importTargetProof', proof,
    origin, proof.originContentSha256, source, hash)
  return source
}

function validateModifierReference(value: unknown, ordinaryPath: string, proof: Obj, origin: string,
  originHash: unknown, source: string, hash: string, chain = false): Obj {
  // Check the positive JS/TS subset of the ordinary envelope embedded here.
  // Live candidate and premise qualification remains with the ordinary resolver.
  const referencePath = ordinaryPath + '.sourceReferenceProof'
  const ordinary = requireObj(value, ordinaryPath)
  const ordinaryKeys = ['schemaVersion', 'mode', 'snapshotId', 'importFactId', 'originFile', 'sourceSpecifier',
    'status', 'candidatePaths', 'selectionComplete', 'reasonCode', 'sourceReferenceProof']
  requireClosed(ordinary, ordinaryPath, ordinaryKeys, ordinaryKeys)
  const reference = requireObj(ordinary.sourceReferenceProof, referencePath)
  const referenceKeys = ['schemaVersion', 'profile', 'pathIdentityProfile', 'snapshotId', 'selectionFingerprint',
    'selectedDomainDigest', 'originFile', 'originContentSha256', 'importFactId', 'sourceSpecifier', 'resolutionPlatform',
    'candidateEnumerationComplete', 'candidateDomain', 'qualifiedReference', 'premiseRefs', 'reasonCode']
  requireClosed(reference, referencePath, referenceKeys, referenceKeys)
  const target = requireObj(reference.qualifiedReference, referencePath + '.qualifiedReference')
  const targetKeys = ['targetPath', 'targetContentSha256', 'referenceKind']
  requireClosed(target, referencePath + '.qualifiedReference', targetKeys, targetKeys)
  if (ordinary.schemaVersion !== '1.1.0' || ordinary.mode !== 'audit-import-target' ||
      ordinary.snapshotId !== proof.snapshotId || ordinary.originFile !== origin || ordinary.selectionComplete !== true ||
      reference.schemaVersion !== '1.0.0' || reference.profile !== 'js-ts-selected-source-reference-v1' ||
      reference.pathIdentityProfile !== 'selected-source-path-v1' || reference.snapshotId !== proof.snapshotId ||
      reference.selectionFingerprint !== proof.selectionFingerprint || reference.selectedDomainDigest !== proof.selectedDomainDigest ||
      reference.originFile !== origin || reference.originContentSha256 !== originHash ||
      reference.importFactId !== requireText(ordinary.importFactId, ordinaryPath + '.importFactId') ||
      reference.sourceSpecifier !== requireText(ordinary.sourceSpecifier, ordinaryPath + '.sourceSpecifier') ||
      reference.candidateEnumerationComplete !== true || reference.reasonCode !== null ||
      target.targetPath !== source || target.targetContentSha256 !== hash || target.referenceKind !== 'selected-source-reference') {
    fail(ordinaryPath, 'must qualify the exact wrapper and origin identities')
  }
  requireOneOf(ordinary.status, ['present', 'proven-missing', 'outside-selected-roots', 'indeterminate'], ordinaryPath + '.status')
  requireText(ordinary.reasonCode, ordinaryPath + '.reasonCode')
  for (const candidate of requireArray(ordinary.candidatePaths, ordinaryPath + '.candidatePaths')) {
    requireModifierPath(candidate, ordinaryPath + '.candidatePaths')
  }
  requireOneOf(reference.resolutionPlatform, ['win32', 'posix'], referencePath + '.resolutionPlatform')
  const domain = chain ? requireStringArray(reference.candidateDomain, referencePath + '.candidateDomain', true) :
    requireArray(reference.candidateDomain, referencePath + '.candidateDomain')
  for (const candidate of domain) requireModifierPath(candidate, referencePath + '.candidateDomain')
  if (!domain.includes(source)) fail(referencePath + '.candidateDomain', 'must contain the qualified wrapper')
  let hasWrapperPremise = false
  const pathStates = new Map<string, { state: string; digest: unknown; roles: Set<string> }>()
  for (const value of requireArray(reference.premiseRefs, referencePath + '.premiseRefs')) {
    const at = referencePath + '.premiseRefs'
    const premise = requireObj(value, at)
    const keys = ['role', 'path', 'state', 'contentSha256']
    requireClosed(premise, at, keys, keys)
    const role = requireOneOf(premise.role, ['config', 'package-metadata', 'candidate', 'path'], at + '.role')
    const premisePath = requireModifierPath(premise.path, at + '.path')
    const state = requireOneOf(premise.state, ['absent', 'file', 'directory'], at + '.state')
    if (state === 'file') requireSha(premise.contentSha256, at + '.contentSha256')
    else if (premise.contentSha256 !== null) fail(at + '.contentSha256', 'must be null for a non-file premise')
    if (chain) {
      const observed = pathStates.get(premisePath) ?? { state, digest: premise.contentSha256, roles: new Set<string>() }
      if (observed.state !== state || observed.digest !== premise.contentSha256 || observed.roles.has(role) ||
          role === 'candidate' && state === 'file' && premisePath !== source) fail(at, 'has conflicting candidate premises')
      observed.roles.add(role)
      pathStates.set(premisePath, observed)
    }
    if (role === 'candidate' && premisePath === source && state === 'file' && premise.contentSha256 === hash) hasWrapperPremise = true
  }
  if (!hasWrapperPremise) fail(referencePath + '.premiseRefs', 'must include the exact selected wrapper bytes')
  return ordinary
}
