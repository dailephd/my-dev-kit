import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { assertSourceAuditFileFresh, createSourceAuditFrameReader, readSourceAuditEvidence } from '../../src/lookup/readSourceAuditEvidence.js'
import { readSourceText } from '../../src/lookup/getSourceSlice.js'
import { buildIndex } from '../../src/symbol-index/builder.js'

const permission = vi.hoisted(() => ({ denyOrdinaryRealpath: false }))

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const ordinaryRealpath = Object.assign((...args: Parameters<typeof fs.realpathSync>) => {
    if (permission.denyOrdinaryRealpath) {
      throw Object.assign(new Error('Fixture denies lstat on the drive root'), { code: 'EPERM' })
    }
    return fs.realpathSync(...args)
  }, { native: fs.realpathSync.native })
  return { ...fs, realpathSync: ordinaryRealpath }
})

describe.runIf(process.platform === 'win32')('Windows confined-runtime path resolution', () => {
  let fixture: string
  let root: string
  let out: string
  const source = 'export const value = 42\n'

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'my-dev-kit-native-realpath-'))
    root = join(fixture, 'project')
    out = join(fixture, 'index')
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'value.ts'), source)
    // Model the observed ordinary resolver failure with real native resolution
    // and real fixture filesystem objects. No drive-root permissions change.
    permission.denyOrdinaryRealpath = true
    expect(() => realpathSync(root)).toThrow(expect.objectContaining({ code: 'EPERM' }))
  })

  afterEach(() => {
    permission.denyOrdinaryRealpath = false
    if (fixture) rmSync(fixture, { recursive: true, force: true })
  })

  it('resolves selected configured imports and refuses an out-of-root fallback', () => {
    const config = join(root, 'tsconfig.json')
    writeFileSync(join(root, 'src', 'main.ts'), 'import { value } from "alias"; export const result = value;')
    writeFileSync(config, JSON.stringify({ compilerOptions: { paths: { alias: ['./src/value.ts'] } } }))
    const build = () => buildIndex({ repoRoot: root, sourceRoots: ['src'] }).index.graph!.fileDeps
    expect(build()).toEqual([{ from: 'src/main.ts', to: 'src/value.ts', kind: 'import' }])

    const outside = join(fixture, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'value.ts'), source)
    symlinkSync(outside, join(root, 'external'), 'junction')
    writeFileSync(config, JSON.stringify({ compilerOptions: { paths: { alias: ['./external/value.ts', './src/value.ts'] } } }))
    expect(build()).toEqual([])
  })

  it('reads a contained junction and refuses an equally readable external junction', () => {
    const selected = join(root, 'src')
    symlinkSync(selected, join(root, 'alias'), 'junction')
    expect(readSourceText(root, 'alias/value.ts')).toBe(source)

    const outside = join(fixture, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'value.ts'), source)
    symlinkSync(outside, join(root, 'external'), 'junction')
    expect(readFileSync(join(root, 'external', 'value.ts'), 'utf8')).toBe(source)
    expect(() => readSourceText(root, 'external/value.ts')).toThrow('Physical source path is outside the indexed project root')
  })

  it('authenticates persisted audit bytes and stream identity and rejects stale source', async () => {
    await runIndexCommand({ root, src: ['src'], out })
    const artifact = readSourceAuditEvidence(out)
    const file = artifact.files[0]!
    expect(file.path).toBe('src/value.ts')
    expect(() => assertSourceAuditFileFresh(artifact, file)).not.toThrow()

    const readFrame = createSourceAuditFrameReader(out)
    const frame = readFrame()
    expect(frame.artifact.source.snapshotId).toBe(artifact.source.snapshotId)
    expect(() => frame.assertCurrent()).not.toThrow()

    writeFileSync(join(root, 'src', 'value.ts'), source.replace('42', '43'))
    expect(() => assertSourceAuditFileFresh(artifact, file)).toThrow(expect.objectContaining({ code: 'STALE_SOURCE_EVIDENCE' }))

    const registered = join(out, 'source-audit-evidence.json')
    writeFileSync(registered, readFileSync(registered, 'utf8') + '\n')
    expect(() => readSourceAuditEvidence(out)).toThrow('does not match the SHA-256 recorded in the manifest')
    expect(() => frame.assertCurrent()).toThrow('index changed during the audit stream frame')
    expect(() => readFrame()).toThrow('index changed during the audit stream')
  })
})
