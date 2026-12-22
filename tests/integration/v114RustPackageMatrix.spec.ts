import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const harness = await import(pathToFileURL(path.resolve('scripts/qualification/v114RustMatrix.mjs')).href)
const root = path.resolve('.')

const expectedPackage = { name: '@dailephd/my-dev-kit', version: '1.16.3' }
const archiveBytes = Buffer.from('archive bytes for qualification digest checks')
const packRecord = {
  id: '@dailephd/my-dev-kit@1.16.3',
  ...expectedPackage,
  filename: 'dailephd-my-dev-kit-1.16.3.tgz',
  shasum: createHash('sha1').update(archiveBytes).digest('hex'),
  integrity: 'sha512-' + createHash('sha512').update(archiveBytes).digest('base64'),
  files: ['dist/cli.js', 'dist/assets/tree-sitter-rust-orchard.wasm', 'dist/assets/tree-sitter-rust-orchard.LICENSE',
    ...Array.from({ length: 49 }, (_, n) => 'docs/f' + n + '.md'), ...harness.publicRustExample]
    .map(path => ({ path, size: 1, mode: 420 })),
  entryCount: 60,
  bundled: [],
}

describe('npm pack qualification inputs', () => {
  it('accepts legacy and npm 12.2.3 keyed responses through the same qualification checks', () => {
    const keyed = JSON.stringify({ [expectedPackage.name]: packRecord })
    expect(() => JSON.parse(keyed)[0].files).toThrow(TypeError)
    const legacy = harness.normalizePackResult(JSON.stringify([packRecord]), expectedPackage)
    const normalized = harness.normalizePackResult(keyed, expectedPackage)
    expect(normalized).toEqual(legacy)
    expect(normalized.id).toBe(packRecord.id)

    const run = harness.newRun(root, 'tests')
    const tarball = path.join(run, normalized.filename)
    fs.writeFileSync(tarball, archiveBytes, { flag: 'wx' })
    expect(() => harness.verifyInventory(normalized.files)).not.toThrow()
    expect(harness.verifyPackArchive(run, normalized)).toEqual({ tarball, packageHash: harness.sha(archiveBytes) })
  })

  it.each([
    ['wrong name', { ...packRecord, name: 'other' }, 'Unexpected npm pack name'],
    ['wrong version', { ...packRecord, version: '0.0.0' }, 'Unexpected npm pack version'],
    ['wrong id', { ...packRecord, id: 'other@1.16.3' }, 'Inconsistent npm pack id'],
    ['missing files', { ...packRecord, files: undefined }, 'Malformed npm pack inventory'],
    ['invalid file entry', { ...packRecord, files: [{ path: 'dist/cli.js', size: -1, mode: 420 }] }, 'Malformed npm pack inventory'],
    ['wrong filename', { ...packRecord, filename: 'other.tgz' }, 'Unexpected npm pack filename'],
    ['missing filename', { ...packRecord, filename: undefined }, 'Unexpected npm pack filename'],
    ['traversal filename', { ...packRecord, filename: '../' + packRecord.filename }, 'Unexpected npm pack filename'],
    ['absolute filename', { ...packRecord, filename: path.resolve(packRecord.filename) }, 'Unexpected npm pack filename'],
    ['nested filename', { ...packRecord, filename: 'archive/' + packRecord.filename }, 'Unexpected npm pack filename'],
    ['wrong count', { ...packRecord, entryCount: 59 }, 'Inconsistent npm pack entryCount'],
  ])('rejects %s', (_label, record, message) => {
    expect(() => harness.normalizePackResult(JSON.stringify([record]), expectedPackage)).toThrow(message)
  })

  it.each([
    ['wrong key', { other: packRecord }, 'Unexpected npm pack package key'],
    ['multiple keyed records', { [expectedPackage.name]: packRecord, other: packRecord }, 'exactly one'],
    ['multiple array records', [packRecord, packRecord], 'exactly one'],
    ['empty array', [], 'exactly one'],
    ['empty object', {}, 'exactly one'],
  ])('rejects %s', (_label, response, message) => {
    expect(() => harness.normalizePackResult(JSON.stringify(response), expectedPackage)).toThrow(message)
  })

  it('rejects malformed JSON and a private entry in a well-formed inventory', () => {
    expect(() => harness.normalizePackResult('{', expectedPackage)).toThrow(SyntaxError)
    const files = [...packRecord.files.slice(0, -1), { path: 'tests/private.rs', size: 1, mode: 420 }]
    const normalized = harness.normalizePackResult(JSON.stringify([{ ...packRecord, files }]), expectedPackage)
    expect(() => harness.verifyInventory(normalized.files)).toThrow('Private package entry')
  })

  it('rejects another run?s archive and reports incorrect digests independently', () => {
    const owner = harness.newRun(root, 'tests')
    const outside = harness.newRun(root, 'tests')
    const tarball = path.join(outside, packRecord.filename)
    fs.writeFileSync(tarball, archiveBytes, { flag: 'wx' })
    expect(() => harness.verifyPackArchive(owner, {
      ...packRecord, filename: path.relative(owner, tarball),
    })).toThrow('Path outside task owner')
    expect(() => harness.verifyPackArchive(outside, { ...packRecord, shasum: '0'.repeat(40) })).toThrow('shasum mismatch')
    expect(() => harness.verifyPackArchive(outside, {
      ...packRecord, integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
    })).toThrow('integrity mismatch')
    expect(() => harness.verifyPackArchive(outside, { ...packRecord, integrity: 'md5-AAAA' })).toThrow('Unsupported')
  })
})

describe('B15 installed-package qualification boundaries', () => {
  it('uses a short task-contained TEMP alias without overwriting an existing owner', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
    const script = workflow.match(/- name: Prepare B15 task environment\s+run: node -e "([^\r\n]+)"/)?.[1]
    expect(script).toBeDefined()
    const run = harness.newRun(root, 'tests'), checkout = path.join(run, 'checkout'), envFile = path.join(run, 'github-env')
    fs.mkdirSync(checkout)
    const invoke = () => spawnSync(process.execPath, ['--eval', script!], {
      cwd: checkout, windowsHide: true, encoding: 'utf8', env: { ...process.env, GITHUB_ENV: envFile },
    })
    const result = invoke()
    expect(result.status, result.stderr).toBe(0)
    const alias = path.join(checkout, '.my-dev-kit-workflow/b15-tmp')
    const target = path.join(checkout, harness.taskRoot, 'tests/temp')
    expect(fs.realpathSync(alias)).toBe(fs.realpathSync(target))
    const environment = fs.readFileSync(envFile, 'utf8')
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) expect(environment).toContain(`${name}=${alias}\n`)
    expect(invoke().status).not.toBe(0)
    expect(fs.realpathSync(alias)).toBe(fs.realpathSync(target))
    for (const prefix of ['/home/runner/work/my-dev-kit/my-dev-kit', '/Users/runner/work/my-dev-kit/my-dev-kit']) {
      expect(Buffer.byteLength(path.posix.join(prefix, '.my-dev-kit-workflow/b15-tmp/tsx-1001/123456.pipe'))).toBeLessThan(100)
    }
  })

  it('accepts exactly the eight approved public Rust example files in the 60-file inventory and nothing else private', () => {
    const base = ['dist/cli.js', 'dist/assets/tree-sitter-rust-orchard.wasm', 'dist/assets/tree-sitter-rust-orchard.LICENSE', ...Array.from({ length: 49 }, (_, n) => `docs/f${n}.md`)]
    const inventory = (names: string[]) => names.map(path => ({ path }))
    const example = harness.publicRustExample as string[]
    expect(example).toHaveLength(8)
    expect(() => harness.verifyInventory(inventory([...base, ...example]))).not.toThrow()
    // A missing approved file, a duplicate, an unapproved sibling under the same tests/ directory and a Cargo.lock are all rejected.
    expect(() => harness.verifyInventory(inventory([...base, ...example.slice(1), 'docs/extra.md']))).toThrow('Expected exactly one')
    expect(() => harness.verifyInventory(inventory([...base.slice(0, -1), ...example, example[0]]))).toThrow('Expected exactly one')
    expect(() => harness.verifyInventory(inventory([...base, ...example.slice(0, 7), 'examples/basic-rust-workspace/crates/core/tests/other.rs']))).toThrow('Private package entry')
    expect(() => harness.verifyInventory(inventory([...base, ...example.slice(0, 7), 'tests/private.rs']))).toThrow('Private package entry')
  })

  it('does not accept argument rejection as source-containment evidence', () => {
    expect(() => harness.assertSourceRejected({ status: 2, stderr: '--start is required when --end is provided.' }, 'escape')).toThrow('did not exercise containment')
    expect(() => harness.assertSourceRejected({ status: 0, stdout: 'excluded source', stderr: '' }, 'escape')).toThrow('returned excluded content')
    expect(() => harness.assertSourceRejected({ status: 2, stderr: 'File path escapes the indexed project root' }, 'escape')).not.toThrow()
  })
  it('accepts its checkout identity and rejects another script root', () => {
    const script = path.resolve('scripts/qualification/v114RustMatrix.mjs')
    expect(() => harness.verifyCheckout(root, script)).not.toThrow()
    if (process.platform === 'win32') expect(() => harness.verifyCheckout(root.toUpperCase(), script)).not.toThrow()
    expect(() => harness.verifyCheckout(path.resolve('tests'), script)).toThrow('committed checkout harness')
  })
  it('rejects lexical escape and owner root aliases', () => {
    expect(() => harness.contained(root, path.join(root, '..', 'outside'))).toThrow('outside task owner')
    expect(() => harness.contained(root, root)).toThrow('outside task owner')
  })

  it('preserves earlier runs and allocates numbered task-owned children', () => {
    const first = harness.newRun(root, 'tests'), second = harness.newRun(root, 'tests')
    expect(first).not.toBe(second)
    expect(fs.existsSync(first)).toBe(true)
    expect(second.startsWith(path.join(root, harness.taskRoot, 'tests'))).toBe(true)
  })

  it('rejects realpath escape through directory links', () => {
    const run = harness.newRun(root, 'tests'), owner = path.join(run, 'owner'), outside = path.join(run, 'outside')
    fs.mkdirSync(owner); fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(owner, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => harness.contained(owner, path.join(owner, 'link', 'new-file'))).toThrow('Symlink escapes')
  })

  it('verifies every pinned source/license blob and detects corruption', () => {
    const fixture = path.resolve('tests/fixtures/v114-language/rust/F14-licensed-corpus/async-service')
    expect(harness.verifyPinned(fixture)).toHaveLength(9)
    expect(() => harness.verifyPinned(fixture, fs.readFileSync(path.join(fixture, 'SOURCE.md'), 'utf8'), () => Buffer.from('corrupted'))).toThrow('Pinned size')
  })

  it('rejects private package data and missing assets', () => {
    expect(() => harness.verifyInventory(Array.from({ length: 60 }, () => ({ path: 'reports/private.md' })))).toThrow('Private package entry')
    expect(() => harness.verifyInventory(Array.from({ length: 60 }, () => ({ path: 'README.md' })))).toThrow('Missing dist/cli.js')
  })

  it('rejects duplicate identities, dangling endpoints and deferred calls', () => {
    const graph = { schemaVersion: '1.1.0', nodes: [{ id: 'a' }], edges: [] }
    expect(() => harness.graphIntegrity(graph)).not.toThrow()
    expect(() => harness.graphIntegrity({ ...graph, nodes: [{ id: 'a' }, { id: 'a' }] })).toThrow('Duplicate graph node')
    expect(() => harness.graphIntegrity({ ...graph, edges: [{ id: 'e', source: 'a', target: 'missing' }] })).toThrow('Dangling endpoint')
    expect(() => harness.graphIntegrity({ ...graph, edges: [{ id: 'e', source: 'a', target: 'a', kind: 'calls' }] })).toThrow('Deferred Rust call')
  })

  it.each([
    "require('node:child_process').spawnSync('cargo', ['--version'])",
    "require('node:child_process').execFileSync('git', ['status'])",
    "require('node:https').get('https://example.invalid')",
    "fetch('https://example.invalid')",
  ])('guards the actual Node child before forbidden operation: %s', expression => {
    const run = harness.newRun(root, 'tests'), guard = path.join(run, 'guard.cjs')
    const attempts = path.join(run, 'attempts.txt'), telemetry = path.join(run, 'resources.json')
    fs.writeFileSync(guard, harness.guardSource, { flag: 'wx' })
    const result = spawnSync(process.execPath, ['--require', guard, '--eval', expression], {
      windowsHide: true, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', B15_ATTEMPTS: attempts, B15_TELEMETRY: telemetry, TEMP: run, TMP: run, TMPDIR: run },
    })
    expect(result.status).not.toBe(0)
    expect(fs.readFileSync(attempts, 'utf8')).toMatch(/child_process|https|fetch/)
    expect(JSON.parse(fs.readFileSync(telemetry, 'utf8')).maxRSSKiB).toBeGreaterThan(0)
  })

  it('keeps only the exact optional Git freshness probe unavailable without executing it', () => {
    const run = harness.newRun(root, 'tests'), guard = path.join(run, 'guard.cjs'), attempts = path.join(run, 'attempts.txt'), telemetry = path.join(run, 'resources.json')
    fs.writeFileSync(guard, harness.guardSource, { flag: 'wx' })
    const result = spawnSync(process.execPath, ['--require', guard, '--eval', "require('node:child_process').execFileSync('git',['rev-parse','HEAD'])"], {
      windowsHide: true, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', B15_ATTEMPTS: attempts, B15_TELEMETRY: telemetry, TEMP: run, TMP: run, TMPDIR: run },
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('optional Git provenance unavailable')
    expect(fs.existsSync(attempts)).toBe(false)
    expect(JSON.parse(fs.readFileSync(telemetry, 'utf8')).blockedProvenanceProbes).toBe(1)
  })
})
