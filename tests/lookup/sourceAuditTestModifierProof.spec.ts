import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { getSourceAuditFilePage, readFreshSourceAuditFilePage, readSourceAuditEvidence } from '../../src/lookup/readSourceAuditEvidence.js'
import { resolveAuditImportTargetFromArtifact } from '../../src/lookup/resolveAuditImportTarget.js'
import { validateSourceAuditEvidence, validateSourceAuditFilePage } from '../../src/symbol-index/validateAuditEvidence.js'

const direct = 'import { test } from "@playwright/test";\n'
const base = 'import { test as base } from "@playwright/test";\n'
const wrapper = base + 'export const test = base.extend({});\n'
const hook = direct + 'test.beforeEach(() => {\n  test.skip(flag, "guard");\n});\ntest("title", () => {\n  test.only("focus", () => {});\n});\n'
const imported = 'import { test } from "./support/fixture";\ntest.skip(flag, "guard");\n'
const local = base + 'const test = base.extend({});\ntest.only("focus", () => {});\n'
const noisy = direct + 'it.skip("legacy");\n' + 'it(dynamicTitle, () => {});\n'.repeat(32) + 'test.skip(flag, "condition");\n'
const supportedNames = ['vitest', '@jest/globals', 'node:test']
const legacySources = Object.fromEntries(supportedNames.map((module, index) => [
  `src/legacy-${index}.ts`, direct + `import { it } from "${module}";\nit.skip("legacy");\ntest.only();\n`,
]))
const wrappedChain = base + 'const isolated = base.extend({});\nexport { isolated as wrapped };\n'
const barrelChain = 'export { wrapped as runner } from "./root.fixture";\n'
const downstream = 'import { runner as fromBarrel } from "./barrel";\n'
const fileBudgetFixtures = Array.from({ length: 64 }, (_, i) => ({
  path: 'src/chains/budget/fixture-' + i + '.ts',
  source: 'import { test } from "@playwright/test";\nexport { test as wrapped };\n',
  import: 'import { wrapped as runner' + i + ' } from "./fixture-' + i + '";\n',
  call: 'runner' + i + '.skip();\n',
}))
const chainSources = {
  'src/chains/renamed.ts': base + 'base.skip(flag);\n',
  'src/chains/long.ts': base + 'const one = base.extend({});\nconst two = one.extend({});\nconst three = two.extend({});\nthree.only();\n',
  'src/chains/root.fixture.ts': wrappedChain,
  'src/chains/barrel.ts': barrelChain,
  'src/chains/local-export.ts': 'import { wrapped as runner } from "./root.fixture";\nrunner.skip();\n',
  'src/chains/mixed.ts': direct + downstream + 'const isolated = fromBarrel.extend({});\nisolated.skip(flag);\ntest.only();\nisolated.only();\n',
  'src/chains/cycle-a.ts': 'export { runner } from "./cycle-b";\n',
  'src/chains/cycle-b.ts': 'export { runner } from "./cycle-a";\n',
  'src/chains/cycle.ts': 'import { runner } from "./cycle-a";\nrunner.skip();\n',
  'src/chains/wildcard.ts': 'export * from "./root.fixture";\n',
  'src/chains/use-wildcard.ts': 'import { wrapped as runner } from "./wildcard";\nrunner.only();\n',
  'src/chains/type-export.ts': wrappedChain.replace('export {', 'export type {'),
  'src/chains/use-type-export.ts': 'import { wrapped as runner } from "./type-export";\nrunner.only();\n',
  'src/chains/ambiguous-export.ts': wrappedChain + 'export { base as wrapped };\n',
  'src/chains/use-ambiguous-export.ts': 'import { wrapped as runner } from "./ambiguous-export";\nrunner.only();\n',
  'src/chains/mutated-middle.ts': base + 'const one = base.extend({});\nconst two = one.extend({});\none.only = replacement;\ntwo.skip();\n',
  'src/chains/passed.ts': base + 'unqualified(base);\nbase.only();\n',
  'src/chains/unknown-member.ts': base + 'base[dynamicMethod]();\nbase.only();\n',
  'src/chains/tagged.ts': base + 'const runner = base.extend({});\nrunner.skip`guard`;\n',
  'src/chains/mutated-import-alias.ts': 'import { wrapped as runner, wrapped as alias } from "./root.fixture";\nalias.skip = other;\nrunner.skip();\n',
  'src/chains/text.ts': base + '// base.skip()\nconst text = "base.only()";\n',
  'src/chains/bounded.ts': base + Array.from({ length: 33 }, (_, i) =>
    'const runner' + i + ' = ' + (i === 0 ? 'base' : 'runner' + (i - 1)) + '.extend({});\n').join('') + 'runner31.skip();\nrunner32.only();\n',
  'src/chains/budget/use.ts': fileBudgetFixtures.map(file => file.import).join('') + fileBudgetFixtures.map(file => file.call).join(''),
  'src/chains/paged.ts': 'export const extra0 = 0;\n' +
    Array.from({ length: 128 }, (_, i) => 'const filler' + i + ' = 0;\n').join('') + wrappedChain,
  'src/chains/use-paged.ts': 'import { wrapped as runner } from "./paged";\nrunner.skip();\n',
  'src/chains/configured/tsconfig.json': '{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","paths":{"@fixture":["../preferred.fixture","../root.fixture"]}}}',
  'src/chains/configured/use.ts': 'import { wrapped as runner } from "@fixture";\nrunner.only();\n',
  'src/chains/shadowed/tsconfig.json': '{"compilerOptions":{"baseUrl":".","paths":{"@playwright/test":["./redirect"]}}}',
  'src/chains/shadowed/redirect.ts': 'export const test = { skip() {} };',
  'src/chains/shadowed/use.ts': base + 'base.skip();\n',
  'src/chains/node/tsconfig.json': '{"compilerOptions":{"module":"nodenext"}}',
  'src/chains/node/package.json': '{"type":"module"}',
  'src/chains/node/fixture.ts': wrappedChain,
  'src/chains/node/explicit.ts': 'import { wrapped as runner } from "./fixture.js";\nrunner.only();\n',
  'src/chains/node/extensionless.ts': 'import { wrapped as runner } from "./fixture";\nrunner.only();\n',
}
const files = {
  'src/direct.spec.ts': hook,
  'src/direct.js': direct + 'test.only();\n',
  'src/local.ts': local,
  'src/wrapped.ts': 'import { helper } from "./support/helper";\n' + imported,
  'src/support/fixture.ts': wrapper,
  'src/support/helper.ts': 'export const helper = true\n',
  'src/support/unexported.ts': local,
  'src/support/reexport.ts': 'export { test } from "./fixture";\n',
  'src/support/recursive.ts': 'import { test as base } from "./fixture";\nexport const test = base.extend({});\n',
  'src/support/factory.ts': base + 'export const test = makeRunner(base);\n',
  'src/support/replaced.ts': wrapper + 'Object.assign(test, { skip: another });\n',
  'src/support/altered-base.ts': 'import { test as base } from "@playwright/test";\nbase.extend = factory;\nexport const test = base.extend({});\n',
  'src/support/dual.ts': wrapper,
  'src/support/dual.js': wrapper,
  'src/unexported.ts': imported.replace('support/fixture','support/unexported'),
  'src/reexport.ts': imported.replace('support/fixture','support/reexport'),
  'src/recursive.ts': imported.replace('support/fixture','support/recursive'),
  'src/factory.ts': imported.replace('support/fixture','support/factory'),
  'src/replaced-wrapper.ts': imported.replace('support/fixture','support/replaced'),
  'src/altered-base-wrapper.ts': imported.replace('support/fixture','support/altered-base'),
  'src/missing.ts': imported.replace('support/fixture','support/missing'),
  'src/ambiguous.ts': imported.replace('support/fixture','support/dual'),
  'src/outside.ts': imported.replace('./support/fixture','../outside/fixture'),
  'outside/fixture.ts': wrapper,
  'src/wrong-import.ts': imported.replace('{ test }','{ helper as test }'),
  'src/type-only.ts': direct.replace('import {','import type {') + 'test.skip();\n',
  'src/specifier-type-only.ts': direct.replace('{ test }','{ type test }') + 'test.skip();\n',
  'src/unrelated.ts': 'const base = { extend: value => value };\nconst test = base.extend({});\ntest.skip();\n',
  'src/using.ts': base + 'await using test = base.extend({});\ntest.skip();\n',
  'src/shadow.ts': direct + 'function f(test: unknown) { test.skip(); }\ntest.only();\n',
  'src/competing.ts': direct + 'const test = candidate;\ntest.skip();\n',
  'src/competing-namespace.ts': direct + 'namespace test { export const skip = replacement; }\ntest.skip();\n',
  'src/competing-var.ts': direct + 'if (guard) { var test = replacement; }\ntest.only();\n',
  'src/mutate.ts': direct + 'test.skip = replacement;\ntest.skip();\n',
  'src/reassign.ts': direct + 'test = replacement;\ntest.only();\n',
  'src/escape.ts': direct + 'const alias = test;\nalias.skip();\ntest.only();\n',
  'src/shorthand-escape.ts': direct + 'const capture = { test };\ntest.skip();\n',
  'src/alias-mutation.ts': direct + 'import { test as alias } from "@playwright/test";\nalias.skip = replacement;\ntest.skip();\n',
  'src/partial.ts': direct + 'test.only();\ntest["skip"](flag);\ntest.skip?.(flag);\ntest?.only();\ntest.describe.only("nested", () => {});\ntest.skip().only();\n',
  'src/unqualified-legacy.ts': direct + 'const it = unknownRunner;\nit.skip();\ntest.only();\n',
  'src/mutated-legacy.ts': direct + 'it.skip = replacement;\nit.skip();\ntest.only();\n',
  'src/conventional.ts': direct + 'it.skip("legacy");\ndescribe.only("legacy");\ntest.skip(flag);\n',
  'src/no-runtime.ts': base + 'const test = base.extend({ x: () => { throw new Error("fixture ran"); } });\nthrow new Error("module ran");\ntest.only("never runs", () => { throw new Error("test ran"); });\n',
  'src/uncertain-import.ts': direct + 'const target = getValue();\nvoid import(target);\ntest.skip(flag);\n',
  'src/recovery.ts': direct + 'test.skip(\n',
  'src/foreign.py': 'print("test.skip()")\n',
  'src/budget.ts': direct + 'test.only();\n'.repeat(1025),
  'src/noisy.spec.ts': noisy,
  'src/noisy-unsupported.spec.ts': noisy + 'test.skip?.(flag);\n',
  'src/bundler/tsconfig.json': '{"compilerOptions":{"module":"esnext","moduleResolution":"bundler"}}\n',
  'src/bundler/fixture.ts': wrapper,
  'src/bundler/wrapped.ts': imported.replace('./support/fixture', './fixture'),
  'src/bundler/invalid.ts': imported.replace('./support/fixture', './unexported'),
  'src/bundler/unexported.ts': local,
  ...legacySources,
  ...chainSources,
  ...Object.fromEntries(fileBudgetFixtures.map(file => [file.path, file.source])),
}

let root: string
let index: string
let artifact: ReturnType<typeof readSourceAuditEvidence>
let artifactBytes: Buffer
let manifestBytes: Buffer
const sha = (content: string) => createHash('sha256').update(content).digest('hex')
const span = (path: string, line: number, startColumn: number, endColumn: number) => ({
  path, startLine: line, startColumn, endLine: line, endColumn,
})
const write = (path: string, body: string) => {
  const destination = join(root, path)
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, body)
}
const page = (path: string, position = 0, current = artifact, negotiate = true) =>
  readFreshSourceAuditFilePage(current, path, position, resolveAuditImportTargetFromArtifact, negotiate ? true : undefined)
const get = (path: string) => page(path).testModifierProof
const chainPage = (path: string, resolve = resolveAuditImportTargetFromArtifact) =>
  readFreshSourceAuditFilePage(artifact, path, 0, resolve, undefined, undefined, true)
const chain = (path: string) => chainPage(path).testModifierChainProof!

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'kit-a4-'))
  index = join(root, 'i')
  for (const [path, text] of Object.entries(files)) write(path, text)
  await runIndexCommand({ root, src: ['src'], out: index, sourceAuditSchema: '1.2.0' })
  artifact = readSourceAuditEvidence(index)
  artifactBytes = readFileSync(join(index, 'source-audit-evidence.json'))
  manifestBytes = readFileSync(join(index, 'manifest.json'))
})

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

it('qualifies direct and renamed runners and bounded local chains with exact spans', () => {
  const path = 'src/chains/renamed.ts'
  expect(chain(path)).toMatchObject({
    coverage: 'complete', participatingFiles: [{ path, contentSha256: sha(chainSources[path]), sizeBytes: chainSources[path].length }],
    chains: [{ chainIndex: 0, root: { binding: { name: 'base', span: span(path, 1, 17, 21) }, importedName: 'test' }, transitions: [] }],
    observations: [{ modifier: 'skip', calleeSpan: span(path, 2, 0, 9), callSpan: span(path, 2, 0, 15), chainIndex: 0 }],
  })
  expect(chain('src/direct.spec.ts').observations).toHaveLength(2)
  expect(chain('src/local.ts').chains[0]?.transitions.map(item => item.kind)).toEqual(['extend'])
  const long = chain('src/chains/long.ts')
  expect(long.coverage).toBe('complete')
  expect(long.chains[0]?.transitions.map(item => [item.kind, item.fromBinding.name, item.toBinding.name])).toEqual([
    ['extend', 'base', 'one'], ['extend', 'one', 'two'], ['extend', 'two', 'three'],
  ])
  expect(long.chains[0]?.transitions[1]).toMatchObject({
    initializerSpan: span('src/chains/long.ts', 3, 12, 26),
    receiverSpan: span('src/chains/long.ts', 3, 12, 15),
  })
  expect(chain('src/no-runtime.ts').observations).toHaveLength(1)
})

it('authenticates renamed wrapper and barrel transitions, mixed runners, and ordinary proof parity', () => {
  const path = 'src/chains/mixed.ts'
  const { testModifierChainProof: proof, ...ordinaryPage } = chainPage(path)
  expect(ordinaryPage).toEqual(page(path, 0, artifact, false))
  expect(proof?.coverage).toBe('complete')
  expect(proof?.observations.map(site => [site.modifier, site.chainIndex, site.callSpan.startLine])).toEqual([
    ['skip', 0, 4], ['only', 1, 5], ['only', 0, 6],
  ])
  expect(proof?.chains[0]?.transitions.map(item => [item.kind, item.fromBinding.name, item.toBinding.name])).toEqual([
    ['extend', 'base', 'isolated'], ['local-export', 'isolated', 'wrapped'], ['re-export', 'wrapped', 'runner'],
    ['import', 'runner', 'fromBarrel'], ['extend', 'fromBarrel', 'isolated'],
  ])
  expect(proof?.chains[1]?.transitions).toEqual([])
  for (const item of proof!.chains[0]!.transitions) {
    if ('importTargetProof' in item) {
      expect(item.importTargetProof).toEqual(resolveAuditImportTargetFromArtifact(artifact, item.importTargetProof.importFactId))
    }
  }
  expect(chain('src/recursive.ts').chains[0]?.transitions.map(item => item.kind)).toEqual(['extend', 'local-export', 'import', 'extend', 'local-export', 'import'])
  expect(chain('src/reexport.ts').chains[0]?.transitions.map(item => item.kind)).toContain('re-export')
  expect(chain('src/chains/local-export.ts').coverage).toBe('complete')
  expect(chain('src/chains/configured/use.ts').coverage).toBe('complete')
  expect(chain('src/chains/node/explicit.ts').coverage).toBe('complete')
  expect(chain('src/chains/node/extensionless.ts').observations).toEqual([])
  expect(chain('src/chains/shadowed/use.ts').observations).toEqual([])
})

it('retains partial coverage for unsupported bindings and keeps independently qualified sites', () => {
  const negatives = [
    'wrong-import', 'type-only', 'specifier-type-only', 'unrelated', 'using', 'competing', 'mutate', 'reassign',
    'escape', 'shorthand-escape', 'factory', 'altered-base-wrapper', 'replaced-wrapper', 'missing', 'outside', 'ambiguous',
    'chains/use-wildcard', 'chains/use-type-export', 'chains/use-ambiguous-export', 'chains/mutated-middle', 'chains/passed',
    'alias-mutation', 'chains/mutated-import-alias', 'chains/unknown-member',
  ]
  for (const name of negatives) {
    expect(chain('src/' + name + '.ts'), name).toMatchObject({ coverage: 'partial', observations: [], chains: [] })
  }
  expect(chain('src/chains/cycle.ts')).toMatchObject({ coverage: 'partial', observations: [], reasonCodes: ['RUNNER_BINDING_CYCLE'] })
  const bounded = chain('src/chains/bounded.ts')
  expect(bounded).toMatchObject({ coverage: 'partial', reasonCodes: ['PROOF_BUDGET_EXCEEDED'],
    observations: [{ modifier: 'skip', chainIndex: 0 }] })
  expect(bounded.chains[0]?.transitions).toHaveLength(32)
  expect(chain('src/chains/text.ts')).toMatchObject({ coverage: 'complete', observations: [] })
  expect(chain('src/chains/tagged.ts')).toMatchObject({ coverage: 'partial', reasonCodes: ['UNSUPPORTED_MODIFIER_FORM'], observations: [] })
  expect(chain('src/foreign.py')).toMatchObject({ coverage: 'unsupported', observations: [] })
  expect(chain('src/shadow.ts')).toMatchObject({ coverage: 'partial', observations: [{ modifier: 'only' }],
    reasonCodes: ['UNQUALIFIED_RUNNER_BINDING'] })
  expect(chain('src/partial.ts').reasonCodes).toContain('UNSUPPORTED_MODIFIER_FORM')
  for (const path of Object.keys(legacySources)) {
    const result = chainPage(path)
    expect(result.testModifierChainProof).toMatchObject({ coverage: 'complete', observations: [{ modifier: 'only' }] })
    expect(result.facts).toEqual(page(path, 0, artifact, false).facts)
  }
})

it('caps the proof-local file domain without truncating any qualified chain', () => {
  const proof = chain('src/chains/budget/use.ts')
  expect(proof).toMatchObject({ coverage: 'partial', reasonCodes: ['PROOF_BUDGET_EXCEEDED'] })
  expect(proof.participatingFiles).toHaveLength(64)
  expect(proof.observations).toHaveLength(63)
  expect(proof.chains.every(item => item.transitions.length === 2)).toBe(true)
})

it('withdraws stale selected bytes, changed configuration, and competing or unsafe candidates independently', () => {
  const path = 'src/chains/mixed.ts'
  const check = () => expect(chain(path)).toMatchObject({ coverage: 'partial', chains: [{ transitions: [] }],
    observations: [{ modifier: 'only' }] })
  for (const file of ['src/chains/barrel.ts', 'src/chains/root.fixture.ts'] as const) {
    try {
      write(file, chainSources[file] + '// changed\n')
      check()
    } finally {
      write(file, chainSources[file])
    }
  }
  const config = 'src/chains/configured/tsconfig.json'
  try {
    write(config, chainSources[config].replace('../root.fixture', '../barrel'))
    expect(chain('src/chains/configured/use.ts').observations).toEqual([])
  } finally {
    write(config, chainSources[config])
  }
  const earlier = 'src/chains/preferred.fixture.ts'
  try {
    write(earlier, wrappedChain)
    expect(chain('src/chains/configured/use.ts')).toMatchObject({ coverage: 'partial', observations: [] })
  } finally {
    rmSync(join(root, earlier), { force: true })
  }
  const candidate = 'src/chains/root.fixture.js'
  const link = join(root, 'src/chains/root.fixture')
  let linked = false
  try {
    write(candidate, wrappedChain)
    check()
    rmSync(join(root, candidate))
    symlinkSync(join(root, 'outside'), link, process.platform === 'win32' ? 'junction' : 'dir')
    linked = true
    check()
  } finally {
    rmSync(join(root, candidate), { force: true })
    if (linked) {
      if (process.platform === 'win32') rmdirSync(link)
      else unlinkSync(link)
    }
  }
  try {
    write(path, chainSources[path] + '// changed origin\n')
    expect(() => chain(path)).toThrow(/STALE_SOURCE_EVIDENCE/)
  } finally {
    write(path, chainSources[path])
  }
  expect(chain(path).coverage).toBe('complete')
})

it('tracks change during freshness recheck while preserving independent chains', () => {
  const path = 'src/chains/mixed.ts'
  const file = 'src/chains/root.fixture.ts'
  let calls = 0
  try {
    const proof = chainPage(path, (current, factId) => {
      if (++calls === 3) write(file, wrappedChain + '// changed during proof\n')
      return resolveAuditImportTargetFromArtifact(current, factId)
    }).testModifierChainProof
    expect(proof).toMatchObject({ coverage: 'partial', reasonCodes: ['REFERENCE_PREMISE_CHANGED'],
      observations: [{ modifier: 'only', chainIndex: 0 }] })
  } finally {
    write(file, wrappedChain)
  }
})

it('checks authenticated facts after page zero and rejects malformed binding chains', () => {
  const rootPath = 'src/chains/paged.ts'
  const valid = chainPage('src/chains/use-paged.ts')
  const rootId = valid.testModifierChainProof!.chains[0]!.root.importFactId
  expect(page(rootPath, 0, artifact, false).facts.some(fact => fact.id === rootId)).toBe(false)
  expect(page(rootPath, 1, artifact, false).facts.some(fact => fact.id === rootId)).toBe(true)
  expect(() => validateSourceAuditFilePage(valid)).not.toThrow()
  expect(() => validateSourceAuditFilePage(valid, artifact)).not.toThrow()
  const withForgery = (mutate: (proof: NonNullable<typeof valid.testModifierChainProof>) => void) => {
    const forged = JSON.parse(JSON.stringify(valid)) as typeof valid
    mutate(forged.testModifierChainProof!)
    expect(() => validateSourceAuditFilePage(forged, artifact)).toThrow(/INVALID_SOURCE_AUDIT_EVIDENCE/)
  }
  withForgery(proof => { proof.selectionFingerprint = sha('other selection') })
  withForgery(proof => { proof.participatingFiles[0]!.contentSha256 = sha('other bytes') })
  withForgery(proof => { proof.chains[0]!.root.importFactId = rootId.replace(/0$/, '9') })
  withForgery(proof => { proof.chains[0]!.transitions[0]!.fromBinding.name = 'forged' })
  withForgery(proof => { proof.chains[0]!.transitions[0]!.toBinding = proof.chains[0]!.root.binding })
  withForgery(proof => { proof.observations[0]!.callSpan.endLine = 99999 })
  withForgery(proof => { proof.observations[0]!.chainIndex = 7 })
  withForgery(proof => { proof.observations.push(proof.observations[0]!) })
  withForgery(proof => { proof.reasonCodes = ['UNRESOLVED_BINDING_USE'] })
})

it('returns the exact direct proof and keeps legacy pages, facts and title uncertainty', () => {
  const path = 'src/direct.spec.ts'
  const result = page(path)
  const { testModifierProof, ...legacy } = result
  expect(legacy).toEqual(getSourceAuditFilePage(artifact, path, 0))
  expect(page(path, 0, artifact, false)).toEqual(legacy)
  expect(result.file?.capabilities).toMatchObject({ 'direct-test-modifiers': 'partial', 'test-observations': 'partial' })
  expect(result.facts.map(fact => fact.observationKind)).toContain('test-modifier-skip')
  expect(testModifierProof).toEqual({
    schemaVersion: '1.0.0', profile: 'js-ts-playwright-direct-extended-modifiers-v1',
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: sha(JSON.stringify(Object.keys(files).filter(file => file.startsWith('src/')).sort())),
    originFile: path, originContentSha256: sha(hook), coverage: 'complete',
    runnerBinding: {
      kind: 'direct-playwright', localName: 'test', bindingSpan: span(path, 1, 9, 13),
      baseLocalName: 'test', baseImportSpan: span(path, 1, 9, 13), extensionSpan: null, wrapper: null,
    },
    observations: [
      { modifier: 'skip', calleeSpan: span(path, 3, 2, 11), callSpan: span(path, 3, 2, 26) },
      { modifier: 'only', calleeSpan: span(path, 6, 2, 11), callSpan: span(path, 6, 2, 30) },
    ],
    reasonCodes: [],
  })
  expect(get('src/direct.js')).toMatchObject({ coverage: 'complete', observations: [{ modifier: 'only' }] })
})

it('qualifies the local declaration and actual aliased base without executing source', () => {
  const path = 'src/local.ts'
  expect(get(path)).toMatchObject({
    originContentSha256: sha(local), coverage: 'complete', reasonCodes: [],
    observations: [{ modifier: 'only', calleeSpan: span(path, 3, 0, 9), callSpan: span(path, 3, 0, 28) }],
  })
  expect(get(path)?.runnerBinding).toEqual({
    kind: 'local-extended-playwright', localName: 'test', bindingSpan: span(path, 2, 6, 28),
    baseLocalName: 'base', baseImportSpan: span(path, 1, 9, 21),
    extensionSpan: span(path, 2, 13, 28), wrapper: null,
  })
  expect(get('src/no-runtime.ts')).toMatchObject({ coverage: 'complete', observations: [{ modifier: 'only' }] })
})

it('embeds the exact existing A2 ordinary proof for the immediate extensionless wrapper', () => {
  const path = 'src/wrapped.ts'
  const fixture = 'src/support/fixture.ts'
  const result = page(path)
  const fact = result.facts.find(item => item.kind === 'import' && item.sourceSpecifier === './support/fixture')!
  const embedded = result.testModifierProof?.runnerBinding.wrapper?.importTargetProof
  expect(result.testModifierProof).toMatchObject({
    coverage: 'complete', reasonCodes: [],
    observations: [{ modifier: 'skip', calleeSpan: span(path, 3, 0, 9), callSpan: span(path, 3, 0, 24) }],
  })
  expect(result.testModifierProof?.runnerBinding).toEqual({
    kind: 'imported-extended-playwright', localName: 'test', bindingSpan: span(path, 2, 9, 13),
    baseLocalName: 'base', baseImportSpan: span(fixture, 1, 9, 21), extensionSpan: span(fixture, 2, 20, 35),
    wrapper: { path: fixture, contentSha256: sha(wrapper), exportBindingSpan: span(fixture, 2, 13, 35), importTargetProof: embedded },
  })
  expect(embedded).toEqual(resolveAuditImportTargetFromArtifact(artifact, fact.id))
  const suffixes = ['cjs', 'cts', 'js', 'jsx', 'mjs', 'mts', 'ts', 'tsx']
  const candidates = suffixes.flatMap(ext => [`src/support/fixture.${ext}`, `src/support/fixture/index.${ext}`]).sort()
  expect(embedded).toMatchObject({
    originFile: path, importFactId: 'audit-fact:src%2Fwrapped.ts#import#2#0#0', sourceSpecifier: './support/fixture',
    sourceReferenceProof: {
      schemaVersion: '1.0.0', profile: 'js-ts-selected-source-reference-v1', candidateEnumerationComplete: true,
      candidateDomain: candidates, qualifiedReference: {
        targetPath: fixture, targetContentSha256: sha(wrapper), referenceKind: 'selected-source-reference',
      },
      premiseRefs: expect.arrayContaining([
        { role: 'candidate', path: fixture, state: 'file', contentSha256: sha(wrapper) },
        { role: 'candidate', path: 'src/support/fixture.js', state: 'absent', contentSha256: null },
        { role: 'config', path: 'tsconfig.json', state: 'absent', contentSha256: null },
      ]),
    },
  })
})

it('requires import fact correspondence even if a different import can resolve', () => {
  const current = structuredClone(artifact)
  const origin = current.files.find(file => file.path === 'src/wrapped.ts')!
  const fixture = origin.facts.find(fact => fact.kind === 'import' && fact.sourceSpecifier === './support/fixture')!
  fixture.importedNames = ['helper']
  expect(page(origin.path, 0, current).testModifierProof).toBeUndefined()
})

it.each([
  'unexported', 'reexport', 'recursive', 'factory', 'replaced-wrapper', 'altered-base-wrapper', 'missing',
  'ambiguous', 'outside', 'wrong-import', 'type-only', 'specifier-type-only', 'unrelated', 'competing',
  'competing-namespace', 'competing-var', 'using', 'recovery',
])('omits unqualified provenance for %s', name => {
  expect(get(`src/${name}.ts`)).toBeUndefined()
})

it.each(['mutate', 'reassign', 'escape', 'shorthand-escape', 'alias-mutation'])('fails closed on a runner write or escape in %s', name => {
  expect(get(`src/${name}.ts`)).toMatchObject({
    coverage: 'partial', reasonCodes: ['UNRESOLVED_BINDING_USE'], observations: [],
  })
})

it('keeps independent positives under unsupported forms and other unresolved runner sites', () => {
  const cases = [
    ['src/partial.ts', 'UNSUPPORTED_MODIFIER_FORM', 2],
    ['src/unqualified-legacy.ts', 'UNQUALIFIED_RUNNER_BINDING', 4],
    ['src/shadow.ts', 'UNQUALIFIED_RUNNER_BINDING', 3],
    ['src/mutated-legacy.ts', 'UNRESOLVED_BINDING_USE', 4],
  ] as const
  for (const [path, reason, line] of cases) {
    expect(get(path)).toMatchObject({
      coverage: 'partial', reasonCodes: [reason],
      observations: [{ modifier: 'only', calleeSpan: span(path, line, 0, 9), callSpan: span(path, line, 0, 11) }],
    })
  }
})

it('retains legacy observations and does not conflate other capabilities with modifier closure', () => {
  for (const path of [...Object.keys(legacySources), 'src/conventional.ts']) {
    const result = page(path)
    expect(result.testModifierProof?.coverage).toBe('complete')
    expect(result.testModifierProof?.observations).toHaveLength(1)
    expect(result.facts).toEqual(getSourceAuditFilePage(artifact, path, 0).facts)
    expect(result.facts).toContainEqual(expect.objectContaining({ name: 'it', observationKind: 'test-modifier-skip' }))
  }
  expect(get('src/uncertain-import.ts')).toMatchObject({ coverage: 'complete', observations: [{ modifier: 'skip' }] })
})

it('uses independent modifier closure when title diagnostics reach the shared cap', () => {
  const path = 'src/noisy.spec.ts'
  const result = page(path)
  const record = artifact.files.find(file => file.path === path)!
  expect(record.diagnostics).toContainEqual(expect.objectContaining({ code: 'diagnostics-truncated' }))
  expect(record.diagnostics).toContainEqual(expect.objectContaining({ code: 'dynamic-test-title' }))
  expect(result.testModifierProof).toMatchObject({
    coverage: 'complete', reasonCodes: [],
    observations: [{ modifier: 'skip', calleeSpan: span(path, 35, 0, 9), callSpan: span(path, 35, 0, 28) }],
  })
  const unsupported = 'src/noisy-unsupported.spec.ts'
  expect(artifact.files.find(file => file.path === unsupported)?.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'diagnostics-truncated' }),
  )
  expect(get(unsupported)).toMatchObject({
    coverage: 'partial', reasonCodes: ['UNSUPPORTED_MODIFIER_FORM'],
    observations: [{ modifier: 'skip', calleeSpan: span(unsupported, 35, 0, 9) }],
  })

  // Model a dropped legacy modifier whose diagnostic was beyond the cap.
  const missing = structuredClone(artifact)
  const legacyRecord = missing.files.find(file => file.path === path)!
  legacyRecord.facts = legacyRecord.facts.filter(fact => fact.observationKind !== 'test-modifier-skip' || fact.name !== 'it')
  expect(legacyRecord.facts).toHaveLength(record.facts.length - 1)
  expect(page(path, 0, missing).testModifierProof).toMatchObject({
    coverage: 'partial', reasonCodes: ['INCOMPLETE_SOURCE_ANALYSIS'],
    observations: result.testModifierProof?.observations,
  })
})

it('qualifies an imported wrapper using the embedded Bundler reference and keeps negotiation explicit', () => {
  const path = 'src/bundler/wrapped.ts'
  const config = 'src/bundler/tsconfig.json'
  expect(page(path, 0, artifact, false)).not.toHaveProperty('testModifierProof')
  expect(get(path)).toMatchObject({
    coverage: 'complete', reasonCodes: [],
    runnerBinding: {
      kind: 'imported-extended-playwright', wrapper: {
        path: 'src/bundler/fixture.ts', contentSha256: sha(wrapper),
        importTargetProof: { sourceReferenceProof: {
          sourceSpecifier: './fixture', candidateEnumerationComplete: true,
          qualifiedReference: { targetPath: 'src/bundler/fixture.ts', targetContentSha256: sha(wrapper) },
          premiseRefs: expect.arrayContaining([
            { role: 'config', path: config, state: 'file', contentSha256: sha(files[config]) },
          ]),
        } },
      },
    },
    observations: [{ modifier: 'skip', calleeSpan: span(path, 2, 0, 9) }],
  })
  expect(get('src/bundler/invalid.ts')).toBeUndefined()
})

it('checks stale origin, stale wrapper, a new competing file and changed configuration independently', () => {
  const origin = 'src/wrapped.ts'
  const fixture = 'src/support/fixture.ts'
  try {
    write(origin, files[origin] + '\n')
    expect(() => get(origin)).toThrow(/STALE_SOURCE_EVIDENCE/)
  } finally { write(origin, files[origin]) }
  try {
    write(fixture, wrapper + '\n')
    expect(get(origin)).toBeUndefined()
  } finally { write(fixture, wrapper) }
  const competing = 'src/support/fixture.js'
  try {
    write(competing, wrapper)
    expect(get(origin)).toBeUndefined()
  } finally { rmSync(join(root, competing)) }
  try {
    write('tsconfig.json', '{ "extends": "unqualified-config" }\n')
    expect(get(origin)).toBeUndefined()
  } finally { rmSync(join(root, 'tsconfig.json')) }
  expect(get(origin)?.coverage).toBe('complete')
})

it('respects the artifact schema, page position and unsupported language boundaries', async () => {
  const path = 'src/direct.spec.ts'
  const defaultIndex = join(root, 'default')
  await runIndexCommand({ root, src: ['src'], out: defaultIndex })
  const defaultArtifact = readSourceAuditEvidence(defaultIndex)
  const legacy = page(path, 0, defaultArtifact, false)
  expect(legacy.schemaVersion).toBe('1.1.0')
  expect(legacy).not.toHaveProperty('testModifierProof')
  expect(() => page(path, 0, defaultArtifact)).toThrow(/INVALID_TEST_MODIFIER_PROOF_SCHEMA/)
  expect(() => page('src/budget.ts', 1)).toThrow(/INVALID_TEST_MODIFIER_PROOF_SELECTOR/)
  expect(page('src/budget.ts', 1, artifact, false)).not.toHaveProperty('testModifierProof')
  expect(page('outside/fixture.ts')).toMatchObject({ status: 'not-selected', file: null })
  expect(page('outside/fixture.ts')).not.toHaveProperty('testModifierProof')
  expect(page('src/foreign.py')).not.toHaveProperty('testModifierProof')
  expect(() => validateSourceAuditFilePage({ ...legacy, testModifierProof: get(path) })).toThrow()
  expect(() => validateSourceAuditFilePage({ ...page('src/budget.ts', 1, artifact, false), testModifierProof: get('src/budget.ts') })).toThrow()
})

it('bounds observations with stable order and no complete claim after exhaustion', () => {
  const path = 'src/budget.ts'
  const result = get(path)!
  expect(result.coverage).toBe('partial')
  expect(result.reasonCodes).toEqual(['PROOF_BUDGET_EXCEEDED'])
  expect(result.observations).toHaveLength(1024)
  expect(result.observations.map(item => item.calleeSpan.startLine)).toEqual(Array.from({ length: 1024 }, (_, i) => i + 2))
  expect(JSON.stringify(get(path))).toBe(JSON.stringify(result))
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(1024 * 1024)
})

it('enforces closed page, runner, wrapper, observation and exact span shapes', () => {
  const result = page('src/wrapped.ts')
  const proof = result.testModifierProof!
  expect(() => validateSourceAuditFilePage(result)).not.toThrow()
  const invalid = [
    { ...proof, outcome: 'skipped' },
    { ...proof, coverage: 'partial' },
    { ...proof, coverage: 'partial', reasonCodes: ['UNSUPPORTED_MODIFIER_FORM', 'INCOMPLETE_SOURCE_ANALYSIS'] },
    { ...proof, originContentSha256: '0'.repeat(64) },
    { ...proof, runnerBinding: { ...proof.runnerBinding, baseImportSpan: { ...proof.runnerBinding.baseImportSpan, endColumn: null } } },
    { ...proof, runnerBinding: { ...proof.runnerBinding, escaped: true } },
    { ...proof, runnerBinding: { ...proof.runnerBinding, wrapper: { ...proof.runnerBinding.wrapper, contentSha256: '0'.repeat(64) } } },
    { ...proof, runnerBinding: { ...proof.runnerBinding, wrapper: { ...proof.runnerBinding.wrapper, extra: true } } },
    { ...proof, observations: [...proof.observations, ...proof.observations] },
    { ...proof, observations: [{ ...proof.observations[0], runtime: false }] },
    { ...proof, observations: [{ ...proof.observations[0], callSpan: span('src/wrapped.ts', 4, 0, 2) }] },
    { ...proof, runnerBinding: { ...proof.runnerBinding, baseLocalName: 'a'.repeat(1024 * 1024) } },
  ]
  for (const testModifierProof of invalid) expect(() => validateSourceAuditFilePage({ ...result, testModifierProof })).toThrow()
  expect(() => validateSourceAuditFilePage({ ...result, extra: true })).toThrow()
})

it('keeps proof-time data out of persisted artifact and manifest bytes', () => {
  get('src/direct.spec.ts')
  get('src/wrapped.ts')
  expect(readFileSync(join(index, 'manifest.json'))).toEqual(manifestBytes)
  expect(readFileSync(join(index, 'source-audit-evidence.json'))).toEqual(artifactBytes)
  const changed = structuredClone(artifact)
  Object.assign(changed.files[0]!, { testModifierProof: get('src/wrapped.ts') })
  expect(() => validateSourceAuditEvidence(changed)).toThrow()
})
