import { it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { buildIndex } from '../../src/symbol-index/builder.js'
import { discoverTestInfrastructure } from '../../src/context/testInfrastructureDiscovery.js'
import { allocateV114OutputDir } from '../helpers/v114OutputRoot.js'

it.each([
  ['owner', '@/owner', '@/owner'],
  ['owner.service', '@/owner.service', './owner.service'],
])('uses imports of %s for related tests and preserves exact symbol ownership', (stem, namedSpecifier, defaultSpecifier) => {
  const task = allocateV114OutputDir('configured-import-related-tests-v114')
  mkdirSync(task, { recursive: true })
  const root = mkdtempSync(join(task, 'related-'))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}')
  const owner = `src/${stem}.ts`
  writeFileSync(join(root, owner), 'export function run() {}\nexport function other() {}')
  writeFileSync(join(root, 'src/unrelated.ts'), 'export function run() {}')
  writeFileSync(join(root, 'src/owner.test.ts'), `import {run as local} from "${namedSpecifier}"; test("run", () => local());`)
  writeFileSync(join(root, 'src/file.test.ts'), `import owner from "${defaultSpecifier}"; test("run", () => owner());`)
  const index = buildIndex({ repoRoot: root, sourceRoots: ['src'] }).index
  expect(index.graph!.fileDeps).toEqual([
    { from: 'src/file.test.ts', to: owner, kind: 'import' },
    { from: 'src/owner.test.ts', to: owner, kind: 'import' },
  ])
  const discover = (symbolsOfInterest: string[]) => discoverTestInfrastructure({ repoRoot: root, symbolIndex: index, role: 'test-implementation', filesOfInterest: [owner], symbolsOfInterest, requestedEvidenceKinds: [] })
  const result = discover([`symbol:${owner}#run`])
  expect(result.relatedTests.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'src/owner.test.ts', relationship: 'references-selected-production-symbol' }),
    expect.objectContaining({ path: 'src/file.test.ts', relationship: 'imports-selected-production-file' }),
  ]))
  for (const symbol of [`symbol:${owner}#other`, 'symbol:src/unrelated.ts#run']) {
    expect(discover([symbol]).relatedTests.items.every(r => r.relationship !== 'references-selected-production-symbol')).toBe(true)
  }
  index.graph!.fileDeps = []
  const withoutEdges = discover([`symbol:${owner}#run`]).relatedTests.items
  expect(withoutEdges.map(item => item.path)).toEqual(defaultSpecifier.startsWith('.') ? ['src/file.test.ts'] : [])
})
