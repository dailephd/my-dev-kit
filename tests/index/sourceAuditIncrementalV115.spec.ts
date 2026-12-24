import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildSourceAuditEvidence, SOURCE_AUDIT_EXTRACTOR_CONTRACT_REVISION } from '../../src/indexing/buildSourceAuditEvidence.js'
import { buildCacheFileEntries, classifyChangedFilePaths, readCacheMetadata, type CacheFileEntry } from '../../src/indexing/cacheMetadata.js'
import { discoverSourceFiles } from '../../src/indexing/discoverSourceFiles.js'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { buildPartialSymbolIndex } from '../../src/indexing/partialRebuild.js'
import { readSourceAuditEvidence } from '../../src/lookup/readSourceAuditEvidence.js'
import { resolveAuditImportTarget } from '../../src/lookup/resolveAuditImportTarget.js'
import { SOURCE_AUDIT_CAPABILITIES, type SourceAuditSchemaVersion } from '../../src/symbol-index/auditEvidenceTypes.js'
import { validateSourceAuditEvidence } from '../../src/symbol-index/validateAuditEvidence.js'
import { buildIndex } from '../../src/symbol-index/builder.js'
import type { FileSummary } from '../../src/symbol-index/types.js'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() as string, { recursive: true, force: true })
})

const SRC = ['src']

function makeProject(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'my-dev-kit-v115-incr-'))
  tempDirs.push(root)
  for (const [rel, content] of Object.entries(files)) write(root, rel, content)
  return root
}

function write(root: string, rel: string, content: string): void {
  const abs = join(root, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content)
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

const BASE = {
  'src/a.ts': 'export function a(): number { return 1 }\n',
  'src/b.ts': "import { a } from './a'\nexport function b(): number { return a() }\n",
  'src/c.ts': 'export const c = 3\n',
  'src/notes.md': '# not code\n',
}

/** Full build plus the trusted-baseline inputs an incremental run would have recovered from the previous index/cache. */
function baseline(root: string, excludes: string[] = ['generated']) {
  const full = buildIndex({ repoRoot: root, sourceRoots: SRC, excludePatterns: excludes })
  const cacheEntries = buildCacheFileEntries(full.discovery.files)
  const summaries = new Map(full.index.files.map((f) => [f.path, f]))
  return { full, cacheEntries, summaries, excludes }
}

function fullProjection(root: string, excludes: string[] = ['generated'], schemaVersion?: SourceAuditSchemaVersion) {
  const built = buildIndex({ repoRoot: root, sourceRoots: SRC, excludePatterns: excludes })
  return buildSourceAuditEvidence({
    projectRoot: root,
    sourceRoots: SRC,
    excludes,
    discovery: built.discovery,
    symbolIndex: built.index,
    fileHashes: built.fileContentHashes,
    producerVersion: '1.14.0',
    schemaVersion,
  })
}

function partialProjection(
  root: string,
  base: ReturnType<typeof baseline>,
  opts: { forced?: string[]; cacheEntries?: CacheFileEntry[]; summaries?: Map<string, FileSummary>; schemaVersion?: SourceAuditSchemaVersion } = {},
) {
  const discovery = discoverSourceFiles({ repoRoot: root, sourceRoots: SRC, userExcludes: base.excludes })
  const cacheEntries = opts.cacheEntries ?? base.cacheEntries
  const classification = classifyChangedFilePaths(cacheEntries, buildCacheFileEntries(discovery.files))
  const partial = buildPartialSymbolIndex({
    repoRoot: root,
    sourceRoots: SRC,
    buildCallGraph: false,
    discoveryFiles: discovery.files,
    unchangedPaths: new Set(classification.unchanged),
    forceReextractPaths: opts.forced ? new Set(opts.forced) : undefined,
    previousFileSummariesByPath: opts.summaries ?? base.summaries,
    previousCacheEntriesByPath: new Map(cacheEntries.map((e) => [e.path, e])),
  })
  const projection = buildSourceAuditEvidence({
    projectRoot: root,
    sourceRoots: SRC,
    excludes: base.excludes,
    discovery,
    symbolIndex: partial.index,
    fileHashes: partial.fileContentHashes,
    producerVersion: '1.14.0',
    schemaVersion: opts.schemaVersion,
  })
  return { discovery, classification, partial, projection }
}

describe('v1.15.0 Batch 1 full/incremental audit projection', () => {
  it.each([
    {
      extension: 'mts', profile: { module: 'ESNext', moduleResolution: 'Bundler', paths: { '@/*': ['./early/*', './src/*'] } },
      specifier: '@/user.service', target: 'src/user.service.ts',
      blockers: [['early/user.service.ts', 'export const value = 2']],
    },
    {
      extension: 'cts', profile: { module: 'CommonJS', moduleResolution: 'Node10' },
      specifier: './worker.service', target: 'src/worker.service.ts',
      blockers: [
        ['src/worker.service.d.ts', 'export declare const value: number'],
        ['src/worker.service', 'unsupported literal file'],
      ],
    },
    {
      extension: 'mjs', profile: { module: 'ESNext', moduleResolution: 'Bundler', allowJs: true },
      specifier: './view.client', target: 'src/view.client/index.ts',
      blockers: [['src/view.client/package.json', '{"main":"./entry.js"}']],
    },
  ])('invalidates dotted-stem physical premises from .$extension importers', async ({ extension, profile, specifier, target, blockers }) => {
    const origin = `src/main.${extension}`
    const importerText = `import { value } from '${specifier}'; export const result = value;`
    const targetText = 'export const value = 1'
    const config = JSON.stringify({ compilerOptions: profile })
    const root = makeProject({
      'tsconfig.json': config, 'package.json': '{"type":"module"}',
      [origin]: importerText, [target]: targetText,
    })
    const inc = join(root, 'inc')
    const full = join(root, 'full')
    const options = { root, src: SRC, out: inc, incremental: true, sourceAuditSchema: '1.2.0' as const }
    const compare = async (qualified: boolean, mode: string) => {
      const result = await runIndexCommand(options)
      expect(result.mode === 'index' && result.cache.mode).toBe(mode)
      const cache = readCacheMetadata(inc)
      if (cache.status !== 'ok') throw new Error(`Expected valid cache metadata, got ${cache.status}`)
      await runIndexCommand({ ...options, out: full, incremental: false })
      const graph = (out: string) => JSON.parse(readFileSync(join(out, 'symbol-index.json'), 'utf8')).graph.fileDeps
      expect(graph(inc)).toEqual(graph(full))
      expect(graph(inc)).toEqual(qualified ? [{ from: origin, to: target, kind: 'import' }] : [])

      const fact = (out: string) => {
        const record = readSourceAuditEvidence(out).files.find(file => file.path === origin)
        expect(record?.contentSha256).toBe(sha(importerText))
        const entry = record?.facts.find(entry => entry.kind === 'import' && entry.sourceSpecifier === specifier)
        if (!entry) throw new Error(`Missing import fact for ${specifier} in ${origin}`)
        return entry
      }
      const incrementalFact = fact(inc)
      const freshFact = fact(full)
      expect(incrementalFact).toEqual(freshFact)
      expect(incrementalFact.importResolution).toBe(qualified ? 'resolved-local' : specifier.startsWith('.') ? 'unresolved' : 'external')
      expect(incrementalFact.targetPaths).toEqual(qualified ? [target] : undefined)
      const proof = resolveAuditImportTarget(inc, incrementalFact.id)
      expect(proof).toEqual(resolveAuditImportTarget(full, freshFact.id))
      expect(proof.candidatePaths).toEqual(qualified ? [target] : [])
      expect(proof.sourceReferenceProof).toMatchObject({
        profile: 'js-ts-selected-source-reference-v1',
        candidateEnumerationComplete: qualified,
        qualifiedReference: qualified ? {
          referenceKind: 'selected-source-reference', targetPath: target, targetContentSha256: sha(targetText),
        } : null,
      })
      expect(readFileSync(join(root, origin), 'utf8')).toBe(importerText)
      return cache.metadata.configFingerprint
    }
    await runIndexCommand(options)
    let current = await compare(true, 'incremental-no-change')
    for (const [blocker, bytes] of blockers) {
      write(root, blocker, bytes)
      expect(readFileSync(join(root, blocker), 'utf8')).toBe(bytes)
      const blocked = await compare(false, 'incremental-full-config-changed')
      expect(blocked).not.toBe(current)
      unlinkSync(join(root, blocker))
      current = await compare(true, 'incremental-full-config-changed')
      expect(current).not.toBe(blocked)
    }
    if (extension === 'mjs') {
      write(root, 'tsconfig.json', '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext","allowJs":true}}')
      const nodeNext = await compare(false, 'incremental-full-config-changed')
      expect(nodeNext).not.toBe(current)
      write(root, 'tsconfig.json', config)
      current = await compare(true, 'incremental-full-config-changed')
      expect(current).not.toBe(nodeNext)
    }
    expect(await compare(true, 'incremental-no-change')).toBe(current)
  })

  it('refreshes dotted import facts and graph edges when unselected probe premises change', async () => {
    const configuration = JSON.stringify({
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', paths: { '@/*': ['./early/*', './src/*'] } },
    })
    const root = makeProject({
      'tsconfig.json': configuration,
      'src/main.ts': "import './component.client'; import '@/user.service'; import './example.fixture';",
      'src/component.client.tsx': 'export const component = 1',
      'src/user.service.ts': 'export const service = 1',
      'src/example.fixture/index.ts': 'export const fixture = 1',
    })
    const inc = join(root, 'inc')
    const full = join(root, 'full')
    const opts = { root, src: ['src'], out: inc, incremental: true, sourceAuditSchema: '1.2.0' as const }
    const targets = ['src/component.client.tsx', 'src/example.fixture/index.ts', 'src/user.service.ts']
    const compare = async (expected: string[]) => {
      const result = await runIndexCommand(opts)
      await runIndexCommand({ ...opts, out: full, incremental: false })
      const graph = (out: string) => JSON.parse(readFileSync(join(out, 'symbol-index.json'), 'utf8')).graph.fileDeps
      expect(graph(inc)).toEqual(graph(full))
      expect(graph(inc)).toEqual(expected.map(to => ({ from: 'src/main.ts', to, kind: 'import' })))
      const readFacts = (out: string) => readSourceAuditEvidence(out).files.find(file => file.path === 'src/main.ts')!.facts
        .filter(fact => fact.kind === 'import')
      const facts = readFacts(inc)
      expect(facts).toEqual(readFacts(full))
      expect(facts.filter(fact => fact.importResolution === 'resolved-local').flatMap(fact => fact.targetPaths ?? []).sort())
        .toEqual(expected)
      return result.mode === 'index' ? result.cache.mode : result.mode
    }
    await compare(targets)
    expect(await compare(targets)).toBe('incremental-no-change')
    for (const [blocker, content, blocked] of [
      ['early/user.service.ts', 'export const excluded = 1', 'src/user.service.ts'],
      ['src/component.client.d.ts', 'export declare const component: number', 'src/component.client.tsx'],
      ['src/component.client', 'unsupported literal', 'src/component.client.tsx'],
      ['src/example.fixture/package.json', '{"main":"./entry.js"}', 'src/example.fixture/index.ts'],
    ]) {
      write(root, blocker, content)
      expect(await compare(targets.filter(target => target !== blocked))).toBe('incremental-full-config-changed')
      if (blocker.endsWith('package.json')) {
        write(root, blocker, '{"types":"./different.d.ts"}')
        expect(await compare(targets.filter(target => target !== blocked))).toBe('incremental-full-config-changed')
      }
      unlinkSync(join(root, blocker))
      expect(await compare(targets)).toBe('incremental-full-config-changed')
    }
    write(root, 'tsconfig.json', '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext"}}')
    write(root, 'package.json', '{"type":"module"}')
    expect(await compare([])).toBe('incremental-full-config-changed')
    expect(await compare([])).toBe('incremental-no-change')
  })

  it('versions the extractor snapshot independently of the public schema', () => {
    expect(SOURCE_AUDIT_EXTRACTOR_CONTRACT_REVISION).toBe('source-audit-v1.9.0')
    const artifact = fullProjection(makeProject({ 'src/App.kt': 'class App\n' })).artifact
    expect(artifact.schemaVersion).toBe('1.1.0')
    const identity = (revision: string) => sha(JSON.stringify({
      schemaVersion: artifact.schemaVersion,
      selectionFingerprint: artifact.source.selectionFingerprint,
      extractorContractRevision: revision,
      files: artifact.files.map((file) => ({
        path: file.path, contentSha256: file.contentSha256, selectionStatus: 'supported',
        language: file.language, role: file.role, status: file.status,
      })),
    }))
    expect(artifact.source.snapshotId).toBe(identity('source-audit-v1.9.0'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.8.0'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.6.0'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.5.4'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.5.3'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.5.2'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.5.1'))
    expect(artifact.source.snapshotId).not.toBe(identity('source-audit-v1.5.0'))
  })

  it('reuses a complete local export inventory and refreshes it when the receiver becomes unowned', () => {
    const path = 'src/owned.ts'
    const declared = 'export function keep() {}\n'
    const root = makeProject({ ...BASE, [path]: declared + 'const exports = {}; mutate(exports); exports[key] = keep' })
    const base = baseline(root)
    const warm = partialProjection(root, base)
    const owned = warm.projection.artifact.files.find(file => file.path === path)!
    expect(warm.partial.reusedPaths).toContain(path)
    expect(owned.capabilities.exports).toBe('complete')
    expect(owned.facts.filter(fact => fact.kind === 'export')).toMatchObject([
      { name: 'keep', symbolId: 'symbol:src/owned.ts#keep' },
    ])
    expect(warm.projection.artifact).toEqual(fullProjection(root).artifact)

    write(root, path, declared + 'mutate(exports); exports[key] = keep')
    const changed = partialProjection(root, base)
    const unowned = changed.projection.artifact.files.find(file => file.path === path)!
    expect(changed.partial.freshlyExtractedPaths).toEqual([path])
    expect(changed.partial.reusedPaths).toContain('src/c.ts')
    expect(unowned.capabilities.exports).toBe('partial')
    expect(unowned.facts.filter(fact => fact.kind === 'export')).toEqual(owned.facts.filter(fact => fact.kind === 'export'))
    expect(changed.projection.artifact).toEqual(fullProjection(root).artifact)
  })

  it.each([undefined, '1.2.0'] as const)('preserves import identities and converges with reused binding evidence (schema %s)', (schemaVersion) => {
    const path = 'src/binding.ts'
    const prefix = 'const { chosen: local } = '
    const operand = 'await import("./peer.mjs")'
    const computed = '\nvoid import(process.env.RUNTIME_TARGET)'
    const root = makeProject({
      [path]: ' '.repeat(prefix.length) + operand + computed,
      'src/peer.mjs': 'export const chosen = 1',
    })
    const before = fullProjection(root, ['generated'], schemaVersion).artifact.files.find(file => file.path === path)!
    write(root, path, prefix + operand + computed)
    const full = fullProjection(root, ['generated'], schemaVersion)
    const { partial, projection } = partialProjection(root, baseline(root), { schemaVersion })
    expect(partial.reusedPaths).toContain(path)
    expect(partial.freshlyExtractedPaths).toEqual([])
    expect(projection.artifact).toEqual(full.artifact)
    expect(full.artifact.schemaVersion).toBe(schemaVersion ?? '1.1.0')
    expect(() => validateSourceAuditEvidence(full.artifact)).not.toThrow()
    const file = full.artifact.files.find(file => file.path === path)!
    const importFacts = (record: typeof file) => record.facts.filter(fact => fact.kind === 'import' || fact.kind === 'dynamic-import-expression')
    const observations = importFacts(file)
    expect(observations).toEqual(importFacts(before))
    const literal = observations.find(fact => fact.kind === 'import')!
    expect(literal).toMatchObject({ sourceSpecifier: './peer.mjs', importedNames: ['*'], targetPaths: ['src/peer.mjs'] })
    if (schemaVersion === '1.2.0') {
      expect(observations.filter(fact => fact.kind === 'dynamic-import-expression')).toMatchObject([
        { operandForm: 'string-literal', literalImportFactId: literal.id },
        { operandForm: 'computed' },
      ])
      expect(file.capabilities['dynamic-import-expressions']).toBe('complete')
    }
    expect(file.facts.filter(fact => fact.kind === 'declaration')).toMatchObject([{ name: 'local', exported: false }])
    expect(file.facts.filter(fact => fact.kind === 'export')).toEqual([])
    expect(file.capabilities).toMatchObject({ declarations: 'complete', imports: 'partial' })
  })

  it('refreshes changed Kotlin script capabilities and reuses compatible mixed-language evidence', () => {
    const root = makeProject({
      ...BASE,
      'src/App.kt': 'package sample\nimport sample.Other\nclass App\n',
      'src/build.gradle.kts': 'import sample.Other trailing\nprintln("hello")\n',
      'src/script.kts': 'import sample.Other as Alias\nimport sample.*\nprintln("hello")\n',
      'src/helper.py': 'def helper():\n    return 1\n',
    })
    const base = baseline(root)
    const unchanged = partialProjection(root, base)
    expect(unchanged.partial.freshlyExtractedPaths).toEqual([])
    expect(unchanged.partial.reusedPaths).toContain('src/build.gradle.kts')
    expect(unchanged.projection.artifact).toEqual(fullProjection(root).artifact)
    expect(unchanged.projection.artifact.files.find(f => f.path === 'src/build.gradle.kts')!.capabilities.imports).toBe('partial')
    const corrected = 'import sample.Other\nprintln("hello")\n'
    write(root, 'src/build.gradle.kts', corrected)
    const changed = partialProjection(root, base)
    expect(changed.classification.changed).toEqual(['src/build.gradle.kts'])
    expect(changed.partial.freshlyExtractedPaths).toEqual(['src/build.gradle.kts'])
    expect(changed.partial.reusedPaths).toContain('src/App.kt')
    const script = changed.projection.artifact.files.find(f => f.path === 'src/build.gradle.kts')!
    expect(script.contentSha256).toBe(sha(corrected))
    expect(script.capabilities).toMatchObject({ imports: 'complete', declarations: 'partial', jvmDeclarations: 'unsupported' })
    expect(changed.projection.artifact).toEqual(fullProjection(root).artifact)
    const subsequent = partialProjection(root, baseline(root))
    expect(subsequent.partial.freshlyExtractedPaths).toEqual([])
    expect(subsequent.projection.artifact).toEqual(changed.projection.artifact)
  })

  it('produces an equivalent projection from trusted reused evidence and a full build of the same input', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    const { partial, projection } = partialProjection(root, base)
    expect(partial.reusedPaths).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts'])
    expect(partial.freshlyExtractedPaths).toEqual([])
    const full = fullProjection(root)
    expect(projection.artifact).toEqual(full.artifact)
    expect(projection.incompleteReasons).toEqual(full.incompleteReasons)
    expect(() => validateSourceAuditEvidence(projection.artifact)).not.toThrow()
  })

  it('reuses unchanged file identity from the trusted cache baseline', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    const { partial } = partialProjection(root, base)
    for (const [path, text] of [['src/a.ts', BASE['src/a.ts']], ['src/c.ts', BASE['src/c.ts']]] as const) {
      expect(partial.fileContentHashes.get(path)).toBe(sha(text))
    }
  })

  it('invalidates stale provenance when file content changes and matches a fresh full build', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    const before = fullProjection(root).artifact
    write(root, 'src/a.ts', 'export function a(): number { return 2 }\nexport const extra = 1\n')
    const { classification, partial, projection } = partialProjection(root, base)
    expect(classification.changed).toEqual(['src/a.ts'])
    expect(partial.freshlyExtractedPaths).toEqual(['src/a.ts'])
    const changed = projection.artifact.files.find((f) => f.path === 'src/a.ts')!
    expect(changed.contentSha256).toBe(sha('export function a(): number { return 2 }\nexport const extra = 1\n'))
    expect(changed.contentSha256).not.toBe(before.files.find((f) => f.path === 'src/a.ts')!.contentSha256)
    expect(projection.artifact.source.snapshotId).not.toBe(before.source.snapshotId)
    expect(projection.artifact).toEqual(fullProjection(root).artifact)
  })

  it('drops removed files from the selected ledger and the projected set', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    unlinkSync(join(root, 'src', 'c.ts'))
    unlinkSync(join(root, 'src', 'notes.md'))
    const { classification, projection } = partialProjection(root, base)
    expect(classification.removed).toEqual(['src/c.ts'])
    expect(projection.artifact.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(projection.artifact.coverage).toMatchObject({ selectedFileCount: 2, recordedFileCount: 2, unsupportedFileCount: 0, inventoryComplete: true })
  })

  it('does not reuse stale provenance for a forced re-extraction', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    // Poison the previous cache identity of a forced neighbor: reuse would surface this stale hash.
    const stale = base.cacheEntries.map((e) => (e.path === 'src/b.ts' ? { ...e, contentHash: 'f'.repeat(64) } : e))
    const discovery = discoverSourceFiles({ repoRoot: root, sourceRoots: SRC, userExcludes: base.excludes })
    const classification = classifyChangedFilePaths(stale, buildCacheFileEntries(discovery.files))
    expect(classification.changed).toEqual(['src/b.ts']) // the poisoned entry no longer counts as unchanged
    const forcedOnly = classifyChangedFilePaths(base.cacheEntries, buildCacheFileEntries(discovery.files))
    const partial = buildPartialSymbolIndex({
      repoRoot: root,
      sourceRoots: SRC,
      buildCallGraph: false,
      discoveryFiles: discovery.files,
      unchangedPaths: new Set(forcedOnly.unchanged),
      forceReextractPaths: new Set(['src/b.ts']),
      previousFileSummariesByPath: base.summaries,
      previousCacheEntriesByPath: new Map(stale.map((e) => [e.path, e])),
    })
    expect(partial.forcedReextractPaths).toEqual(['src/b.ts'])
    expect(partial.reusedPaths).not.toContain('src/b.ts')
    expect(partial.fileContentHashes.get('src/b.ts')).toBe(sha(BASE['src/b.ts']))
    expect(partial.fileContentHashes.get('src/b.ts')).not.toBe('f'.repeat(64))
  })

  it('never turns unknown or untrusted previous cache content into complete evidence', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    // Reused files whose cache entry lacks a usable content hash get no hash from the baseline.
    const entries = base.cacheEntries.map((e) => (e.path === 'src/c.ts' ? { ...e, contentHash: 'unknown' } : e))
    const discovery = discoverSourceFiles({ repoRoot: root, sourceRoots: SRC, userExcludes: base.excludes })
    const partial = buildPartialSymbolIndex({
      repoRoot: root,
      sourceRoots: SRC,
      buildCallGraph: false,
      discoveryFiles: discovery.files,
      unchangedPaths: new Set(['src/a.ts', 'src/b.ts', 'src/c.ts']),
      previousFileSummariesByPath: base.summaries,
      previousCacheEntriesByPath: new Map(entries.map((e) => [e.path, e])),
    })
    expect(partial.fileContentHashes.has('src/c.ts')).toBe(false)
    const { artifact, incompleteReasons } = buildSourceAuditEvidence({
      projectRoot: root,
      sourceRoots: SRC,
      excludes: base.excludes,
      discovery,
      symbolIndex: partial.index,
      fileHashes: partial.fileContentHashes,
      producerVersion: '1.14.0',
    })
    const c = artifact.files.find((f) => f.path === 'src/c.ts')!
    expect(c).toMatchObject({ status: 'partial', contentSha256: null })
    expect(artifact.coverage.inventoryComplete).toBe(false)
    expect(incompleteReasons).toContain('content-identity-gap')
    // Without content identity matching the analyzed bytes, no capability of that file may be complete.
    for (const k of SOURCE_AUDIT_CAPABILITIES) expect(c.capabilities[k]).not.toBe('complete')
    // Files whose trusted baseline hash and audit evidence are reused keep their demonstrated capabilities.
    expect(artifact.files.find((f) => f.path === 'src/a.ts')!.capabilities.declarations).toBe('complete')
    expect(() => validateSourceAuditEvidence(artifact)).not.toThrow()
  })

  it('produces failed (not complete) evidence when previous index data has no entry for a selected file', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    const discovery = discoverSourceFiles({ repoRoot: root, sourceRoots: SRC, userExcludes: base.excludes })
    // Simulates a partial index lacking a summary for a file still selected and unchanged.
    const partial = buildPartialSymbolIndex({
      repoRoot: root,
      sourceRoots: SRC,
      buildCallGraph: false,
      discoveryFiles: discovery.files.filter((f) => f.relPath !== 'src/c.ts'),
      unchangedPaths: new Set(['src/a.ts', 'src/b.ts']),
      previousFileSummariesByPath: base.summaries,
      previousCacheEntriesByPath: new Map(base.cacheEntries.map((e) => [e.path, e])),
    })
    const { artifact } = buildSourceAuditEvidence({
      projectRoot: root,
      sourceRoots: SRC,
      excludes: base.excludes,
      discovery,
      symbolIndex: partial.index,
      fileHashes: partial.fileContentHashes,
      producerVersion: '1.14.0',
    })
    const c = artifact.files.find((f) => f.path === 'src/c.ts')!
    expect(c.status).toBe('failed')
    expect(c.diagnostics[0]!.code).toBe('content-unreadable')
    expect(artifact.coverage.inventoryComplete).toBe(false)
    expect(artifact.coverage.unreadableFileCount).toBe(1)
    expect(() => validateSourceAuditEvidence(artifact)).not.toThrow()
  })

  it('keeps existing partial-rebuild behavior: fresh/reused partitioning and symbol-index shape are unchanged', () => {
    const root = makeProject(BASE)
    const base = baseline(root)
    write(root, 'src/c.ts', 'export const c = 4\n')
    const { partial } = partialProjection(root, base)
    expect(partial.freshlyExtractedPaths).toEqual(['src/c.ts'])
    expect(partial.reusedPaths).toEqual(['src/a.ts', 'src/b.ts'])
    expect(Object.keys(partial.index).sort()).toEqual(
      ['buildTime', 'fileCount', 'files', 'graph', 'repoRoot', 'schemaVersion', 'sourceRoots', 'symbolCount'].sort(),
    )
    expect(JSON.stringify(partial.index)).not.toContain('contentSha256')
  })
})
