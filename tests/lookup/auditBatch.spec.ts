import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { AUDIT_BATCH_MAX_OUTPUT, executeAuditBatch, readAuditBatch, validateAuditRequests } from '../../src/lookup/readAuditBatch.js'
import {
  readFreshSourceAuditFilePage, readSourceAuditEvidence,
} from '../../src/lookup/readSourceAuditEvidence.js'
import { resolveAuditImportTargetFromArtifact } from '../../src/lookup/resolveAuditImportTarget.js'
import { runCli } from './testCli.js'

const roots: string[] = []
const sourcePath = 'src/marker.ts'
const original = 'export const marker = 1\r\nexport const peer = 2\r\n'
const optionalProofRequests = [
  ['packageReferenceProof', { selector: 'audit-import-target', factId: 'package' }],
  ['resourceReferenceProof', { selector: 'audit-import-target', factId: 'resource' }],
  ['destinationDomainProof', { selector: 'audit-import-domain', factId: 'domain' }],
  ['declarationCompletenessProof', { selector: 'audit-file', path: sourcePath }],
  ['testModifierChainProof', { selector: 'audit-file', path: sourcePath }],
  ['powerShellReferenceOriginProof', { selector: 'audit-file', path: 'src/origin.ps1' }],
  ['testModifierProof', { selector: 'audit-file', path: sourcePath }],
] as const

const ordinaryResponse = {
  excerpt: 'é 🧪 "quoted" \\ path\n',
  facts: [{ nested: { destinationDomainProof: 'ordinary nested field' } }],
  sourceReferenceProof: { provenance: 'ordinary' },
  directExternalReferenceProof: { provenance: 'external' },
  expressionReferenceProof: { provenance: 'expression' },
  qualifiedPositiveWitnesses: [{ path: sourcePath }],
  disjointProof: { path: sourcePath },
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function fixture(withImport = false, withResource = false, withDomain = false) {
  // CI can expose the temporary directory through a symlink or junction.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kit-audit-batch-')))
  roots.push(root)
  const project = join(root, 'p')
  mkdirSync(join(project, 'src'), { recursive: true })
  const source = join(project, sourcePath)
  const prefix = withDomain ? 'void import("./peer" + ".mjs");\r\n' :
    withResource ? 'import "../style.css"\r\n' : withImport ? 'import "./peer.js"\r\n' : ''
  writeFileSync(source, prefix + original)
  if (withImport) writeFileSync(join(project, 'src/peer.ts'), 'export const peer = 1\n')
  if (withResource) writeFileSync(join(project, 'style.css'), '.example {}\n')
  if (withDomain) writeFileSync(join(project, 'src/peer.mjs'), 'export {}\n')
  const index = join(root, 'i')
  await runIndexCommand({ root: project, src: ['src'], out: index, sourceAuditSchema: '1.2.0' })
  const audit = readSourceAuditEvidence(index)
  const input = join(root, 'batch.json')
  const writeRequest = (family: 'source' | 'lookup', requests: unknown[]) => writeFileSync(input, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family, expectedSnapshotId: audit.source.snapshotId,
    selectionFingerprint: audit.source.selectionFingerprint, requests,
  }))
  return { root, project, source, index, input, writeRequest, audit }
}

describe('bounded audit batches', () => {
  it('accepts only explicit separate PowerShell page-zero negotiation', () => {
    const item = { id: 'ps', selector: 'audit-file', path: 'src/origin.ps1', powerShellReferenceOriginProof: true }
    expect(validateAuditRequests([item], 'lookup')).toEqual([item])
    for (const change of [
      { powerShellReferenceOriginProof: false }, { powerShellReferenceOriginProof: 'true' },
      { powerShellReferenceOriginProof: null }, { page: 1 }, { selector: 'audit-files' }, { path: undefined },
      { testModifierProof: true }, { testModifierChainProof: true }, { declarationCompletenessProof: true },
      { factId: 'unexpected' },
    ]) expect(() => validateAuditRequests([{ ...item, ...change }], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
  })

  it('admits declaration completeness only as a true page-zero exact-file negotiation', async () => {
    const f = await fixture()
    const selected = { id: 'selected', selector: 'audit-file', path: sourcePath, page: 0, declarationCompletenessProof: true }
    for (const item of [
      { ...selected, declarationCompletenessProof: false }, { ...selected, declarationCompletenessProof: 'true' },
      { ...selected, declarationCompletenessProof: null }, { ...selected, page: 1 },
      { ...selected, testModifierProof: true }, { ...selected, selector: 'audit-files' },
    ]) expect(() => validateAuditRequests([item], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    f.writeRequest('lookup', [selected, { id: 'unnegotiated', selector: 'audit-file', path: sourcePath }])
    const prefix = ['lookup', '--index', f.index, '--json']
    const direct = runCli([...prefix, '--audit-file', sourcePath, '--page', '0', '--declaration-completeness-proof'])
    const batch = runCli([...prefix, '--audit-batch-file', f.input])
    expect(direct.status, direct.stderr).toBe(0)
    expect(batch.status, batch.stderr).toBe(0)
    const response = JSON.parse(direct.stdout)
    const { declarationCompletenessProof, ...ordinary } = response
    expect(declarationCompletenessProof.executableDeclarations.coverage).toBe('complete')
    expect(JSON.parse(batch.stdout).results).toEqual([
      { id: 'selected', selector: 'audit-file', status: 'ok', response },
      { id: 'unnegotiated', selector: 'audit-file', status: 'ok', response: ordinary },
    ])
  }, 30_000)

  it('negotiates destination proofs per expression item and preserves the legacy item', async () => {
    const f = await fixture(false, false, true)
    const factId = f.audit.files.find(file => file.path === sourcePath)!.facts.find(fact => fact.kind === 'dynamic-import-expression')!.id
    const selector = 'audit-import-domain'
    const item = { id: 'destination', selector, factId, destinationDomainProof: true }
    const ordinary = { id: 'legacy', selector, factId }
    f.writeRequest('lookup', [item, ordinary])
    const prefix = ['lookup', '--index', f.index, '--json']
    const direct = runCli([...prefix, '--audit-import-domain', factId, '--destination-domain-proof'])
    const batch = runCli([...prefix, '--audit-batch-file', f.input])
    expect(direct.status, direct.stderr).toBe(0)
    expect(batch.status, batch.stderr).toBe(0)
    const { destinationDomainProof, ...legacy } = JSON.parse(direct.stdout)
    expect(destinationDomainProof.selectedTargetUpperBound).toEqual(['src/peer.mjs'])
    expect(legacy.expressionReferenceProof.targetPath).toBe('src/peer.mjs')
    expect(JSON.parse(batch.stdout).results).toEqual([
      { id: item.id, selector, status: 'ok', response: JSON.parse(direct.stdout) },
      { id: ordinary.id, selector, status: 'ok', response: legacy },
    ])
    for (const request of [
      { ...item, destinationDomainProof: false }, { ...item, destinationDomainProof: 'true' },
      { ...item, destinationDomainProof: null }, { ...item, selector: 'audit-import-target' }, { ...item, path: sourcePath },
    ]) expect(() => validateAuditRequests([request], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    for (const args of [
      ['--audit-import-domain', factId], ['--audit-import-target', factId, '--json'], ['--json'],
    ]) expect(runCli(['lookup', '--index', f.index, '--destination-domain-proof', ...args]).stderr)
      .toContain('INVALID_DESTINATION_DOMAIN_PROOF_SELECTOR')
    expect(runCli([...prefix, '--audit-import-domain', factId, '--destination-domain-proof', '--audit-files']).stderr)
      .toContain('INVALID_IMPORT_DOMAIN_SELECTOR')
  }, 30_000)

  it('negotiates the resource supplement separately from package and ordinary requests', async () => {
    const f = await fixture(false, true)
    const factId = f.audit.files.find(file => file.path === sourcePath)!.facts.find(fact => fact.sourceSpecifier === '../style.css')!.id
    const item = { id: 'resource', selector: 'audit-import-target', factId, resourceReferenceProof: true }
    const ordinary = { id: 'ordinary', selector: item.selector, factId }
    const packageItem = { ...ordinary, id: 'package', packageReferenceProof: true }
    f.writeRequest('lookup', [item, ordinary, packageItem])
    const prefix = ['lookup', '--index', f.index, '--json']
    const direct = runCli([...prefix, '--audit-import-target', factId, '--resource-reference-proof'])
    const batch = runCli([...prefix, '--audit-batch-file', f.input])
    expect(direct.status, direct.stderr).toBe(0)
    expect(batch.status, batch.stderr).toBe(0)
    const { resourceReferenceProof, ...legacy } = JSON.parse(direct.stdout)
    expect(resourceReferenceProof).toMatchObject({ physicalState: 'present',
      target: { path: 'style.css', selectedInventoryRelation: 'outside-selection' }, selectedExecutableTargetUpperBound: [] })
    const rows = JSON.parse(batch.stdout).results
    expect(rows.slice(0, 2)).toEqual([
      { id: item.id, selector: item.selector, status: 'ok', response: JSON.parse(direct.stdout) },
      { id: ordinary.id, selector: item.selector, status: 'ok', response: legacy },
    ])
    expect(rows[2].response.packageReferenceProof?.profile).toBe('js-ts-package-reference-v1')
    expect(rows[2].response).not.toHaveProperty('resourceReferenceProof')
    for (const request of [
      { ...item, resourceReferenceProof: false }, { ...item, resourceReferenceProof: 'true' },
      { ...item, resourceReferenceProof: null }, { ...item, packageReferenceProof: true },
      { ...item, directExternalReferenceProof: true }, { id: 'files', selector: 'audit-files', resourceReferenceProof: true },
    ]) expect(() => validateAuditRequests([request], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    for (const args of [
      ['--audit-files', '--json'],
      ['--audit-import-target', factId],
      ['--audit-import-target', factId, '--json', '--package-reference-proof'],
      ['--audit-import-target', factId, '--json', '--direct-external-reference-proof'],
    ]) expect(runCli(['lookup', '--index', f.index, '--resource-reference-proof', ...args]).stderr)
      .toContain('INVALID_RESOURCE_REFERENCE_PROOF_SELECTOR')
  }, 30_000)

  it('negotiates package proofs per item and rejects malformed or competing requests', async () => {
    const f = await fixture(true)
    const factId = f.audit.files.find(file => file.path === sourcePath)!.facts.find(fact => fact.sourceSpecifier === './peer.js')!.id
    const item = { id: 'plain', selector: 'audit-import-target', factId }
    const negotiated = { ...item, id: 'qualified', packageReferenceProof: true }
    f.writeRequest('lookup', [item, negotiated])
    const prefix = ['lookup', '--index', f.index, '--json']
    const standalone = runCli([...prefix, '--audit-import-target', factId, '--package-reference-proof'])
    const batch = runCli([...prefix, '--audit-batch-file', f.input])
    expect(standalone.status, standalone.stderr).toBe(0)
    expect(batch.status, batch.stderr).toBe(0)
    const { packageReferenceProof, ...unnegotiated } = JSON.parse(standalone.stdout)
    expect(packageReferenceProof).toMatchObject({ routeCompleteness: 'unsupported',
      snapshotId: f.audit.source.snapshotId, selectionFingerprint: f.audit.source.selectionFingerprint })
    expect(JSON.parse(batch.stdout).results).toEqual([
      { id: item.id, selector: item.selector, status: 'ok', response: unnegotiated },
      { id: negotiated.id, selector: item.selector, status: 'ok', response: JSON.parse(standalone.stdout) },
    ])
    for (const request of [
      { ...item, packageReferenceProof: false },
      { ...item, packageReferenceProof: null },
      { ...item, packageReferenceProof: 'true' },
      { ...negotiated, directExternalReferenceProof: true },
      { id: 'inventory', selector: 'audit-files', packageReferenceProof: true },
    ]) expect(() => validateAuditRequests([request], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    for (const args of [
      ['--audit-files', '--json'],
      ['--audit-import-target', factId],
      ['--audit-import-target', factId, '--direct-external-reference-proof', '--json'],
      ['--audit-import-target', factId, '--audit-import-domain', factId, '--json'],
      ['--audit-import-target', factId, '--page', '0', '--json'],
    ]) {
      const invalid = runCli(['lookup', '--index', f.index, '--package-reference-proof', ...args])
      expect(invalid.status).toBe(2)
      expect(invalid.stderr).toContain('INVALID_PACKAGE_REFERENCE_PROOF_SELECTOR')
    }
  }, 30_000)

  it('returns the same qualified ordinary proof as the standalone selector', async () => {
    const f = await fixture(true)
    const factId = f.audit.files.find(file => file.path === sourcePath)!.facts.find(fact => fact.sourceSpecifier === './peer.js')!.id
    const item = { id: 'ordinary', selector: 'audit-import-target', factId }
    f.writeRequest('lookup', [item])
    const prefix = ['lookup', '--index', f.index, '--json']
    const single = runCli([...prefix, '--audit-import-target', factId])
    const batch = runCli([...prefix, '--audit-batch-file', f.input])
    expect(single.status, single.stderr).toBe(0)
    expect(batch.status, batch.stderr).toBe(0)
    const proof = JSON.parse(single.stdout)
    expect(proof.sourceReferenceProof).toMatchObject({
      candidateDomain: ['src/peer.js', 'src/peer.ts', 'src/peer.tsx'],
      qualifiedReference: { targetPath: 'src/peer.ts' },
    })
    expect(JSON.parse(batch.stdout).results).toEqual([{ id: item.id, selector: item.selector, status: 'ok', response: proof }])
  }, 30_000)

  it('preserves the installed source selectors’ JSON responses and binds ordered IDs to exact input bytes', async () => {
    const f = await fixture()
    const items = [
      { selector: 'line-range', id: 'range', path: sourcePath, start: 1, end: 2 },
      { selector: 'exact-file-occurrence', id: 'text', path: sourcePath, literal: 'peer' },
      { selector: 'exact-file-byte-occurrence', id: 'bytes', path: sourcePath, needleHex: '0d0a' },
    ]
    f.writeRequest('source', items)
    const cli = (...args: string[]) => runCli(['source', '--index', f.index, ...args, '--json'])
    const batch = cli('--audit-batch-file', f.input)
    const rawResults = [
      cli('--file', sourcePath, '--start', '1', '--end', '2'),
      cli('--file', sourcePath, '--contains', 'peer'),
      cli('--file', sourcePath, '--contains-bytes-hex', '0d0a'),
    ]
    expect(batch.status, batch.stderr).toBe(0)
    for (const raw of rawResults) expect(raw.status, raw.stderr).toBe(0)
    expect(JSON.parse(batch.stdout)).toMatchObject({
      schemaVersion: '1.0.0', mode: 'audit-batch', family: 'source',
      inputSha256: createHash('sha256').update(readFileSync(f.input)).digest('hex'),
      requestedCount: 3, returnedCount: 3, complete: true,
    })
    expect(JSON.parse(batch.stdout).results).toEqual(items.map(({ id, selector }, i) => ({
      id, selector, status: 'ok', response: JSON.parse(rawResults[i]!.stdout),
    })))
    expect(cli('--audit-batch-file', f.input, '--file', sourcePath).status).toBe(2)
  }, 30_000)

  it.each(['edit', 'delete', 'rename', 'junction'])('checks live bytes again after a between-item %s', async (action) => {
    const f = await fixture()
    const selector = 'audit-file'
    f.writeRequest('lookup', [
      { id: 'before', selector, path: sourcePath },
      { id: 'after', selector, path: sourcePath },
    ])
    const result = readAuditBatch(f.index, f.input, 'lookup', (artifact, item) => {
      if (item.selector !== 'audit-file') throw new Error('Unexpected selector')
      if (item.id === 'after') {
        const outside = join(f.root, 'outside')
        switch (action) {
          case 'edit': writeFileSync(f.source, original.replace('marker = 1', 'marker = 9')); break
          case 'delete': rmSync(f.source); break
          case 'rename': renameSync(f.source, join(f.root, 'old.ts')); break
          case 'junction':
            renameSync(join(f.project, 'src'), outside)
            symlinkSync(outside, join(f.project, 'src'), 'junction')
            break
        }
      }
      return readFreshSourceAuditFilePage(artifact, item.path, item.page ?? 0, resolveAuditImportTargetFromArtifact)
    })
    expect(result.complete).toBe(false)
    const response = JSON.parse(result.json)
    expect(response.results[0]).toMatchObject({ id: 'before', status: 'ok' })
    expect(response.results[1]).toEqual({
      id: 'after', selector, status: 'error',
      error: { exitCode: 2, code: action === 'junction' ? 'INVALID_AUDIT_PATH' : 'STALE_SOURCE_EVIDENCE' },
    })
  })

  it('rejects duplicate IDs and discards output on overflow', async () => {
    const f = await fixture()
    const item = { id: 'first', selector: 'audit-files' }
    f.writeRequest('lookup', [item, item])
    expect(() => readAuditBatch(f.index, f.input, 'lookup', () => {
      throw new Error('Unexpected item execution')
    })).toThrow(/Duplicate request ID/)
    f.writeRequest('lookup', [item, { ...item, id: 'second' }])
    const body = 'x'.repeat(4 * 1024 * 1024)
    expect(() => readAuditBatch(f.index, f.input, 'lookup', () => ({ body }))).toThrow(/AUDIT_BATCH_OUTPUT_LIMIT/)
  })

  it.each(optionalProofRequests)('budgets the negotiated %s using serialized UTF-8 bytes', async (key, request) => {
    const f = await fixture()
    const bytes = Buffer.from('serialized batch')
    const item = { id: 'first', ...request }
    const negotiated = validateAuditRequests([{ ...item, [key]: true }], 'lookup')
    const unnegotiated = validateAuditRequests([item], 'lookup')
    const foreignField = request.selector === 'audit-file' ? 'resourceReferenceProof' : 'testModifierProof'
    const ordinary = { ...ordinaryResponse, [foreignField]: 'ordinary for this selector' }
    const response = { ...ordinary, [key]: { excerpt: 'é 🧪 "\\\n' } }
    const expanded = executeAuditBatch(f.audit, bytes, 'lookup', negotiated, () => response)
    expect(JSON.parse(expanded.json).results[0].response).toEqual(response)
    expect(Buffer.byteLength(expanded.json)).toBeGreaterThan(expanded.json.length)
    const exactReservation = AUDIT_BATCH_MAX_OUTPUT - Buffer.byteLength(expanded.json)
    expect(executeAuditBatch(f.audit, bytes, 'lookup', negotiated, () => response, exactReservation)).toEqual(expanded)
    const legacy = executeAuditBatch(f.audit, bytes, 'lookup', unnegotiated, () => ordinary)
    let calls = 0
    const fallback = executeAuditBatch(f.audit, bytes, 'lookup', negotiated, () => {
      calls++
      return response
    }, exactReservation + 1)
    expect(fallback).toEqual(legacy)
    expect(calls).toBe(1)
    expect(executeAuditBatch(f.audit, bytes, 'lookup', unnegotiated, () => response, exactReservation + 1)).toEqual(expanded)
  })

  it('omits every negotiated supplement after late, cumulative, or ordinary byte growth', async () => {
    const f = await fixture()
    const bytes = Buffer.from('mixed batch')
    const raw = optionalProofRequests.map(([key, request]) => ({ id: key, ...request, [key]: true }))
    const items = validateAuditRequests(raw, 'lookup')
    const late = { id: 'late-ordinary', selector: 'audit-files' } as const
    const allItems = [...items, late]
    const lateResponse = { excerpt: 'é'.repeat(1024) }
    const ordinaryPrefix = executeAuditBatch(f.audit, bytes, 'lookup', items, () => ordinaryResponse)
    const prefixReserve = AUDIT_BATCH_MAX_OUTPUT - Buffer.byteLength(ordinaryPrefix.json) - 300
    const make = (size: (key: string) => number) => executeAuditBatch(f.audit, bytes, 'lookup', items,
      (_artifact, item) => ({ ...ordinaryResponse, [item.id]: 'x'.repeat(size(item.id)) }), prefixReserve)
    expect(make(key => key === 'testModifierProof' ? 400 : 0)).toEqual(ordinaryPrefix)
    expect(make(() => 80)).toEqual(ordinaryPrefix)

    const ordinary = executeAuditBatch(f.audit, bytes, 'lookup', allItems,
      (_artifact, item) => item.id === late.id ? lateResponse : ordinaryResponse)
    const reserve = AUDIT_BATCH_MAX_OUTPUT - Buffer.byteLength(ordinary.json) - 300
    const prefix = executeAuditBatch(f.audit, bytes, 'lookup', items,
      (_artifact, item) => ({ ...ordinaryResponse, [item.id]: 'x'.repeat(80) }), reserve)
    expect(JSON.parse(prefix.json).results.every((item: { id: string; response: object }) => Object.hasOwn(item.response, item.id))).toBe(true)
    const withLateOrdinary = executeAuditBatch(f.audit, bytes, 'lookup', allItems,
      (_artifact, item) => item.id === late.id ? lateResponse : { ...ordinaryResponse, [item.id]: 'x'.repeat(80) }, reserve)
    expect(withLateOrdinary).toEqual(ordinary)
  })

  it('accepts ordinary output exactly at the limit and preserves failures during fallback', async () => {
    const f = await fixture()
    const bytes = Buffer.from('ordinary and failed items')
    const items = validateAuditRequests([
      { id: 'good', selector: 'audit-import-domain', factId: 'domain', destinationDomainProof: true },
      { id: 'stale', selector: 'audit-file', path: sourcePath },
      { id: 'invalid', selector: 'audit-import-target', factId: 'missing' },
    ], 'lookup')
    const execute = (padding: string, proof?: string) => executeAuditBatch(f.audit, bytes, 'lookup', items, (_artifact, item) => {
      if (item.id === 'stale') throw new Error('STALE_SOURCE_EVIDENCE: changed bytes')
      if (item.id === 'invalid') throw new Error('AUDIT_FACT_NOT_FOUND: missing fact')
      return { ...ordinaryResponse, padding, ...(proof === undefined ? {} : { destinationDomainProof: proof }) }
    })
    const exactPadding = 'x'.repeat(AUDIT_BATCH_MAX_OUTPUT - Buffer.byteLength(execute('').json))
    const exact = execute(exactPadding)
    expect(Buffer.byteLength(exact.json)).toBe(AUDIT_BATCH_MAX_OUTPUT)
    expect(execute(exactPadding.slice(1), 'optional')).toEqual(execute(exactPadding.slice(1)))
    expect(execute(exactPadding, 'optional')).toEqual(exact)
    const result = JSON.parse(exact.json)
    expect(result.complete).toBe(false)
    expect(result.results.slice(1)).toEqual([
      { id: 'stale', selector: 'audit-file', status: 'error', error: { code: 'STALE_SOURCE_EVIDENCE', exitCode: 2 } },
      { id: 'invalid', selector: 'audit-import-target', status: 'error', error: { code: 'AUDIT_FACT_NOT_FOUND', exitCode: 2 } },
    ])
    expect(() => execute(exactPadding + 'x')).toThrow(/AUDIT_BATCH_OUTPUT_LIMIT/)
  })

  it('admits explicit true only for page-zero file requests', () => {
    const item = { id: 'one', selector: 'audit-file', path: sourcePath }
    expect(validateAuditRequests([item, { ...item, id: 'two', testModifierProof: true }], 'lookup'))
      .toEqual([item, { ...item, id: 'two', testModifierProof: true }])
    for (const value of [false, null, 'true', 1, {}, []]) {
      expect(() => validateAuditRequests([{ ...item, testModifierProof: value }], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    }
    expect(() => validateAuditRequests([{ ...item, page: 1, testModifierProof: true }], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    expect(() => validateAuditRequests([{ id: 'one', selector: 'audit-files', testModifierProof: true }], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    expect(() => validateAuditRequests([{
      id: 'one', selector: 'line-range', path: sourcePath, start: 1, end: 2, testModifierProof: true,
    }], 'source')).toThrow(/INVALID_AUDIT_BATCH/)
  })

  it('accepts only a separate page-zero Playwright chain negotiation', () => {
    const item = { id: 'chain', selector: 'audit-file', path: sourcePath, page: 0, testModifierChainProof: true }
    expect(validateAuditRequests([item], 'lookup')).toEqual([item])
    for (const conflicting of [
      { testModifierChainProof: false }, { testModifierChainProof: null }, { testModifierChainProof: 'true' },
      { testModifierChainProof: 1 }, { page: 1 }, { selector: 'audit-files' },
      { testModifierProof: true }, { declarationCompletenessProof: true },
    ]) {
      expect(() => validateAuditRequests([{ ...item, ...conflicting }], 'lookup')).toThrow(/INVALID_AUDIT_BATCH/)
    }
  })
})
