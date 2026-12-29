import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it } from 'vitest'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { AUDIT_BATCH_MAX_OUTPUT } from '../../src/lookup/readAuditBatch.js'
import { readSourceAuditEvidence } from '../../src/lookup/readSourceAuditEvidence.js'
import { cliArgs } from '../lookup/testCli.js'

const scratch: string[] = []
afterEach(() => {
  for (const folder of scratch.splice(0)) fs.rmSync(folder, { recursive: true, force: true })
})

async function fixture(prefix = '', sibling = 'export const other = "yes"\n') {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'kit-stream-')))
  scratch.push(root)
  const target = join(root, 'p')
  fs.mkdirSync(join(target, 'src'), { recursive: true })
  const source = join(target, 'src', 'a.ts')
  fs.writeFileSync(source, prefix + 'export const probe = "yes"\r\n')
  fs.writeFileSync(join(target, 'src', 'b.ts'), sibling)
  const index = join(root, 'i')
  await runIndexCommand({ root: target, src: ['src'], out: index, sourceAuditSchema: '1.2.0' })
  return { root, target, source, index }
}

it('matches the standalone ordinary proof and rechecks premises on later frames', async () => {
  const f = await fixture('import "./b.js"\r\n')
  const artifact = readSourceAuditEvidence(f.index)
  const factId = artifact.files.find(file => file.path === 'src/a.ts')!.facts.find(fact => fact.sourceSpecifier === './b.js')!.id
  const item = { id: 'ordinary', selector: 'audit-import-target', factId }
  const standalone = spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--audit-import-target', factId, '--json']),
    { encoding: 'utf8', windowsHide: true })
  expect(standalone.status, standalone.stderr).toBe(0)
  const proof = JSON.parse(standalone.stdout)
  expect(proof.sourceReferenceProof).toMatchObject({
    candidateDomain: ['src/b.js', 'src/b.ts', 'src/b.tsx'], qualifiedReference: { targetPath: 'src/b.ts' },
  })
  const lookup = open(f.index)
  try {
    const first = await lookup.send(frame('initial', [item]))
    expect(first.batch.results).toEqual([{ id: item.id, selector: item.selector, status: 'ok', response: proof }])
    fs.writeFileSync(join(f.target, 'src/b.js'), 'export const extra = 1\n')
    const second = await lookup.send(frame('changed', [item]))
    expect(second.batch.results[0].response.sourceReferenceProof).toMatchObject({
      candidateEnumerationComplete: false, candidateDomain: null, qualifiedReference: null,
    })
    expect(await lookup.end()).toBe(0)
  } finally { lookup.kill() }
}, 30_000)

const frame = (requestId: string, requests: unknown[]) => JSON.stringify({ schemaVersion: '1.0.0', requestId, requests })
const fact = (path: string) => ({ selector: 'audit-file', id: path, path })

it('matches standalone and batch NodeNext destination proofs and rechecks an absent JSX candidate', async () => {
  const f = await fixture('const destination = "./b.js"; export const load = () => import(destination);\r\n')
  fs.writeFileSync(join(f.target, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(join(f.target, 'tsconfig.json'), '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext"}}')
  const artifact = readSourceAuditEvidence(f.index)
  const factId = artifact.files.find(file => file.path === 'src/a.ts')!.facts.find(fact => fact.kind === 'dynamic-import-expression')!.id
  const item = { id: 'destination', selector: 'audit-import-domain', factId, destinationDomainProof: true }
  const run = (...args: string[]) => spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--json', ...args]),
    { encoding: 'utf8', windowsHide: true })
  const direct = run('--audit-import-domain', factId, '--destination-domain-proof')
  expect(direct.status, direct.stderr).toBe(0)
  const response = JSON.parse(direct.stdout)
  expect(response.destinationDomainProof).toMatchObject({ selectedTargetUpperBound: ['src/b.ts'], alternatives: [{
    physicalEntries: expect.arrayContaining([expect.objectContaining({ path: 'src/b.jsx', state: 'absent' })]),
  }] })
  const batchFile = join(f.root, 'destination-batch.json')
  fs.writeFileSync(batchFile, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup',
    expectedSnapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint, requests: [item],
  }))
  const batch = run('--audit-batch-file', batchFile)
  expect(batch.status, batch.stderr).toBe(0)
  const expected = [{ id: item.id, selector: item.selector, status: 'ok', response }]
  expect(JSON.parse(batch.stdout).results).toEqual(expected)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('initial-destination', [item]))).batch.results).toEqual(expected)
    fs.writeFileSync(join(f.target, 'src/b.jsx'), 'export {};')
    const after = await lookup.send(frame('changed-destination', [item]))
    expect(after.status).toBe('complete')
    expect(after.batch.results[0].response.destinationDomainProof.selectedTargetUpperBound).toBeNull()
    expect(await lookup.end()).toBe(0)
  } finally { lookup.kill() }
}, 30_000)

const inventory = [{ selector: 'audit-files', id: 'p0' }]

it('agrees across direct, batch and sequential PowerShell stream requests', async () => {
  const f = await fixture()
  const path = 'src/origin.ps1'
  const source = join(f.target, path)
  fs.writeFileSync(source, '& "$PSScriptRoot/sibling.ps1"\n& $dynamic\n')
  fs.writeFileSync(join(f.target, 'src', 'sibling.ps1'), '# initial\n')
  await runIndexCommand({ root: f.target, src: ['src'], out: f.index, sourceAuditSchema: '1.2.0' })
  const artifact = readSourceAuditEvidence(f.index)
  const item = { selector: 'audit-file', id: 'ps', path, page: 0, powerShellReferenceOriginProof: true }
  const legacy = { selector: 'audit-file', id: 'legacy', path }
  const run = (...args: string[]) => spawnSync(process.execPath,
    cliArgs(['lookup', '--index', f.index, '--json', ...args]), { encoding: 'utf8', windowsHide: true })
  const direct = run('--audit-file', path, '--powershell-reference-origin-proof')
  expect(direct.status, direct.stderr).toBe(0)
  const response = JSON.parse(direct.stdout)
  const { powerShellReferenceOriginProof: proof, ...ordinary } = response
  expect(proof.observationCoverage).toBe(process.platform === 'win32' ? 'complete' : 'unsupported')
  expect(proof.selectedTargetUpperBound).toBeNull()
  const expected = [
    { id: item.id, selector: item.selector, status: 'ok', response },
    { id: legacy.id, selector: legacy.selector, status: 'ok', response: ordinary },
  ]
  const batchFile = join(f.root, 'powershell-batch.json')
  fs.writeFileSync(batchFile, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup',
    expectedSnapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint, requests: [item, legacy],
  }))
  const batch = run('--audit-batch-file', batchFile)
  expect(batch.status, batch.stderr).toBe(0)
  expect(JSON.parse(batch.stdout).results).toEqual(expected)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('initial-ps', [item, legacy]))).batch.results).toEqual(expected)
    fs.writeFileSync(join(f.target, 'src', 'sibling.ps1'), '# after\n')
    const changed = (await lookup.send(frame('changed-ps-target', [item, legacy]))).batch.results
    if (process.platform === 'win32') {
      expect(changed[0].response.powerShellReferenceOriginProof.observations[0]).toMatchObject({
        physicalState: 'indeterminate', target: null, reasonCodes: ['REFERENCE_PREMISE_CHANGED', 'UNQUALIFIED_PATH_BINDING'],
      })
    }
    expect(changed[1]).toEqual(expected[1])
    fs.appendFileSync(source, '# origin changed\n')
    const stale = await lookup.send(frame('changed-ps-origin', [item]))
    expect(stale).toMatchObject({ status: 'incomplete', batch: { results: [{
      id: item.id, selector: item.selector, status: 'error', error: { code: 'STALE_SOURCE_EVIDENCE', exitCode: 2 },
    }] } })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 40_000)

it('matches standalone and batch resource proofs and rechecks earlier candidates and live bytes by frame', async () => {
  const f = await fixture('import "@style"\r\n')
  const config = join(f.target, 'tsconfig.json')
  const mapping = (targets: string[]) => JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', paths: { '@style': targets } },
  })
  fs.writeFileSync(config, mapping(['./earlier.css', './later.css']))
  fs.writeFileSync(join(f.target, 'later.css'), '.later {}\n')
  const artifact = readSourceAuditEvidence(f.index)
  const factId = artifact.files.find(file => file.path === 'src/a.ts')!.facts.find(fact => fact.sourceSpecifier === '@style')!.id
  const item = { id: 'resource', selector: 'audit-import-target', factId, resourceReferenceProof: true }
  const run = (...args: string[]) => spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--json', ...args]),
    { encoding: 'utf8', windowsHide: true })
  const direct = run('--audit-import-target', factId, '--resource-reference-proof')
  expect(direct.status, direct.stderr).toBe(0)
  const expected = [{ id: item.id, selector: item.selector, status: 'ok', response: JSON.parse(direct.stdout) }]
  expect(expected[0].response.resourceReferenceProof).toMatchObject({
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    physicalState: 'present', target: { path: 'later.css' }, selectedExecutableTargetUpperBound: [],
  })
  const batchFile = join(f.root, 'resource-batch.json')
  fs.writeFileSync(batchFile, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup',
    expectedSnapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint, requests: [item],
  }))
  const batch = run('--audit-batch-file', batchFile)
  expect(batch.status, batch.stderr).toBe(0)
  expect(JSON.parse(batch.stdout).results).toEqual(expected)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('initial-resource', [item]))).batch.results).toEqual(expected)
    const earlier = join(f.target, 'earlier.css')
    fs.writeFileSync(earlier, '.first {}\n')
    const after = async (name: string) => (await lookup.send(frame(name, [item]))).batch.results[0].response.resourceReferenceProof
    expect(await after('earlier-created')).toMatchObject({ physicalState: 'present', target: { path: 'earlier.css' } })
    fs.writeFileSync(earlier, '.changed {}\n')
    expect(await after('earlier-changed')).toMatchObject({
      target: { path: 'earlier.css', contentSha256: createHash('sha256').update('.changed {}\n').digest('hex') },
    })
    fs.rmSync(earlier)
    expect(await after('earlier-removed')).toMatchObject({ physicalState: 'present', target: { path: 'later.css' } })
    fs.writeFileSync(config, mapping(['./missing.css']))
    expect(await after('config-changed')).toMatchObject({
      physicalState: 'indeterminate', routeComplete: false, target: null, selectedExecutableTargetUpperBound: null,
    })
    fs.appendFileSync(f.source, '// changed\n')
    expect((await lookup.send(frame('origin-changed', [item]))).batch.results[0].error.code).toBe('STALE_SOURCE_EVIDENCE')
    const invalid = await lookup.send(frame('conflicting-proofs', [{ ...item, packageReferenceProof: true }]))
    expect(invalid).toMatchObject({ status: 'incomplete', error: { code: 'INVALID_AUDIT_BATCH', fatal: true } })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

it('returns equivalent computed witnesses over standalone, batch and stream lookups', async () => {
  const f = await fixture('const prefix = "./"; void import(prefix + "b.ts")\r\n')
  const artifact = readSourceAuditEvidence(f.index)
  const factId = artifact.files.find(file => file.path === 'src/a.ts')!.facts.find(entry => entry.kind === 'dynamic-import-expression')!.id
  const item = { id: 'computed', selector: 'audit-import-domain', factId }
  const prefix = ['lookup', '--index', f.index, '--json']
  const run = (selector: string, value: string) => spawnSync(process.execPath, cliArgs([...prefix, selector, value]),
    { encoding: 'utf8', windowsHide: true })
  const single = run('--audit-import-domain', factId)
  expect(single.status, single.stderr).toBe(0)
  const proof = JSON.parse(single.stdout)
  expect(proof).toMatchObject({
    qualifiedPositiveWitnesses: [],
    expressionReferenceProof: { expressionFactId: factId, targetPath: 'src/b.ts', premiseIndexes: [0, 1] },
  })
  const file = join(f.root, 'batch.json')
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup', expectedSnapshotId: artifact.source.snapshotId,
    selectionFingerprint: artifact.source.selectionFingerprint, requests: [item],
  }))
  const batch = run('--audit-batch-file', file)
  expect(batch.status, batch.stderr).toBe(0)
  const results = [{ id: item.id, selector: item.selector, status: 'ok', response: proof }]
  expect(JSON.parse(batch.stdout).results).toEqual(results)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('initial-computed', [item]))).batch.results).toEqual(results)
    fs.writeFileSync(join(f.target, 'src/jsconfig.json'), '{}')
    const after = (await lookup.send(frame('new-config', [item]))).batch.results[0].response
    expect(after).toMatchObject({ domainComplete: true, operandAlternatives: [{ resolution: { candidateEnumerationComplete: false } }] })
    expect(after).not.toHaveProperty('expressionReferenceProof')
    expect(await lookup.end()).toBe(0)
  } finally { lookup.kill() }
}, 30_000)

it('returns identical package proofs and rechecks origin, config, metadata and destinations on later frames', async () => {
  const f = await fixture('import "#local"\r\n')
  const pkg = join(f.target, 'package.json')
  const config = join(f.target, 'tsconfig.json')
  const metadata = '{"imports":{"#local":"./runtime/entry.js"}}'
  const bundler = '{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler"}}'
  fs.writeFileSync(pkg, metadata)
  fs.writeFileSync(config, bundler)
  fs.mkdirSync(join(f.target, 'runtime'))
  const value = join(f.target, 'runtime/entry.js')
  fs.writeFileSync(value, 'export const value = 1\n')
  fs.writeFileSync(join(f.target, 'runtime/entry.d.ts'), 'export declare const value: number\n')
  const artifact = readSourceAuditEvidence(f.index)
  const factId = artifact.files.find(file => file.path === 'src/a.ts')!.facts.find(fact => fact.sourceSpecifier === '#local')!.id
  const item = { id: 'package', selector: 'audit-import-target', factId, packageReferenceProof: true }
  const plain = { id: 'plain', selector: item.selector, factId }
  const run = (args: string[]) => spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--json', ...args]),
    { encoding: 'utf8', windowsHide: true })
  const single = run(['--audit-import-target', factId, '--package-reference-proof'])
  expect(single.status, single.stderr).toBe(0)
  const result = JSON.parse(single.stdout)
  expect(result.packageReferenceProof).toMatchObject({ routeCompleteness: 'complete', selectedTargetUpperBound: [],
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
  })
  const { packageReferenceProof, ...unnegotiated } = result
  const batchFile = join(f.root, 'batch.json')
  fs.writeFileSync(batchFile, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup', expectedSnapshotId: artifact.source.snapshotId,
    selectionFingerprint: artifact.source.selectionFingerprint, requests: [item, plain],
  }))
  const batch = run(['--audit-batch-file', batchFile])
  expect(batch.status, batch.stderr).toBe(0)
  const expected = [
    { id: item.id, selector: item.selector, status: 'ok', response: result },
    { id: plain.id, selector: plain.selector, status: 'ok', response: unnegotiated },
  ]
  expect(JSON.parse(batch.stdout).results).toEqual(expected)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('before', [item, plain]))).batch.results).toEqual(expected)
    fs.writeFileSync(value, 'export const value = 2\n')
    const changed = (await lookup.send(frame('value-edit', [item]))).batch.results[0].response.packageReferenceProof
    expect(changed.routes[0]).toEqual(packageReferenceProof.routes[0])
    expect(changed.routes[1].contentSha256).toBe(createHash('sha256').update('export const value = 2\n').digest('hex'))
    fs.rmSync(value)
    expect((await lookup.send(frame('value-removed', [item]))).batch.results[0].response.packageReferenceProof).toMatchObject({
      routeCompleteness: 'partial', selectedTargetUpperBound: null, reasonCodes: ['VALUE_ROUTE_UNRESOLVED'],
    })
    fs.writeFileSync(pkg, '{"imports":{"#local":["./runtime/entry.js"]}}')
    expect((await lookup.send(frame('metadata-edit', [item]))).batch.results[0].response.packageReferenceProof).toMatchObject({
      routeCompleteness: 'unsupported', reasonCodes: ['UNSUPPORTED_PACKAGE_ROUTE'],
    })
    fs.writeFileSync(config, '{"compilerOptions":{"module":"CommonJS"}}')
    expect((await lookup.send(frame('config-edit', [item]))).batch.results[0].response.packageReferenceProof).toMatchObject({
      routeCompleteness: 'unsupported', reasonCodes: ['UNSUPPORTED_RESOLUTION_MODE'],
    })
    fs.appendFileSync(f.source, '// edit\n')
    expect((await lookup.send(frame('origin-edit', [item]))).batch.results[0]).toMatchObject({
      status: 'error', error: { code: 'STALE_SOURCE_EVIDENCE' },
    })
    const invalid = await lookup.send(frame('invalid', [{ ...item, packageReferenceProof: false }]))
    expect(invalid).toMatchObject({ status: 'incomplete', error: { code: 'INVALID_AUDIT_BATCH', fatal: true } })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

it('returns equivalent qualified file-page modifier proofs and reauthenticates a changed wrapper on the next frame', async () => {
  const f = await fixture('import { test } from "./b";\ntest.skip(guard, "reason");\n',
    'import { test as base } from "@playwright/test";\nexport const test = base.extend({});\n')
  const artifact = readSourceAuditEvidence(f.index)
  const legacyItem = { ...fact('src/a.ts'), id: 'legacy' }
  const item = { ...fact('src/a.ts'), testModifierProof: true }
  const prefix = ['lookup', '--index', f.index, '--json']
  const run = (...args: string[]) => spawnSync(process.execPath, cliArgs([...prefix, ...args]),
    { encoding: 'utf8', windowsHide: true })
  const single = run('--audit-file', item.path, '--test-modifier-proof')
  expect(single.status, single.stderr).toBe(0)
  const response = JSON.parse(single.stdout)
  expect(response.testModifierProof).toMatchObject({
    coverage: 'complete',
    runnerBinding: { kind: 'imported-extended-playwright', wrapper: { path: 'src/b.ts' } },
    observations: [{ modifier: 'skip', calleeSpan: { path: 'src/a.ts', startLine: 2, startColumn: 0, endLine: 2, endColumn: 9 } }],
  })
  const legacy = run('--audit-file', item.path)
  expect(legacy.status, legacy.stderr).toBe(0)
  const { testModifierProof: _proof, ...legacyPage } = response
  expect(JSON.parse(legacy.stdout)).toEqual(legacyPage)
  const nonzero = run('--audit-file', item.path, '--test-modifier-proof', '--page', '1')
  expect(nonzero.status).toBe(2)
  expect(nonzero.stderr).toMatch(/^INVALID_TEST_MODIFIER_PROOF_SELECTOR:/)
  const file = join(f.root, 'batch.json')
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup', expectedSnapshotId: artifact.source.snapshotId,
    selectionFingerprint: artifact.source.selectionFingerprint, requests: [legacyItem, item],
  }))
  const batch = run('--audit-batch-file', file)
  expect(batch.status, batch.stderr).toBe(0)
  const results = [
    { id: legacyItem.id, selector: legacyItem.selector, status: 'ok', response: legacyPage },
    { id: item.id, selector: item.selector, status: 'ok', response },
  ]
  expect(JSON.parse(batch.stdout).results).toEqual(results)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('initial-modifiers', [legacyItem, item]))).batch.results).toEqual(results)
    fs.writeFileSync(join(f.target, 'src/b.ts'), 'export const test = makeAnUnknownRunner();\n')
    expect((await lookup.send(frame('changed-wrapper', [item]))).batch.results).toEqual([
      { id: item.id, selector: item.selector, status: 'ok', response: legacyPage },
    ])
    expect(await lookup.end()).toBe(0)
  } finally { lookup.kill() }
}, 30_000)

it('matches direct and batch chain proofs and withdraws one stale chain on the next frame', async () => {
  const f = await fixture('import { test as base } from "@playwright/test";\n' +
    'import { wrapped as runner } from "./b";\nconst isolated = runner.extend({});\nisolated.skip();\nbase.only();\n',
    'import { test } from "@playwright/test";\nconst isolated = test.extend({});\nexport { isolated as wrapped };\n')
  const artifact = readSourceAuditEvidence(f.index)
  const ordinary = { ...fact('src/a.ts'), id: 'ordinary' }
  const item = { ...fact('src/a.ts'), id: 'chain', page: 0, testModifierChainProof: true }
  const run = (...args: string[]) => spawnSync(process.execPath,
    cliArgs(['lookup', '--index', f.index, '--json', ...args]), { encoding: 'utf8', windowsHide: true })
  const direct = run('--audit-file', item.path, '--page', '0', '--test-modifier-chain-proof')
  expect(direct.status, direct.stderr).toBe(0)
  const response = JSON.parse(direct.stdout)
  const { testModifierChainProof: proof, ...legacy } = response
  expect(proof).toMatchObject({ coverage: 'complete',
    observations: [{ modifier: 'skip', chainIndex: 0 }, { modifier: 'only', chainIndex: 1 }] })
  expect(proof.chains[0].transitions.map((step: { kind: string }) => step.kind)).toEqual(['extend', 'local-export', 'import', 'extend'])
  const request = join(f.root, 'chain-batch.json')
  fs.writeFileSync(request, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup', expectedSnapshotId: artifact.source.snapshotId,
    selectionFingerprint: artifact.source.selectionFingerprint, requests: [ordinary, item],
  }))
  const batch = run('--audit-batch-file', request)
  expect(batch.status, batch.stderr).toBe(0)
  const results = [
    { id: ordinary.id, selector: ordinary.selector, status: 'ok', response: legacy },
    { id: item.id, selector: item.selector, status: 'ok', response },
  ]
  expect(JSON.parse(batch.stdout).results).toEqual(results)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('chain-first', [ordinary, item]))).batch.results).toEqual(results)
    fs.appendFileSync(join(f.target, 'src/b.ts'), '// changed\n')
    const stale = (await lookup.send(frame('chain-next', [ordinary, item]))).batch.results
    expect(stale[0]).toEqual(results[0])
    const { testModifierChainProof: changed, ...stillLegacy } = stale[1].response
    expect(stillLegacy).toEqual(legacy)
    expect(changed).toMatchObject({ coverage: 'partial', observations: [{ modifier: 'only', chainIndex: 0 }] })
    expect(await lookup.end()).toBe(0)
  } finally { lookup.kill() }
}, 30_000)

it('matches direct and batch declaration completeness and rejects changed source on the next frame', async () => {
  const f = await fixture('export interface Shape {}\ndeclare global { interface Window { synthetic: number } }\n')
  const artifact = readSourceAuditEvidence(f.index)
  const ordinary = fact('src/a.ts')
  const item = { ...ordinary, id: 'declarations', declarationCompletenessProof: true, page: 0 }
  const run = (...args: string[]) => spawnSync(process.execPath,
    cliArgs(['lookup', '--index', f.index, '--json', ...args]), { encoding: 'utf8', windowsHide: true })
  const direct = run('--audit-file', item.path, '--page', '0', '--declaration-completeness-proof')
  expect(direct.status, direct.stderr).toBe(0)
  const response = JSON.parse(direct.stdout)
  const { declarationCompletenessProof: proof, ...legacy } = response
  expect(proof.executableDeclarations.witnessFactIds).toHaveLength(1)
  expect(proof.exportedNamedDeclarations.witnessFactIds).toHaveLength(2)
  expect(proof.regionObservations.map((region: { classification: string }) => region.classification)).toEqual(['type-only', 'ambient'])
  const request = join(f.root, 'batch.json')
  fs.writeFileSync(request, JSON.stringify({
    schemaVersion: '1.0.0', mode: 'audit-batch-request', family: 'lookup', expectedSnapshotId: artifact.source.snapshotId,
    selectionFingerprint: artifact.source.selectionFingerprint, requests: [ordinary, item],
  }))
  const batch = run('--audit-batch-file', request)
  expect(batch.status, batch.stderr).toBe(0)
  const expected = [
    { id: ordinary.id, selector: ordinary.selector, status: 'ok', response: legacy },
    { id: item.id, selector: item.selector, status: 'ok', response },
  ]
  expect(JSON.parse(batch.stdout).results).toEqual(expected)
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('first', [ordinary, item]))).batch.results).toEqual(expected)
    expect((await lookup.send(frame('again', [item]))).batch.results).toEqual([expected[1]])
    fs.writeFileSync(f.source, 'export const changed = 1;\n')
    const stale = await lookup.send(frame('changed', [item]))
    expect(stale.batch.results).toEqual([{
      id: item.id, selector: item.selector, status: 'error', error: { code: 'STALE_SOURCE_EVIDENCE', exitCode: 2 },
    }])
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

it('rejects conflicting declaration proof negotiation before stream lookup', async () => {
  const f = await fixture()
  const lookup = open(f.index)
  try {
    const response = await lookup.send(frame('conflict', [{
      ...fact('src/a.ts'), testModifierProof: true, declarationCompletenessProof: true,
    }]))
    expect(response).toMatchObject({ status: 'incomplete', error: { code: 'INVALID_AUDIT_BATCH', fatal: true } })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

it('rejects malformed file proof negotiation in the stream request parser', async () => {
  const f = await fixture()
  const lookup = open(f.index)
  try {
    const result = await lookup.send(frame('invalid-proof', [{ ...fact('src/a.ts'), testModifierProof: false }]))
    expect(result).toMatchObject({ status: 'incomplete', error: { code: 'INVALID_AUDIT_BATCH', fatal: true } })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

function open(index: string, family = 'lookup') {
  return openStreamProcess(cliArgs([family, '--index', index, '--audit-stream', '--json']))
}

function openStreamProcess(args: string[]) {
  const processHandle = spawn(process.execPath, args, { windowsHide: true })
  const lines = createInterface({ input: processHandle.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
  let stderr = ''
  processHandle.stderr.setEncoding('utf8').on('data', data => { stderr += data })
  const done = new Promise<number | null>((resolve, reject) => {
    processHandle.on('error', reject)
    processHandle.on('close', resolve)
  })
  const finish = async () => {
    const exit = await done
    expect(stderr).toBe('')
    expect((await lines.next()).done).toBe(true)
    return exit
  }
  const sendRaw = async (body: string) => {
    processHandle.stdin.write(body + '\n')
    const next = await lines.next()
    expect(next.done, stderr).toBe(false)
    return next.value! + '\n'
  }
  return {
    sendRaw,
    async next() {
      const next = await lines.next()
      expect(next.done, stderr).toBe(false)
      return JSON.parse(next.value!)
    },
    async send(body: string) { return JSON.parse(await sendRaw(body)) },
    writePartial(body: string) { processHandle.stdin.write(body) },
    finish,
    async end() {
      processHandle.stdin.end()
      return finish()
    },
    kill() { processHandle.kill() },
  }
}

it('retires quietly between completed requests and fails an unfinished frame at the idle boundary', async () => {
  const f = await fixture()
  const script = `
    import { runAuditStream } from './src/commands/runAuditStream.ts';
    import { createSourceAuditFrameReader } from './src/lookup/readSourceAuditEvidence.ts';
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) =>
      schedule(callback, delay === 60_000 ? 500 : delay, ...args);
    await runAuditStream('lookup', createSourceAuditFrameReader(process.argv[1]), () => () => ({ value: 'ok' }));
  `
  const start = () => openStreamProcess(['--import', 'tsx', '--input-type=module', '--eval', script, f.index])
  const idle = start()
  try {
    expect(await idle.send(frame('completed', inventory))).toMatchObject({
      requestId: 'completed', status: 'complete',
    })
    expect(await idle.finish()).toBe(0)
  } finally { idle.kill() }

  const partial = start()
  try {
    expect(await partial.send(frame('before-partial', inventory))).toMatchObject({
      requestId: 'before-partial', status: 'complete',
    })
    partial.writePartial('{"schemaVersion":"1.0.0"')
    expect(await partial.next()).toEqual({
      schemaVersion: '1.0.0', requestId: null, status: 'incomplete',
      error: { code: 'AUDIT_STREAM_TIMEOUT', fatal: true },
    })
    expect(await partial.finish()).toBe(2)
  } finally { partial.kill() }
}, 15_000)

it('budgets the actual UTF-8 frame and recovers from ordinary output overflow', async () => {
  const f = await fixture()
  const { snapshotId, selectionFingerprint } = readSourceAuditEvidence(f.index).source
  // Use the real authenticated stream dispatcher with a deterministic item reader at the byte boundary.
  const script = `
    import { runAuditStream } from './src/commands/runAuditStream.ts';
    import { createSourceAuditFrameReader } from './src/lookup/readSourceAuditEvidence.ts';
    import { AUDIT_BATCH_MAX_OUTPUT } from './src/lookup/readAuditBatch.ts';
    await runAuditStream('lookup', createSourceAuditFrameReader(process.argv[1]), () => (_artifact, item) => {
      if (item.id === 'ordinary-overflow') return { text: 'é'.repeat(AUDIT_BATCH_MAX_OUTPUT / 2) };
      return { text: ${JSON.stringify('é 🧪 "quoted" \\ path\n')},
        destinationDomainProof: { text: 'x'.repeat(Number(item.factId)) } };
    });
  `
  const lookup = openStreamProcess(['--import', 'tsx', '--input-type=module', '--eval', script, f.index])
  const request = (size: number) => [{ id: 'domain', selector: 'audit-import-domain', factId: String(size), destinationDomainProof: true }]
  try {
    const first = await lookup.sendRaw(frame('normal', request(0)))
    expect(JSON.parse(first).batch.results[0].response.destinationDomainProof).toEqual({ text: '' })
    expect(Buffer.byteLength(first)).toBeGreaterThan(first.length)
    // This supplement would take the stream frame one byte over the cap, although its bare batch fits.
    const oversized = frame('budget', request(AUDIT_BATCH_MAX_OUTPUT - Buffer.byteLength(first) + 1))
    const fallback = await lookup.sendRaw(oversized)
    const body = JSON.parse(fallback)
    expect(Buffer.byteLength(fallback)).toBeLessThanOrEqual(AUDIT_BATCH_MAX_OUTPUT)
    expect(body).toMatchObject({ requestId: 'budget', status: 'complete', batch: {
      snapshotId, selectionFingerprint,
      inputSha256: createHash('sha256').update(oversized).digest('hex'), complete: true, requestedCount: 1, returnedCount: 1,
    } })
    expect(body.batch.results).toEqual([
      { id: 'domain', selector: 'audit-import-domain', status: 'ok', response: { text: 'é 🧪 "quoted" \\ path\n' } },
    ])
    const failed = await lookup.send(frame('actual-overflow', [{ id: 'ordinary-overflow', selector: 'audit-files' }]))
    expect(failed).toEqual({ schemaVersion: '1.0.0', requestId: 'actual-overflow', status: 'incomplete',
      error: { code: 'AUDIT_BATCH_OUTPUT_LIMIT', fatal: false } })
    expect((await lookup.send(frame('recover', request(1)))).batch.results[0].response.destinationDomainProof).toEqual({ text: 'x' })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
})

it('correlates a dependent frame and preserves the standalone batch item', async () => {
  const f = await fixture()
  const lookup = open(f.index)
  try {
    const first = await lookup.send(frame('first', inventory))
    const file = first.batch.results[0].response.files[0].path
    const raw = frame('second', [fact(file)])
    const next = await lookup.send(raw)
    expect(next).toMatchObject({
      schemaVersion: '1.0.0', requestId: 'second', status: 'complete',
      batch: { inputSha256: createHash('sha256').update(raw).digest('hex'), complete: true },
    })
    const single = spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--audit-file', file, '--json']),
      { encoding: 'utf8', windowsHide: true })
    expect(single.status, single.stderr).toBe(0)
    expect(next.batch.results).toEqual([{ id: file, selector: 'audit-file', status: 'ok', response: JSON.parse(single.stdout) }])
    expect(await lookup.end()).toBe(0)
  } finally { lookup.kill() }
}, 30_000)

it('matches negotiated destination lookup across sequential frames and withdraws stale alternatives', async () => {
  const f = await fixture('declare const choose: boolean; import(choose ? "./b.ts" : "./c.ts");\n')
  const artifact = readSourceAuditEvidence(f.index)
  const factId = artifact.files.find(file => file.path === 'src/a.ts')!.facts.find(fact => fact.kind === 'dynamic-import-expression')!.id
  const selector = 'audit-import-domain'
  const item = { id: 'domain', selector, factId, destinationDomainProof: true }
  const direct = () => spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--audit-import-domain',
    factId, '--destination-domain-proof', '--json']), { encoding: 'utf8', windowsHide: true })
  const lookup = open(f.index)
  try {
    const before = direct()
    expect(before.status, before.stderr).toBe(0)
    const response = JSON.parse(before.stdout)
    expect(response.destinationDomainProof.selectedTargetUpperBound).toEqual(['src/b.ts'])
    expect((await lookup.send(frame('before', [item]))).batch.results).toEqual([{ id: 'domain', selector, status: 'ok', response }])
    fs.writeFileSync(join(f.target, 'src/b.ts'), 'export const other = "changed";')
    const after = direct()
    expect(after.status, after.stderr).toBe(0)
    const staleDestination = JSON.parse(after.stdout)
    expect(staleDestination.destinationDomainProof).toMatchObject({ selectedTargetUpperBound: null, alternatives: [
      { selectedSourceWitnesses: [] }, { selectedTargetUpperBound: [] },
    ] })
    expect((await lookup.send(frame('changed-target', [item]))).batch.results).toEqual([
      { id: 'domain', selector, status: 'ok', response: staleDestination },
    ])
    fs.appendFileSync(f.source, '// changed origin')
    const stale = await lookup.send(frame('changed-origin', [item]))
    expect(stale.batch.results[0]).toMatchObject({ status: 'error', error: { code: 'STALE_SOURCE_EVIDENCE' } })
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

it('keeps a changed origin and its successful-looking sibling inside an incomplete response', async () => {
  const f = await fixture()
  const lookup = open(f.index)
  try {
    expect((await lookup.send(frame('before', [fact('src/a.ts')]))).status).toBe('complete')
    fs.writeFileSync(f.source, 'export const probe = "no"\n')
    const after = await lookup.send(frame('after', [fact('src/a.ts'), fact('src/b.ts')]))
    expect(after).toMatchObject({ status: 'incomplete', batch: { complete: false } })
    expect(after.batch.results[0]).toMatchObject({ status: 'error', error: { code: 'STALE_SOURCE_EVIDENCE' } })
    expect(after.batch.results[0]).not.toHaveProperty('response')
    expect((await lookup.send(frame('independent', [fact('src/b.ts')]))).status).toBe('complete')
    expect(await lookup.end()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)

it.each(['manifest.json', 'source-audit-evidence.json', 'symbol-index.json'])(
  'fails closed on a same-byte replacement of %s between frames', async file => {
    const f = await fixture()
    const source = open(f.index, 'source')
    const range = [{ id: 'range', selector: 'line-range', path: 'src/a.ts', start: 1, end: 1 }]
    try {
      expect((await source.send(frame('before', range))).status).toBe('complete')
      const artifact = join(f.index, file)
      fs.renameSync(artifact, join(f.root, 'removed'))
      fs.copyFileSync(join(f.root, 'removed'), artifact)
      expect(await source.send(frame('after', range))).toEqual({
        schemaVersion: '1.0.0', requestId: 'after', status: 'incomplete',
        error: { code: 'AUDIT_EVIDENCE_INVALID', fatal: true },
      })
      expect(await source.end()).toBe(2)
    } finally { source.kill() }
  }, 30_000,
)

it('rejects oversized and truncated input and refuses incompatible selectors', async () => {
  const f = await fixture()
  const run = (input: string, extra: string[] = []) => spawnSync(process.execPath,
    cliArgs(['lookup', '--index', f.index, '--audit-stream', '--json', ...extra]), {
      encoding: 'utf8', windowsHide: true, input, timeout: 20_000,
    })
  const oversized = run('x'.repeat(65_537))
  expect(oversized.status).toBe(2)
  expect(JSON.parse(oversized.stdout)).toMatchObject({ status: 'incomplete', error: { code: 'AUDIT_STREAM_INPUT_LIMIT', fatal: true } })
  const truncated = run(frame('eof', inventory))
  expect(truncated.status).toBe(2)
  expect(JSON.parse(truncated.stdout)).toMatchObject({ error: { code: 'AUDIT_STREAM_TRUNCATED_FRAME' } })
  const conflict = run('', ['--audit-files'])
  expect(conflict.status).toBe(2)
  expect(conflict.stdout).toBe('')
  expect(conflict.stderr).toMatch(/^INVALID_AUDIT_STREAM_SELECTOR:/)
}, 30_000)

it('rejects duplicate frame IDs even when pipelined', async () => {
  const f = await fixture()
  const input = frame('repeat', inventory) + '\n'
  const result = spawnSync(process.execPath, cliArgs(['lookup', '--index', f.index, '--audit-stream', '--json']), {
    encoding: 'utf8', windowsHide: true, input: input + input + frame('late', inventory) + '\n', timeout: 20_000,
  })
  expect(result.status, result.stderr).toBe(2)
  const responses = result.stdout.trimEnd().split('\n').map(line => JSON.parse(line))
  expect(responses).toHaveLength(2)
  expect(responses[0]).toMatchObject({ requestId: 'repeat', status: 'complete' })
  expect(responses[1]).toMatchObject({ requestId: 'repeat', status: 'incomplete', error: { code: 'AUDIT_STREAM_DUPLICATE_REQUEST_ID', fatal: true } })
}, 30_000)

it('rejects the first frame beyond the session frame limit', async () => {
  const f = await fixture()
  const script = `
    import { runAuditStream } from './src/commands/runAuditStream.ts';
    import { createSourceAuditFrameReader } from './src/lookup/readSourceAuditEvidence.ts';
    const authenticated = createSourceAuditFrameReader(process.argv[1])();
    await runAuditStream('lookup', () => authenticated, () => () => ({ value: 'ok' }));
  `
  const lookup = openStreamProcess(['--import', 'tsx', '--input-type=module', '--eval', script, f.index])
  try {
    for (let n = 1; n <= 8_192; n++) {
      const requestId = String(n)
      const answer = await lookup.send(frame(requestId, inventory))
      expect([answer.requestId, answer.status]).toEqual([requestId, 'complete'])
    }
    expect(await lookup.send(frame('8193', inventory))).toMatchObject({
      requestId: '8193', status: 'incomplete', error: { code: 'AUDIT_STREAM_FRAME_LIMIT', fatal: true },
    })
    expect(await lookup.finish()).toBe(2)
  } finally { lookup.kill() }
}, 30_000)
