import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import * as path from 'node:path'
import type { SourceAuditEvidenceArtifact } from '../symbol-index/auditEvidenceTypes.js'
import { readSourceBytes, UnsafeSourceError } from './getSourceSlice.js'
import { readSourceAuditEvidence } from './readSourceAuditEvidence.js'

export type AuditBatchFamily = 'lookup' | 'source'

interface AuditBatchItem {
  id: string
}

export type LookupBatchItem = AuditBatchItem & (
  | { selector: 'audit-files'; page?: number }
  | { selector: 'audit-file'; path: string; page?: number; testModifierProof?: true; declarationCompletenessProof?: true; testModifierChainProof?: true; powerShellReferenceOriginProof?: true }
  | { selector: 'audit-import-target'; factId: string; directExternalReferenceProof?: true; packageReferenceProof?: true; resourceReferenceProof?: true }
  | { selector: 'audit-import-domain'; factId: string; destinationDomainProof?: true }
)

export type SourceBatchItem = AuditBatchItem & (
  | { selector: 'exact-file-occurrence'; path: string; literal: string; context?: number }
  | { selector: 'exact-file-byte-occurrence'; path: string; needleHex: string }
  | { selector: 'line-range'; path: string; start: number; end: number; maxLines?: number }
)

export type AuditBatchItemByFamily = { lookup: LookupBatchItem; source: SourceBatchItem }
type BatchItem = AuditBatchItemByFamily[AuditBatchFamily]
export const AUDIT_BATCH_MAX_INPUT = 64 * 1024
export const AUDIT_BATCH_MAX_OUTPUT = 8 * 1024 * 1024
const MAX_REQUESTS = 32
const sha256 = /^[a-f0-9]{64}$/

function invalid(message: string): never {
  throw new Error('INVALID_AUDIT_BATCH: ' + message)
}

function readInput(file: string): Buffer {
  const normalized = process.platform === 'win32' ? file.replaceAll('/', '\\') : file
  const windowsPath = /^[a-z]:\\[^:]+$/i.test(normalized) &&
    !normalized.slice(3).split('\\').some(part => /[ .]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
  if (!path.isAbsolute(normalized) || normalized !== path.resolve(normalized) || normalized.includes('\0') ||
      (process.platform === 'win32' && !windowsPath)) invalid('Expected a canonical absolute input file path.')
  const canonical = () => path.relative(normalized, realpathSync.native(normalized)) === ''
  try {
    if (canonical()) {
      const bytes = readSourceBytes(path.dirname(normalized), path.basename(normalized), AUDIT_BATCH_MAX_INPUT)
      if (canonical()) return bytes
    }
  } catch {
    // The request path and its contents are caller data. Keep global errors bounded.
  }
  return invalid('Expected a regular, nonsymlink input file of at most 64 KiB in its real parent directory.')
}

function auditRequestRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a JSON object.')
  return value as Record<string, unknown>
}

function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid('Unexpected field.')
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0')
}

function validateItem(raw: unknown, family: AuditBatchFamily): BatchItem {
  const item = auditRequestRecord(raw)
  if (typeof item.id !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(item.id)) invalid('Expected a printable ASCII request ID of 1–64 characters.')
  const fields = (requiredStrings: string[], requiredNumbers: string[], optionalNumbers: string[], extraKeys: string[] = []) => {
    keys(item, ['id', 'selector', ...requiredStrings, ...requiredNumbers, ...optionalNumbers, ...extraKeys])
    if (!requiredStrings.every(key => string(item[key])) ||
        !requiredNumbers.every(key => Number.isSafeInteger(item[key])) ||
        !optionalNumbers.every(key => item[key] === undefined || Number.isSafeInteger(item[key]))) {
      invalid('Invalid selector parameters.')
    }
  }
  if (family === 'lookup') {
    switch (item.selector) {
      case 'audit-files': fields([], [], ['page']); break
      case 'audit-file':
        fields(['path'], [], ['page'], ['testModifierProof', 'declarationCompletenessProof', 'testModifierChainProof', 'powerShellReferenceOriginProof'])
        if (Object.hasOwn(item, 'powerShellReferenceOriginProof') && (item.powerShellReferenceOriginProof !== true ||
            (item.page ?? 0) !== 0 || Object.hasOwn(item, 'testModifierProof') ||
            Object.hasOwn(item, 'declarationCompletenessProof') || Object.hasOwn(item, 'testModifierChainProof'))) {
          invalid('powerShellReferenceOriginProof must be true and requires a separate page-zero request.')
        }
        if (Object.hasOwn(item, 'testModifierChainProof') && (item.testModifierChainProof !== true ||
            (item.page ?? 0) !== 0 || Object.hasOwn(item, 'testModifierProof') || Object.hasOwn(item, 'declarationCompletenessProof'))) {
          invalid('testModifierChainProof must be true and requires a separate page-zero request.')
        }
        if (Object.hasOwn(item, 'declarationCompletenessProof') &&
            (item.declarationCompletenessProof !== true || (item.page ?? 0) !== 0 || Object.hasOwn(item, 'testModifierProof'))) {
          invalid('declarationCompletenessProof must be true and requires page zero without a modifier proof.')
        }
        if (Object.hasOwn(item, 'testModifierProof') &&
            (item.testModifierProof !== true || (item.page ?? 0) !== 0)) {
          invalid('testModifierProof must be true and requires page zero.')
        }
        break
      case 'audit-import-target':
        fields(['factId'], [], [], ['directExternalReferenceProof', 'packageReferenceProof', 'resourceReferenceProof'])
        if (Object.hasOwn(item, 'directExternalReferenceProof') && item.directExternalReferenceProof !== true) {
          invalid('directExternalReferenceProof must be true.')
        }
        if (Object.hasOwn(item, 'packageReferenceProof') && item.packageReferenceProof !== true) {
          invalid('packageReferenceProof must be true.')
        }
        if (Object.hasOwn(item, 'resourceReferenceProof') && item.resourceReferenceProof !== true) {
          invalid('resourceReferenceProof must be true.')
        }
        if (item.resourceReferenceProof === true && (item.directExternalReferenceProof === true || item.packageReferenceProof === true)) {
          invalid('Resource-reference proof requires a separate request.')
        }
        if (item.packageReferenceProof === true && item.directExternalReferenceProof === true) {
          invalid('Package-reference and direct external proofs require separate requests.')
        }
        break
      case 'audit-import-domain':
        fields(['factId'], [], [], ['destinationDomainProof'])
        if (Object.hasOwn(item, 'destinationDomainProof') && item.destinationDomainProof !== true) {
          invalid('destinationDomainProof must be true.')
        }
        break
      default: invalid('Unsupported lookup selector.')
    }
  } else {
    switch (item.selector) {
      case 'exact-file-occurrence': fields(['path', 'literal'], [], ['context']); break
      case 'exact-file-byte-occurrence': fields(['path', 'needleHex'], [], []); break
      case 'line-range': fields(['path'], ['start', 'end'], ['maxLines']); break
      default: invalid('Unsupported source selector.')
    }
  }
  return item as unknown as BatchItem
}

export function auditErrorCode(error: unknown): string {
  if (error instanceof UnsafeSourceError) return 'UNSAFE_SOURCE'
  if (error instanceof Error) {
    return /^([A-Z][A-Z0-9_]{1,63}):/.exec(error.message)?.[1] ?? 'COMMAND_ERROR'
  }
  return 'COMMAND_ERROR'
}

/** An invocation shares only persisted evidence. The item reader retains all live checks. */
export function readAuditBatch<F extends AuditBatchFamily>(
  indexDir: string, file: string, family: F,
  readItem: (artifact: SourceAuditEvidenceArtifact, item: AuditBatchItemByFamily[F]) => unknown,
): { json: string; complete: boolean } {
  const bytes = readInput(file)
  const input = auditRequestRecord(decodeAuditRequest(bytes))
  keys(input, ['schemaVersion', 'mode', 'family', 'expectedSnapshotId', 'selectionFingerprint', 'requests'])
  if (input.schemaVersion !== '1.0.0' || input.mode !== 'audit-batch-request' || input.family !== family ||
      typeof input.expectedSnapshotId !== 'string' || !sha256.test(input.expectedSnapshotId) ||
      typeof input.selectionFingerprint !== 'string' || !sha256.test(input.selectionFingerprint)) {
    invalid('Invalid schema, mode, family or snapshot/selection identity.')
  }
  const items = validateAuditRequests(input.requests, family)
  const artifact = readSourceAuditEvidence(indexDir)
  if (artifact.source.snapshotId !== input.expectedSnapshotId || artifact.source.selectionFingerprint !== input.selectionFingerprint) {
    throw new Error('AUDIT_BATCH_IDENTITY_MISMATCH: Expected snapshot or selection does not match the authenticated artifact.')
  }
  return executeAuditBatch(artifact, bytes, family, items, readItem)
}

export function decodeAuditRequest(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    return invalid('Expected a valid UTF-8 JSON input file.')
  }
}

export function validateAuditRequests<F extends AuditBatchFamily>(raw: unknown, family: F): AuditBatchItemByFamily[F][] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_REQUESTS) {
    invalid('Expected 1–32 requests.')
  }
  const items = raw.map(item => validateItem(item, family))
  if (new Set(items.map(item => item.id)).size !== items.length) invalid('Duplicate request ID.')
  return items as AuditBatchItemByFamily[F][]
}

function negotiatedSupplement(item: BatchItem): string | undefined {
  switch (item.selector) {
    case 'audit-file':
      return (['testModifierProof', 'declarationCompletenessProof', 'testModifierChainProof', 'powerShellReferenceOriginProof'] as const)
        .find(key => item[key] === true)
    case 'audit-import-target':
      return (['packageReferenceProof', 'resourceReferenceProof'] as const).find(key => item[key] === true)
    case 'audit-import-domain':
      return item.destinationDomainProof === true ? 'destinationDomainProof' : undefined
    default:
      return undefined
  }
}

export function executeAuditBatch<F extends AuditBatchFamily>(
  artifact: SourceAuditEvidenceArtifact, bytes: Uint8Array, family: F, items: readonly AuditBatchItemByFamily[F][],
  readItem: (artifact: SourceAuditEvidenceArtifact, item: AuditBatchItemByFamily[F]) => unknown,
  reservedOutputBytes = 0,
): { json: string; complete: boolean } {
  const { snapshotId, selectionFingerprint } = artifact.source
  const inputSha256 = createHash('sha256').update(bytes).digest('hex')

  const header = {
    schemaVersion: '1.0.0', mode: 'audit-batch', family, snapshotId, selectionFingerprint, inputSha256,
    requestedCount: items.length, returnedCount: items.length,
  }
  const envelope = (complete: boolean, results: string[]) =>
    JSON.stringify({ ...header, complete }).slice(0, -1) + ',"results":[' + results.join(',') + ']}\n'
  const completeEnvelopeBytes = Buffer.byteLength(envelope(true, []))
  const incompleteEnvelopeBytes = Buffer.byteLength(envelope(false, []))
  let ordinaryItemBytes = 0
  let supplementalSize = 0
  let complete = true
  const ordinaryResults: string[] = []
  const supplementalResults = new Map<number, string>()
  for (const item of items) {
    const identity = { id: item.id, selector: item.selector }
    let result: unknown
    let expanded: string | undefined
    try {
      const response = readItem(artifact, item)
      if (response === undefined) throw new Error('AUDIT_BATCH_MISSING_RESULT: Selector returned no evidence.')
      result = { ...identity, status: 'ok', response }
      const supplement = negotiatedSupplement(item)
      if (supplement && response && typeof response === 'object' && Object.hasOwn(response, supplement)) {
        const { [supplement]: _supplement, ...ordinary } = response as Record<string, unknown>
        if (supplementalSize !== Infinity) expanded = JSON.stringify(result)
        result = { ...identity, status: 'ok', response: ordinary }
      }
    } catch (error) {
      complete = false
      result = { ...identity, status: 'error', error: { code: auditErrorCode(error), exitCode: 2 } }
    }
    const serialized = JSON.stringify(result)
    const itemBytes = Buffer.byteLength(serialized)
    ordinaryItemBytes += itemBytes + (ordinaryResults.length === 0 ? 0 : 1)
    const ordinarySize = ordinaryItemBytes + (complete ? completeEnvelopeBytes : incompleteEnvelopeBytes)
    if (expanded !== undefined) supplementalSize += Buffer.byteLength(expanded) - itemBytes
    if (ordinarySize > AUDIT_BATCH_MAX_OUTPUT) {
      throw new Error('AUDIT_BATCH_OUTPUT_LIMIT: Serialized responses exceed 8 MiB.')
    }
    if (ordinarySize + supplementalSize + reservedOutputBytes > AUDIT_BATCH_MAX_OUTPUT) {
      // Supplemental evidence must not turn a fitting fact response into an overflow.
      supplementalResults.clear()
      supplementalSize = Infinity
    } else if (expanded !== undefined) {
      supplementalResults.set(ordinaryResults.length, expanded)
    }
    ordinaryResults.push(serialized)
  }
  return { json: envelope(complete, ordinaryResults.map((result, index) => supplementalResults.get(index) ?? result)), complete }
}
