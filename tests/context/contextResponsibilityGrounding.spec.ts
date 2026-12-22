import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContextCapsule, ContextRequest, ResponsibilityGrounding, RetrievalAuditRecord } from '../../src/context/types.js'
import { findRawEvidenceParityIssues } from '../../src/context/rawEvidenceParity.js'
import { runCli } from '../lookup/testCli.js'

const root = mkdtempSync(join(tmpdir(), 'mdk-specific-grounding-'))
const index = join(root, 'index')
const requestFile = join(root, 'request.json')
const output = join(root, 'capsule.json')
const auditOutput = join(root, 'audit.json')
const config = 'permissions:\n  contents: read\n'
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const symbol = (file: string, name: string) => `symbol:${file}#${name}`
const workflow = '.github/workflows/check.yaml'

function write(file: string, text: string) {
  const location = join(root, file)
  mkdirSync(dirname(location), { recursive: true })
  writeFileSync(location, text)
}

const declared: ResponsibilityGrounding[] = [
  {
    responsibilityId: 'A',
    changedSymbols: [symbol('src/calculation.ts', 'calculate')],
    contractSymbols: [symbol('src/calculation.ts', 'CalculationInput')],
    testFiles: ['src/zz-calculation.test.ts'],
    testScripts: ['test:calculation'],
  },
  {
    responsibilityId: 'B',
    configurationRules: [{ file: workflow, key: 'contents', line: 2, sha256: hash(config) }],
    testFiles: ['src/workflow.test.ts'],
    testScripts: ['test:workflow'],
  },
  {
    responsibilityId: 'C',
    changedFiles: ['src/environment.ts'],
    contractSymbols: [symbol('src/environment.ts', 'validate')],
    testFiles: ['src/environment.test.ts'],
    testScripts: ['test:environment'],
  },
]

const request: ContextRequest = {
  schemaVersion: '1.0.0',
  index,
  query: 'calculation workflow environment',
  role: 'test-implementation',
  changedFiles: ['src/calculation.ts', 'src/environment.ts'],
  testResponsibilityRefs: ['A', 'B', 'C'],
  requestedEvidenceKinds: ['test-commands', 'responsibility-mappings'],
}

function invoke(overrides: Partial<ContextRequest> = {}, withGrounding = true) {
  write('request.json', JSON.stringify({ ...request, ...(withGrounding ? { responsibilityGrounding: declared } : {}), ...overrides }))
  return runCli(['context', '--request', requestFile, '--out', output, '--audit-out', auditOutput])
}

function context(overrides: Partial<ContextRequest> = {}, withGrounding = true): ContextCapsule {
  const result = invoke(overrides, withGrounding)
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  const capsule: ContextCapsule = JSON.parse(readFileSync(output, 'utf8'))
  const audit: RetrievalAuditRecord = JSON.parse(readFileSync(auditOutput, 'utf8'))
  expect(findRawEvidenceParityIssues(capsule, audit)).toEqual([])
  return capsule
}

beforeAll(() => {
  write('src/calculation.ts', 'export interface CalculationInput { value: number }\nexport function calculate(input: CalculationInput): number { return input.value + 1 }\n')
  write('src/environment.ts', 'export function validate(mode: string): boolean { return mode === "dev" }\n')
  write('src/zz-calculation.test.ts', 'import { test, expect } from "vitest"; import { calculate } from "./calculation"; test("calculation", () => expect(calculate({value:1})).toBe(2));')
  write('src/workflow.test.ts', 'import { readFileSync } from "node:fs"; import { test, expect } from "vitest"; test("workflow", () => expect(readFileSync(".github/workflows/check.yaml", "utf8")).toContain("contents: read"));')
  write('src/environment.test.ts', 'import { test, expect } from "vitest"; import { validate } from "./environment"; test("environment", () => expect(validate("dev")).toBe(true));')
  write('src/no-oracle.test.ts', 'import { test } from "vitest"; import { calculate } from "./calculation"; test("smoke", () => calculate({value:1}));')
  write('src/not-a-test.test.ts', 'import { calculate } from "./calculation"; export const number = calculate({value:1});')
  for (let i = 0; i < 24; i++) {
    write(`src/extra-${String(i).padStart(2, '0')}.test.ts`, 'import { test, expect } from "vitest"; import { calculate } from "./calculation"; test("extra", () => expect(calculate({value:1})).toBe(2));')
  }
  write(workflow, config)
  write('package.json', JSON.stringify({ scripts: {
    'test:calculation': 'vitest run src/zz-calculation.test.ts',
    'test:workflow': 'vitest run src/workflow.test.ts',
    'test:environment': 'vitest run src/environment.test.ts',
    'test:excluding': 'vitest run --exclude src/zz-calculation.test.ts',
    test: 'vitest run',
  } }))
  const result = runCli(['index', '--root', root, '--src', 'src', '--out', index])
  expect(result.status, result.stderr).toBe(0)
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('responsibility-specific evidence', () => {
  it('retains legacy shared evidence and separately resolves exact bounded grounding with real audit parity', () => {
    const legacy = context({ limits: { evidenceGroupEntries: 1 } }, false)
    const [first, ...rest] = legacy.responsibilityMappings!.mappings
    expect(rest.map(mapping => mapping.proposedOrExistingTestFiles)).toEqual([first.proposedOrExistingTestFiles, first.proposedOrExistingTestFiles])
    const capsule = context()
    expect(capsule.request.responsibilityGrounding).toEqual(declared)
    expect(legacy.responsibilityMappings!.mappings[0].proposedOrExistingTestFiles.map(item => item.path)).not.toContain('src/zz-calculation.test.ts')
    expect(capsule.responsibilityMappings!.mappings.map(mapping => [
      mapping.responsibilityId,
      mapping.mappingStatus,
      mapping.proposedOrExistingTestFiles.map(item => item.path),
      mapping.testCommands.map(item => item.id),
    ])).toEqual([
      ['A', 'mapped', ['src/zz-calculation.test.ts'], ['npm run test:calculation']],
      ['B', 'mapped', ['src/workflow.test.ts'], ['npm run test:workflow']],
      ['C', 'mapped', ['src/environment.test.ts'], ['npm run test:environment']],
    ])
    expect(capsule.responsibilityMappings!.mappings[1].productionSymbols[0].itemKind).toBe('config-file')
    expect(capsule.responsibilityMappings!.mappings[0].provenance.some(item => item.requestField === 'responsibilityGrounding')).toBe(true)
  })

  it('does not borrow another responsibility’s contract, test, or oracle', () => {
    const [a, b, c] = declared
    const stripped = context({ responsibilityGrounding: [
      { ...a, contractSymbols: [], testFiles: ['src/no-oracle.test.ts'], testScripts: ['test'] },
      { ...b, testFiles: ['src/environment.test.ts'] }, c,
    ] }).responsibilityMappings!.mappings
    expect(stripped[0].unresolvedReasons).toEqual(expect.arrayContaining(['no contract, validator, or error evidence', 'no oracle evidence']))
    expect(stripped[1].unresolvedReasons).toContain('no related test')
    expect(stripped[2].mappingStatus).toBe('mapped')
    const wrong = context({ responsibilityGrounding: [
      { ...a, contractSymbols: c.contractSymbols, testFiles: ['src/not-a-test.test.ts'] }, b, c,
    ] }).responsibilityMappings!.mappings[0]
    expect(wrong.contracts).toEqual([])
    expect(wrong.proposedOrExistingTestFiles).toEqual([])
    expect(wrong.mappingStatus).toBe('partially-mapped')
  })

  it('does not ground a command whose flags may exclude the selected test', () => {
    const capsule = context({ responsibilityGrounding: [
      { ...declared[0], testScripts: ['test:excluding'] }, ...declared.slice(1),
    ] })
    expect(capsule.responsibilityMappings!.mappings[0]).toMatchObject({
      mappingStatus: 'partially-mapped',
      testCommands: [],
      unresolvedReasons: expect.arrayContaining(['no test command']),
    })
  })

  it('keeps omitted declarations and truncated required mappings fail-closed', () => {
    const omitted = context({ responsibilityGrounding: declared.slice(0, 1) })
    expect(omitted.responsibilityMappings!.mappings[1].mappingStatus).toBe('unmapped')
    const truncated = context({ limits: { responsibilityMappings: 2 } })
    expect(truncated.truncation?.requiredEvidenceLost).toBe(true)
    expect(truncated.responsibilityMappings).toMatchObject({ droppedCount: 1, criticalDropped: false, groundingDropped: true })
  })

  it.each([
    [{ responsibilityId: '../A' }, 'unknown or malformed'],
    [{ responsibilityId: 'unknown' }, 'unknown or malformed'],
    [declared[0], 'duplicate declaration'],
    [{ responsibilityId: 'B', focusFiles: ['../outside.ts'] }, 'invalid focusFiles'],
    [{ responsibilityId: 'B', testFiles: ['file://host/bad.test.ts'] }, 'invalid testFiles'],
    [{ responsibilityId: 'B', focusSymbols: ['symbol:src/calculation.ts#fabricated'] }, 'Unknown or invalid'],
  ] as const)('rejects unsupported or untrusted declarations (%j)', (entry, reason) => {
    const result = invoke({ responsibilityGrounding: [declared[0], entry] as ResponsibilityGrounding[] })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(reason)
  })

  it('rejects a changed indexed source and configuration symlink escape', () => {
    write('src/environment.ts', 'export const modified = true')
    try {
      const result = invoke()
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('changed after it was indexed')
    } finally {
      write('src/environment.ts', 'export function validate(mode: string): boolean { return mode === "dev" }\n')
    }
    const outside = mkdtempSync(join(tmpdir(), 'mdk-outside-'))
    const link = join(root, 'escape')
    try {
      const outsideConfig = 'export default { workers: 1 }'
      writeFileSync(join(outside, 'playwright.config.ts'), outsideConfig)
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
      const invalid = invoke({ responsibilityGrounding: [
        { responsibilityId: 'B', configurationRules: [{ file: 'escape/playwright.config.ts', key: 'workers', line: 1, sha256: hash(outsideConfig) }] },
      ] })
      expect(invalid.status).not.toBe(0)
      expect(invalid.stderr).toContain('outside the indexed project root')
    } finally {
      rmSync(link, { force: true, recursive: true })
      rmSync(outside, { force: true, recursive: true })
    }
  })
})

describe('compiled Node test source provenance', () => {
  const project = join(root, 'compiled')
  const moduleIndex = join(project, 'source-index')
  const testFiles = ['tests/emitted.test.mjs', 'tests/control.test.js', 'tests/common.test.cjs', 'tests/direct.spec.mjs']
  const moduleSource = 'export function identity(value: number): number { return value }\n'
  const sourceMapFile = join(project, 'dist', 'owner.js.map')
  let emittedMap: string

  beforeAll(() => {
    write('compiled/package.json', '{"type":"module"}')
    write('compiled/src/owner.ts', moduleSource)
    write('compiled/src/common.cts', moduleSource)
    for (const name of testFiles.slice(0, 2)) {
      write('compiled/' + name,
        'import { test } from "node:test"; import assert from "node:assert/strict"; import { identity } from "../dist/owner.js"; test("identity", () => assert.equal(identity(7), 7));')
    }
    write('compiled/tests/common.test.cjs',
      'const { test } = require("node:test"); const assert = require("node:assert/strict"); const { identity } = require("../dist/common.cjs"); test("identity", () => assert.equal(identity(7), 7));')
    write('compiled/tests/direct.spec.mjs',
      'import { test } from "node:test"; import assert from "node:assert/strict"; import { identity } from "../src/owner.ts"; test("identity", () => assert.equal(identity(7), 7));')
    write('compiled/tests/dynamic.test.mjs',
      'import { test } from "node:test"; import assert from "node:assert/strict"; test("identity", async () => assert.equal((await import("../dist/owner.js")).identity(7), 7));')
    write('compiled/tests/smoke.test.mjs',
      'import { test } from "node:test"; import { identity } from "../dist/owner.js"; test("smoke", () => identity(7));')
    const tsc = join(process.cwd(), 'node_modules', 'typescript', 'bin', 'tsc')
    execFileSync(process.execPath, [tsc, '--target', 'ES2022', '--module', 'NodeNext', '--skipLibCheck',
      '--sourceMap', '--inlineSources', '--rootDir', 'src', '--outDir', 'dist', 'src/owner.ts', 'src/common.cts'],
      { cwd: project, windowsHide: true })
    emittedMap = readFileSync(sourceMapFile, 'utf8')
    const indexResult = runCli(['index', '--root', project, '--src', 'src', '--src', 'tests', '--call-graph', '--out', moduleIndex])
    expect(indexResult.status, indexResult.stderr).toBe(0)
  })

  const produce = (file = testFiles[0], source = 'src/owner.ts', limits?: ContextRequest['limits']) => {
    const id = symbol(source, 'identity')
    const capsule = context({
      index: moduleIndex, query: 'identity',
      changedFiles: [source], focusSymbols: [id],
      requestedEvidenceKinds: ['closest-tests', 'responsibility-mappings'],
      testResponsibilityRefs: ['RSP-001'],
      responsibilityGrounding: [{
        responsibilityId: 'RSP-001', focusSymbols: [id], contractSymbols: [id], testFiles: [file],
      }],
      ...(limits ? { limits } : {}),
    })
    return { capsule, mapping: capsule.responsibilityMappings!.mappings[0] }
  }

  it('links module test formats and exported symbols without indexing dist', () => {
    const { capsule, mapping } = produce()
    expect(capsule.testInfrastructure!.relatedTests.map(item => item.path)).toEqual(
      expect.arrayContaining([testFiles[0], testFiles[1], testFiles[3]]))
    expect(capsule.testInfrastructure!.relatedTests.map(item => item.path)).not.toContain('tests/dynamic.test.mjs')
    expect(mapping.mappingStatus).toBe('mapped')
    expect(mapping.contracts[0].path).toBe('src/owner.ts')
    expect(mapping.oracleEvidence[0].sourceLocation?.line).toBe(1)
    expect(mapping.proposedOrExistingTestFiles[0].metadata).toMatchObject({
      artifact: 'dist/owner.js', sourceMap: 'dist/owner.js.map',
      productionSource: 'src/owner.ts', sourceParity: 'embedded-source-matches',
    })
    expect(produce().mapping).toEqual(mapping)
    expect(produce(testFiles[2], 'src/common.cts').mapping.mappingStatus).toBe('mapped')
    expect(produce(testFiles[3]).mapping.mappingStatus).toBe('mapped')
    expect(produce('tests/smoke.test.mjs').mapping.oracleEvidence).toEqual([])
  })

  it('requires the selected static case title and assertion line', () => {
    const file = testFiles[0]
    const owner = symbol('src/owner.ts','identity')
    const selected = (title: string, assertionLine: number) => context({
      index: moduleIndex, query: 'identity', focusSymbols: [owner], changedFiles: ['src/owner.ts'],
      testResponsibilityRefs: ['RSP-001'], requestedEvidenceKinds: ['responsibility-mappings'],
      responsibilityGrounding: [{ responsibilityId: 'RSP-001', focusSymbols: [owner], contractSymbols: [owner],
        testCases: [{ file, title, assertionLine }] }],
    }).responsibilityMappings!.mappings[0]
    expect(selected('identity', 1).oracleEvidence[0].metadata).toMatchObject({ testCaseTitle: 'identity' })
    expect(selected('identity', 2).oracleEvidence).toEqual([])
    expect(selected('no such case', 1).proposedOrExistingTestFiles).toEqual([])
  })

  it('refuses missing, conflicting, escaped, ambiguous and malformed map evidence', () => {
    const raw = JSON.parse(emittedMap)
    for (const map of [
      undefined, 'not a map', JSON.stringify({ ...raw, mappings: '!!!' }),
      JSON.stringify({ ...raw, sources: ['../src/owner.ts', '../src/common.cts'] }),
      JSON.stringify({ ...raw, sources: ['../../../outside.ts'] }),
      JSON.stringify({ ...raw, sourcesContent: ['export function identity() { return 8 }'] }),
      ' '.repeat(256 * 1024 + 1),
    ]) {
      try {
        if (map === undefined) rmSync(sourceMapFile)
        else writeFileSync(sourceMapFile, map)
        const { mapping } = produce()
        expect(mapping.proposedOrExistingTestFiles).toEqual([])
        expect(mapping.oracleEvidence).toEqual([])
      } finally {
        writeFileSync(sourceMapFile, emittedMap)
      }
    }
    const changed = join(project, 'src', 'owner.ts')
    try {
      writeFileSync(changed, moduleSource.replace('return value', 'return value + 1'))
      const result = invoke({ index: moduleIndex, changedFiles: ['src/owner.ts'], testResponsibilityRefs: ['RSP-001'],
        responsibilityGrounding: [{ responsibilityId: 'RSP-001', testFiles: [testFiles[0]], focusFiles: ['src/owner.ts'] }] })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toMatch(/stale|changed/i)
    } finally { writeFileSync(changed, moduleSource) }
  })

  it('refuses an alias at the map path, including when the target remains in the project', () => {
    const copy = join(project, 'dist', 'copy.map')
    writeFileSync(copy, emittedMap)
    rmSync(sourceMapFile)
    try {
      // Hard links exercise the same ownership rule without Windows symlink privileges.
      linkSync(copy, sourceMapFile)
      expect(produce().mapping.proposedOrExistingTestFiles).toEqual([])
    } finally {
      rmSync(sourceMapFile, { force: true })
      writeFileSync(sourceMapFile, emittedMap)
    }
  })

  it('executes the generated generic Node fixtures separately from static retrieval', () => {
    const result = execFileSync(process.execPath, ['--test', ...testFiles.slice(0, 3)], { cwd: project, windowsHide: true, encoding: 'utf8' })
    expect(result).toMatch(/tests 3/)
    expect(result).toMatch(/pass 3/)
  })
})
