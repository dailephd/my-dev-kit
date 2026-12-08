import * as fs from 'node:fs'
import * as path from 'node:path'
import { toForwardSlash } from '../io/pathUtils.js'
import {
  CONTEXT_CAPSULE_MODES,
  CONTEXT_REQUEST_SCHEMA_SUPPORTED_MAJOR,
  CONTEXT_ROLES,
  REQUESTED_EVIDENCE_KINDS,
  type ContextCapsuleLimits,
  type ContextCapsuleMode,
  type ContextRequest,
  type ResponsibilityGrounding,
  type ContextRequestLimits,
  type ContextRole,
  type RequestedEvidenceKind,
} from './types.js'

/**
 * All deferred (not-yet-operational) ContextRequest field names, sorted.
 * A field is deferred if it was supplied and validated but is not consumed by
 * retrieval yet.
 *
 * v1.10.1 Batch 2 operationalizes focusFiles, focusSymbols, changedFiles,
 * changedSymbols, beforeIndex, afterIndex, and requestedEvidenceKinds (see
 * roleCandidates.ts/focusResolution.ts/changedSurface.ts) — they are removed
 * from this list. v1.10.1 Batch 4 operationalizes `limits` (budget/truncation
 * reporting, `contextBudget.ts`) and `testResponsibilityRefs` (responsibility
 * mapping, `responsibilityMapping.ts`) — they are removed too. Only
 * `upstreamArtifactRefs` remains deferred (grounded structured resolution of
 * upstream artifact references is out of Batch 4 scope).
 */
const DEFERRED_FIELD_NAMES = ['upstreamArtifactRefs'] as const

export interface LoadedContextRequest {
  request: ContextRequest
  sourcePath: string
}

/** Reads, parses, and structurally validates a `--request <path>` JSON file. */
export function loadContextRequestFile(requestPathInput: string): LoadedContextRequest {
  const resolvedPath = path.resolve(requestPathInput)
  const displayPath = toForwardSlash(resolvedPath)

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Missing context request file: ${displayPath}`)
  }

  let raw: string
  try {
    raw = fs.readFileSync(resolvedPath, 'utf8')
  } catch (error) {
    throw new Error(`Failed to read context request file ${displayPath}: ${(error as Error).message}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Invalid JSON in context request file ${displayPath}: ${(error as Error).message}`)
  }

  const request = validateContextRequestShape(parsed, displayPath)
  return { request, sourcePath: displayPath }
}

function validateContextRequestShape(value: unknown, displayPath: string): ContextRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid context request shape in ${displayPath}: expected a JSON object.`)
  }
  const obj = value as Record<string, unknown>

  const schemaVersion = obj.schemaVersion
  if (typeof schemaVersion !== 'string' || schemaVersion.trim() === '') {
    throw new Error(`Missing required field "schemaVersion" in context request file ${displayPath}.`)
  }
  const major = Number.parseInt(schemaVersion.split('.')[0] ?? '', 10)
  if (!Number.isInteger(major) || major !== CONTEXT_REQUEST_SCHEMA_SUPPORTED_MAJOR) {
    throw new Error(
      `Unsupported context request schema version "${schemaVersion}" in ${displayPath}: supplied major ${schemaVersion.split('.')[0] ?? schemaVersion}, supported major ${CONTEXT_REQUEST_SCHEMA_SUPPORTED_MAJOR}.`
    )
  }

  const query = obj.query
  if (typeof query !== 'string' || query.trim() === '') {
    throw new Error(`Missing required field "query" in context request file ${displayPath}.`)
  }

  const result: ContextRequest = { schemaVersion, query }

  if (obj.role !== undefined) {
    if (typeof obj.role !== 'string' || !CONTEXT_ROLES.includes(obj.role as ContextRole)) {
      throw new Error(
        `Unknown role "${String(obj.role)}" in context request file ${displayPath}. Expected one of: ${CONTEXT_ROLES.join(', ')}.`
      )
    }
    result.role = obj.role as ContextRole
  }

  if (obj.mode !== undefined) {
    if (typeof obj.mode !== 'string' || !CONTEXT_CAPSULE_MODES.includes(obj.mode as ContextCapsuleMode)) {
      throw new Error(
        `Invalid "mode" in context request file ${displayPath}: "${String(obj.mode)}". Expected one of: ${CONTEXT_CAPSULE_MODES.join(', ')}.`
      )
    }
    result.mode = obj.mode as ContextCapsuleMode
  }

  for (const field of ['index', 'root', 'beforeIndex', 'afterIndex', 'output', 'auditOutput'] as const) {
    const fieldValue = obj[field]
    if (fieldValue === undefined) continue
    if (typeof fieldValue !== 'string' || fieldValue.trim() === '') {
      throw new Error(`Invalid "${field}" in context request file ${displayPath}: expected a non-empty string.`)
    }
    result[field] = fieldValue
  }

  for (const field of [
    'focusFiles',
    'focusSymbols',
    'changedFiles',
    'changedSymbols',
    'upstreamArtifactRefs',
    'testResponsibilityRefs',
  ] as const) {
    const fieldValue = obj[field]
    if (fieldValue === undefined) continue
    result[field] = validateStringArray(fieldValue, field, displayPath)
  }

  if (obj.responsibilityGrounding !== undefined) {
    result.responsibilityGrounding = validateResponsibilityGrounding(obj.responsibilityGrounding, result.testResponsibilityRefs ?? [], displayPath)
  }

  if (obj.requestedEvidenceKinds !== undefined) {
    const kinds = validateStringArray(obj.requestedEvidenceKinds, 'requestedEvidenceKinds', displayPath)
    for (const kind of kinds) {
      if (!REQUESTED_EVIDENCE_KINDS.includes(kind as RequestedEvidenceKind)) {
        throw new Error(
          `Unknown requestedEvidenceKinds entry "${kind}" in context request file ${displayPath}. Expected one of: ${REQUESTED_EVIDENCE_KINDS.join(', ')}.`
        )
      }
    }
    result.requestedEvidenceKinds = dedupeSorted(kinds) as RequestedEvidenceKind[]
  }

  if (obj.limits !== undefined) {
    result.limits = validateLimits(obj.limits, displayPath)
  }

  if (obj.index !== undefined && obj.root !== undefined) {
    const rootImpliedIndex = path.resolve(String(obj.root), '.my-dev-kit')
    if (path.resolve(String(obj.index)) !== rootImpliedIndex) {
      throw new Error(
        `Conflicting "index" and "root" in context request file ${displayPath}: root implies index "${toForwardSlash(rootImpliedIndex)}" but index is "${toForwardSlash(path.resolve(String(obj.index)))}".`
      )
    }
  }

  // dedupe+sort collection fields for deterministic normalization. `testResponsibilityRefs`
  // is deliberately excluded (v1.10.3 Batch 3, F-004): sorting+deduping it here would
  // discard duplicate-ID and first-occurrence-order information before it ever reaches
  // `responsibilityMapping.ts`, which already has its own first-occurrence-preserving
  // dedup + duplicate-ID diagnostic (`dedupeResponsibilityInputs`) that depends on
  // seeing the caller's original sequence, duplicates included.
  for (const field of ['focusFiles', 'focusSymbols', 'changedFiles', 'changedSymbols', 'upstreamArtifactRefs'] as const) {
    const fieldValue = result[field]
    if (fieldValue) result[field] = dedupeSorted(fieldValue)
  }

  return result
}

function validateStringArray(value: unknown, field: string, displayPath: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    throw new Error(`Invalid "${field}" in context request file ${displayPath}: expected an array of non-empty strings.`)
  }
  return value as string[]
}

const groundingFields = ['focusFiles', 'focusSymbols', 'changedFiles', 'changedSymbols', 'contractSymbols', 'testFiles'] as const
const responsibilityIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/
const groundingEntryLimit = 25
const selectorLimit = 12

function canonicalGroundingPath(value: string): boolean {
  return value.length <= 512 && value.split('/').every(segment =>
    segment.length > 0 && segment !== '.' && segment !== '..' &&
    !/[\\:\x00-\x1f*?"<>|]/.test(segment) && !/[. ]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)
  )
}

function validateResponsibilityGrounding(value: unknown, refs: string[], displayPath: string): ResponsibilityGrounding[] {
  const invalid = (reason: string): never => { throw new Error(`Invalid responsibilityGrounding in ${displayPath}: ${reason}.`) }
  if (!Array.isArray(value) || value.length === 0 || value.length > groundingEntryLimit) {
    return invalid(`expected 1 to ${groundingEntryLimit} declarations`)
  }
  if (refs.length > groundingEntryLimit || refs.some(id => !responsibilityIdPattern.test(id)) || new Set(refs).size !== refs.length) {
    return invalid('structured requests require bounded, unique, well-formed testResponsibilityRefs')
  }
  const seen = new Set<string>()
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid('expected an object declaration')
    const item = entry as Record<string, unknown>
    const id = item.responsibilityId
    if (typeof id !== 'string' || !refs.includes(id)) return invalid('unknown or malformed responsibilityId')
    if (seen.has(id)) return invalid(`duplicate declaration for "${id}"`)
    seen.add(id)
    if (Object.keys(item).some(key => !['responsibilityId', 'configurationRules', 'testScripts', 'testCases', ...groundingFields].includes(key))) {
      return invalid(`unsupported field for "${id}"`)
    }
    const grounding: ResponsibilityGrounding = { responsibilityId: id }
    for (const key of groundingFields) {
      if (item[key] === undefined) continue
      const selectors = validateStringArray(item[key], key, displayPath)
      const valid = key.endsWith('Files') ? canonicalGroundingPath
        : (s: string) => s.length <= 768 && s.startsWith('symbol:')
      if (selectors.length > selectorLimit || selectors.some(s => !valid(s))) return invalid(`invalid ${key} for "${id}"`)
      grounding[key] = dedupeSorted(selectors)
    }
    if (item.testCases !== undefined) {
      if (!Array.isArray(item.testCases) || item.testCases.length > selectorLimit) return invalid('invalid testCases')
      const files = new Set<string>()
      grounding.testCases = item.testCases.map((entry: unknown) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid('invalid test case selector')
        const { file, title, assertionLine } = entry as Record<string, unknown>
        if (Object.keys(entry).some(key => !['file', 'title', 'assertionLine'].includes(key)) ||
            typeof file !== 'string' || !canonicalGroundingPath(file) || files.has(file) ||
            typeof title !== 'string' || !title.length || title.length > 240 || /[\x00-\x1f]/.test(title) ||
            (assertionLine !== undefined && (typeof assertionLine !== 'number' ||
              !Number.isSafeInteger(assertionLine) || assertionLine < 1))) return invalid('invalid or duplicate test case selector')
        files.add(file)
        return { file, title, ...(assertionLine !== undefined ? { assertionLine } : {}) }
      }).sort((a, b) => a.file.localeCompare(b.file))
    }
    if (item.testScripts !== undefined) {
      if (!Array.isArray(item.testScripts) || item.testScripts.length > selectorLimit) return invalid('invalid testScripts')
      const scriptName = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/
      const selectors = item.testScripts.map((entry: unknown) => {
        if (typeof entry === 'string' && !/[\r\n]/.test(entry) && scriptName.test(entry)) return entry
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid('invalid test script selector')
        const { manifest, script, args } = entry as Record<string, unknown>
        if (Object.keys(entry).some(key => !['manifest', 'script', 'args'].includes(key)) ||
            typeof manifest !== 'string' || !canonicalGroundingPath(manifest) || !/(^|\/)package\.json$/.test(manifest) ||
            typeof script !== 'string' || /[\r\n]/.test(script) || !scriptName.test(script)) return invalid('invalid package manifest or script selector')
        if (args === undefined) return { manifest, script }
        const values = validateStringArray(args, 'testScripts.args', displayPath)
        if (values.length > 8 || values.some(arg => /[\r\n]/.test(arg) || !/^[A-Za-z0-9][\w.-]{0,79}$/.test(arg))) return invalid('invalid test script arguments')
        return { manifest, script, args: values }
      })
      grounding.testScripts = [...new Map(selectors.map(value => [JSON.stringify(value), value])).entries()]
        .sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)
    }
    if (item.configurationRules !== undefined) {
      if (!Array.isArray(item.configurationRules) || item.configurationRules.length > selectorLimit) return invalid('invalid configurationRules')
      grounding.configurationRules = item.configurationRules.map((rule: unknown) => {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return invalid('expected configuration rule object')
        const { file, line, key, sha256 } = rule as Record<string, unknown>
        if (Object.keys(rule).length !== 4 || typeof file !== 'string' || !canonicalGroundingPath(file) ||
            typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 ||
            typeof key !== 'string' || !/^[A-Za-z_][\w-]{0,79}$/.test(key) ||
            typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return invalid('invalid configuration rule selector')
        return { file, line, key, sha256 }
      })
    }
    return grounding
  })
}

function validateLimits(value: unknown, displayPath: string): ContextRequestLimits {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid "limits" in context request file ${displayPath}: expected an object.`)
  }
  const obj = value as Record<string, unknown>
  const allowedKeys = [
    'candidates',
    'graphDepth',
    'files',
    'symbols',
    'sourceRanges',
    'sourceLinesPerRange',
    'characters',
    'evidenceGroupEntries',
    'fullFileFallbacks',
    'responsibilityMappings',
  ] as const
  const result: ContextRequestLimits = {}
  for (const key of allowedKeys) {
    const fieldValue = obj[key]
    if (fieldValue === undefined) continue
    const minimum = key === 'evidenceGroupEntries' ? 1 : 0
    if (typeof fieldValue !== 'number' || !Number.isInteger(fieldValue) || fieldValue < minimum) {
      throw new Error(
        `Invalid limits.${key} in context request file ${displayPath}: expected a ${minimum === 1 ? 'positive' : 'non-negative'} integer, got ${JSON.stringify(fieldValue)}.`
      )
    }
    result[key] = fieldValue
  }
  const unknownKeys = Object.keys(obj).filter((key) => !(allowedKeys as readonly string[]).includes(key))
  if (unknownKeys.length > 0) {
    throw new Error(`Unknown limits field(s) in context request file ${displayPath}: ${unknownKeys.sort().join(', ')}.`)
  }
  return result
}

function dedupeSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b))
}

export function normalizeQueryForComparison(query: string): string {
  return query.trim().replace(/\s+/g, ' ')
}

function normalizePathForComparison(value: string): string {
  return toForwardSlash(path.resolve(value))
}

/** A resolved scalar value plus how it was determined, for deterministic diagnostics. */
interface ResolvedScalar<T> {
  value: T | undefined
  source: 'cli' | 'request-file' | 'equivalent-duplicate' | 'default' | 'none'
}

function resolveScalar<T>(options: {
  field: string
  cliValue: T | undefined
  cliExplicit: boolean
  fileValue: T | undefined
  requestFilePath: string
  equivalent: (a: T, b: T) => boolean
  describe: (value: T) => string
}): ResolvedScalar<T> {
  const { field, cliValue, cliExplicit, fileValue, requestFilePath, equivalent, describe } = options

  if (fileValue === undefined) {
    return { value: cliValue, source: cliExplicit ? 'cli' : 'default' }
  }
  if (!cliExplicit) {
    return { value: fileValue, source: 'request-file' }
  }
  if (cliValue === undefined) {
    return { value: fileValue, source: 'request-file' }
  }
  if (equivalent(cliValue, fileValue)) {
    return { value: cliValue, source: 'equivalent-duplicate' }
  }
  throw new Error(
    `Conflicting ${field}: --${field} provided "${describe(cliValue)}" but the request file ${requestFilePath} provided "${describe(fileValue)}". Provide only one, or make the values equivalent.`
  )
}

export interface ContextCommandCliInput {
  query?: string
  queryExplicit: boolean
  index: string
  indexExplicit: boolean
  mode: string
  modeExplicit: boolean
  role?: string
  roleExplicit: boolean
  out?: string
  outExplicit: boolean
  auditOut?: string
  auditOutExplicit: boolean
}

export interface NormalizedContextRequest {
  query: string
  index: string
  mode: ContextCapsuleMode
  role: ContextRole | null
  out: string
  auditOut?: string
  limits: ContextCapsuleLimits
  requestFilePath: string | null
  focusFiles: string[]
  focusSymbols: string[]
  changedFiles: string[]
  changedSymbols: string[]
  upstreamArtifactRefs: string[]
  testResponsibilityRefs: string[]
  responsibilityGrounding?: ResponsibilityGrounding[]
  requestedEvidenceKinds: RequestedEvidenceKind[]
  requestLimits: ContextRequestLimits | null
  beforeIndex: string | null
  afterIndex: string | null
  deferredFields: string[]
  warnings: string[]
}

export function normalizeContextRequest(options: {
  cli: ContextCommandCliInput
  limits: ContextCapsuleLimits
  loaded: LoadedContextRequest | null
}): NormalizedContextRequest {
  const { cli, limits, loaded } = options
  const file = loaded?.request ?? null
  const requestFilePath = loaded?.sourcePath ?? null

  const fileIndex = file ? (file.index ?? (file.root ? path.resolve(file.root, '.my-dev-kit') : undefined)) : undefined

  const query = resolveScalar<string>({
    field: 'query',
    cliValue: cli.query,
    cliExplicit: cli.queryExplicit,
    fileValue: file?.query,
    requestFilePath: requestFilePath ?? '',
    equivalent: (a, b) => normalizeQueryForComparison(a) === normalizeQueryForComparison(b),
    describe: (v) => v,
  })

  const index = resolveScalar<string>({
    field: 'index',
    cliValue: cli.index,
    cliExplicit: cli.indexExplicit,
    fileValue: fileIndex,
    requestFilePath: requestFilePath ?? '',
    equivalent: (a, b) => normalizePathForComparison(a) === normalizePathForComparison(b),
    describe: (v) => v,
  })

  const mode = resolveScalar<string>({
    field: 'mode',
    cliValue: cli.mode,
    cliExplicit: cli.modeExplicit,
    fileValue: file?.mode,
    requestFilePath: requestFilePath ?? '',
    equivalent: (a, b) => a === b,
    describe: (v) => v,
  })

  const role = resolveScalar<string>({
    field: 'role',
    cliValue: cli.role,
    cliExplicit: cli.roleExplicit,
    fileValue: file?.role,
    requestFilePath: requestFilePath ?? '',
    equivalent: (a, b) => a === b,
    describe: (v) => v,
  })

  const out = resolveScalar<string>({
    field: 'out',
    cliValue: cli.out,
    cliExplicit: cli.outExplicit,
    fileValue: file?.output,
    requestFilePath: requestFilePath ?? '',
    equivalent: (a, b) => normalizePathForComparison(a) === normalizePathForComparison(b),
    describe: (v) => v,
  })

  const auditOut = resolveScalar<string>({
    field: 'audit-out',
    cliValue: cli.auditOut,
    cliExplicit: cli.auditOutExplicit,
    fileValue: file?.auditOutput,
    requestFilePath: requestFilePath ?? '',
    equivalent: (a, b) => normalizePathForComparison(a) === normalizePathForComparison(b),
    describe: (v) => v,
  })

  if (!query.value || query.value.trim() === '') {
    throw new Error('The context command requires --query <text> (or a "query" field in --request).')
  }
  if (!out.value) {
    throw new Error('The context command requires --out <path> (or an "output" field in --request).')
  }
  if (!CONTEXT_CAPSULE_MODES.includes(mode.value as ContextCapsuleMode)) {
    throw new Error(`Invalid --mode "${mode.value}". Expected one of: ${CONTEXT_CAPSULE_MODES.join(', ')}.`)
  }
  if (role.value !== undefined && !CONTEXT_ROLES.includes(role.value as ContextRole)) {
    throw new Error(`Invalid --role "${role.value}". Expected one of: ${CONTEXT_ROLES.join(', ')}.`)
  }

  if (file?.responsibilityGrounding) {
    if (role.value !== 'test-implementation') throw new Error('responsibilityGrounding requires the test-implementation context role.')
    if (file.afterIndex && normalizePathForComparison(file.afterIndex) !== normalizePathForComparison(index.value ?? cli.index)) {
      throw new Error('responsibilityGrounding requires the active index to match afterIndex.')
    }
  }

  const deferredFields: string[] = []
  const warnings: string[] = []
  if (file) {
    for (const field of DEFERRED_FIELD_NAMES) {
      if (file[field] !== undefined) {
        deferredFields.push(field)
        warnings.push(
          `Deferred field "${field}" from ${requestFilePath} was accepted and structurally validated but is not yet operational in v1.10.1 Batch 1; it does not affect retrieval.`
        )
      }
    }
  }
  deferredFields.sort((a, b) => a.localeCompare(b))

  return {
    query: query.value,
    index: index.value ?? cli.index,
    mode: mode.value as ContextCapsuleMode,
    role: (role.value as ContextRole | undefined) ?? null,
    out: out.value,
    auditOut: auditOut.value,
    limits,
    requestFilePath,
    focusFiles: file?.focusFiles ?? [],
    focusSymbols: file?.focusSymbols ?? [],
    changedFiles: file?.changedFiles ?? [],
    changedSymbols: file?.changedSymbols ?? [],
    upstreamArtifactRefs: file?.upstreamArtifactRefs ?? [],
    testResponsibilityRefs: file?.testResponsibilityRefs ?? [],
    responsibilityGrounding: file?.responsibilityGrounding,
    requestedEvidenceKinds: file?.requestedEvidenceKinds ?? [],
    requestLimits: file?.limits ?? null,
    beforeIndex: file?.beforeIndex ?? null,
    afterIndex: file?.afterIndex ?? null,
    deferredFields,
    warnings,
  }
}
