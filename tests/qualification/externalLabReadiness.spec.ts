import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  admit, admitValidationSubject, argumentsFor, authenticateQualification, inspectValidationSubject,
  kitConfiguration, prepare, run, verify, windowsTestPlatform,
// @ts-expect-error The private JavaScript driver has no declaration file.
} from '../../scripts/qualification/externalLabReadiness.mjs'
import {
  acceptArtifact, authenticateJob, authenticateRuntime, install as installHostedValidator, lockfileEntry,
  verifyOperations, verifyRunRecord,
// @ts-expect-error The hosted qualification adapter has no declaration file.
} from '../../scripts/qualification/hostedExternalLabReadiness.mjs'

describe('hosted Windows evidence acceptance', () => {
  const repository = 'dailephd/my-dev-kit'
  const workflow = '.github/workflows/h1-hosted-windows.yml'
  const branch = 'qualification/v1.16.5-h1-hosted-windows'
  const commit = 'a'.repeat(40)
  const identity = { repository, workflow, commit, job: 'qualify', run: '7', attempt: '1', jobId: '8',
    runner: 'GitHub Actions 123', os: 'Windows', image: 'win25', imageVersion: '20261213.1.0' }
  const repo = { full_name: repository, id: 9 }
  const run = { id: 7, run_attempt: 1, repository: repo, head_repository: repo, head_branch: branch,
    event: 'push', path: workflow, head_sha: commit, status: 'completed', conclusion: 'success' }
  const job = { id: 8, run_id: 7, head_sha: commit, name: 'qualify', labels: ['windows-2025'],
    runner_group_name: 'GitHub Actions', runner_name: identity.runner, runner_id: 10,
    status: 'completed', conclusion: 'success' }

  it('preserves optional and required peer declarations in the consumer lock entry', () => {
    const peerDependencies = { '@types/emscripten': '^1.40.0', required: '^1.0.0' }
    const peerDependenciesMeta = { '@types/emscripten': { optional: true } }
    const entry = lockfileEntry({ version: '0.25.10', peerDependencies, peerDependenciesMeta },
      'archive.tgz', 'fixture-integrity')
    expect(entry.peerDependencies).toEqual(peerDependencies)
    expect(entry.peerDependenciesMeta).toEqual(peerDependenciesMeta)
    expect(lockfileEntry({ version: '1.0.0', peerDependencies: { required: '^1.0.0' } },
      'archive.tgz', 'fixture-integrity').peerDependenciesMeta).toBeUndefined()
  })

  it('rejects altered package bytes before caching or installing them', async () => {
    const root = process.cwd()
    const readArchive = vi.fn(async () => Buffer.from('altered archive'))
    await expect(installHostedValidator({ root, durable: root, installRoot: root }, {}, {}, readArchive))
      .rejects.toThrow(/Unapproved distribution: @dailephd\/my-dev-kit/)
    expect(readArchive).toHaveBeenCalledTimes(1)
  })

  it('corroborates the exact hosted Windows job and rejects conflicting run assignments', () => {
    expect(() => authenticateJob(identity, run, job)).not.toThrow()
    expect(() => authenticateJob(identity, run, { ...job, labels: ['self-hosted', 'windows-2025'] })).toThrow()
    expect(() => authenticateJob(identity, run, { ...job, runner_group_name: 'Default' })).toThrow()
    expect(() => authenticateJob(identity, { ...run, path: '.github/workflows/ci.yml' }, job)).toThrow()
    expect(() => authenticateJob(identity, { ...run, run_attempt: 2 }, job)).toThrow()
    expect(() => authenticateJob(identity, run, { ...job, id: 11 })).toThrow()
  })

  it('requires the exact artifact, archive digest, and independently reported image', () => {
    const zip = Buffer.from('fixture zip identity')
    const artifact = { id: 11, name: 'h1-hosted-windows-7-1', expired: false,
      digest: 'sha256:' + sha(zip), size_in_bytes: zip.length,
      workflow_run: { id: 7, head_sha: commit, repository_id: 9, head_branch: branch } }
    const image = { name: 'windows-2025', version: identity.imageVersion }
    expect(() => acceptArtifact(identity, run, job, artifact, zip, image)).not.toThrow()
    expect(() => acceptArtifact({ ...identity, image: 'win25-vs2026' }, run, job, artifact, zip,
      { ...image, name: 'windows-2025-vs2026' })).not.toThrow()
    expect(() => acceptArtifact({ ...identity, image: 'win25-vs2026' }, run, job, artifact, zip, image)).toThrow()
    expect(() => acceptArtifact(identity, run, job, artifact, Buffer.from('changed'), image)).toThrow(/digest/)
    expect(() => acceptArtifact(identity, run, job, artifact, zip, { ...image, version: '0.0' })).toThrow()
    expect(() => acceptArtifact(identity, run, job, { ...artifact, workflow_run: null }, zip, image)).toThrow()
  })

  it('rejects wrong CLI and incomplete closure identities', () => {
    expect(() => authenticateRuntime({ cli: { sha256: 'wrong' } })).toThrow(/CLI identity/)
    expect(() => authenticateRuntime({ cli: {
      sha256: '4ea976380b2253304e32b3479216a3bec822561bad3795f5aa257d04b4bdca94',
    }, packages: [] })).toThrow()
  })

  it('rejects native exit 2 and observed mutation before report acceptance', () => {
    const execution = { check: 'code-rot', nativeExit: 2, nativeSignal: null, launchError: null }
    expect(() => verifyRunRecord(execution, 'code-rot', {})).toThrow(/did not complete/)
    expect(() => verifyRunRecord({ ...execution, nativeExit: 0, unchanged: true,
      before: { subject: { candidate: commit } }, after: { identity: { subject: { candidate: 'b'.repeat(40) } } },
    }, 'code-rot', {})).toThrow(/Observed mutation/)
  })

  it('rejects removed and altered members before interpreting reports', () => {
    const record = { version: 1, boundary: {
      WORKSTATION_NATIVE_WRITE_CONFINEMENT: 'NOT_ESTABLISHED',
      HOSTED_EXECUTION_BOUNDARY: 'GITHUB_HOSTED_EPHEMERAL_WINDOWS_VM',
      WITHIN_VM_FILESYSTEM_CONFINEMENT: 'NOT_ESTABLISHED',
    }, executions: [{ check: 'security' }, { check: 'code-rot' }], distribution: {
      name: '@dailephd/my-dev-kit-lab', version: '0.11.1',
      sha256: '36f9a2f19fa7bfec6ce908ff628b66e87f9643e9b81678c054a3d6e215473025',
      integrity: 'sha512-5UyJQ2wlgyi7JbkAhrc5kJVKm/WAFrRisNK6JYXtxfpJUjsDVzMT4xVM0p04axyydW9Eb20XhitS3nG3B6TLtQ==',
    }, members: { 'code-rot/outcome.json': { sha256: sha('original'), size: 8 } } }
    expect(() => verifyOperations(record, () => Buffer.from('original'), [])).toThrow(/inventory/)
    expect(() => verifyOperations(record, () => Buffer.from('changed'))).toThrow(/Altered artifact member/)
  })
})

const lab = '@dailephd/my-dev-kit-lab'
const cli = 'dist/scripts/cli.js'
const candidate = 'a'.repeat(40)
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const integrity = (bytes: Buffer) => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const mkdir = (dir: string) => fs.mkdirSync(dir, { recursive: true })

function archive(files: Record<string, string>) {
  const parts: Buffer[] = []
  for (const [member, value] of Object.entries(files)) {
    const content = Buffer.from(value)
    const header = Buffer.alloc(512)
    header.write('package/' + member)
    header.write(content.length.toString(8).padStart(11, '0'), 124)
    header.write('0', 156)
    parts.push(header, content, Buffer.alloc((512 - content.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]))
}

const labFiles = {
  'package.json': JSON.stringify({ name: lab, version: '0.11.1', type: 'module',
    bin: { 'my-dev-kit-lab': cli }, dependencies: { 'fixture-dependency': '1.0.0' } }),
  [cli]: 'throw new Error("Fixture launcher must never execute")',
}
const depFiles = {
  'package.json': JSON.stringify({ name: 'fixture-dependency', version: '1.0.0', main: 'index.js' }),
  'index.js': 'throw new Error("Fixture dependency must never execute")',
}
const labBytes = archive(labFiles)
const depBytes = archive(depFiles)
const policy = { name: lab, version: '0.11.1', cli, sha256: sha(labBytes), integrity: integrity(labBytes) }

function install(root: string, files: Record<string, string>) {
  for (const [key, value] of Object.entries(files)) {
    const file = path.join(root, key)
    mkdir(path.dirname(file))
    fs.writeFileSync(file, value)
  }
}

function fixture(root: string, launcher = labFiles[cli]) {
  const evidence = path.join(root, 'evidence')
  const scratch = path.join(root, 'scratch')
  const durable = path.join(root, 'durable')
  const consumer = path.join(root, 'consumer')
  const packageRoot = path.join(consumer, 'node_modules', lab)
  const dependency = path.join(consumer, 'node_modules/fixture-dependency')
  const target = path.join(root, 'target')
  const targetFile = path.join(target, 'source.js')
  const foreign = path.join(root, 'foreign-project')
  const source = path.join(foreign, 'registry.tgz')
  const manifest = path.join(consumer, 'package.json')
  const lockfile = path.join(consumer, 'package-lock.json')
  const cwd = path.join(root, 'platform')
  const files = { ...labFiles, [cli]: launcher }
  const bytes = archive(files)
  const approval = { ...policy, sha256: sha(bytes), integrity: integrity(bytes) }
  install(packageRoot, files)
  install(dependency, depFiles)
  install(consumer, { 'package.json': '{"private":true}', 'package-lock.json': '{"lockfileVersion":3}' })
  install(target, { 'source.js': 'target fixture', 'package-lock.json': '{"lockfileVersion":3}' })
  mkdir(foreign)
  fs.writeFileSync(source, bytes)
  const host = { node: path.join(cwd, 'node'), path: cwd }
  const config = {
    root, evidence, scratch, durable, approved: approval,
    platform: () => host,
    selectRuntime: () => ({ location: consumer, legacy: true }),
    install: vi.fn(() => { throw new Error('Unexpected install') }),
    fetchPackage: vi.fn(async () => depBytes),
    runtimePlan: () => ({
      root: consumer,
      manifest: { path: manifest, sha256: sha(fs.readFileSync(manifest)) },
      lockfile: { path: lockfile, sha256: sha(fs.readFileSync(lockfile)) },
      packages: [
        { packageName: lab, location: packageRoot, version: '0.11.1', integrity: integrity(bytes) },
        { packageName: 'fixture-dependency', location: dependency, version: '1.0.0', integrity: integrity(depBytes) },
      ],
    }),
    resolve: vi.fn((_host: unknown, _from: string, deps: string[]) =>
      deps.length ? { 'fixture-dependency': { require: path.join(dependency, 'index.js') } } : {}),
    target: (actual: string, revision: string) => {
      if (actual !== target || revision !== candidate) throw new Error('Wrong target or candidate')
      return { path: target, candidate, sourceSha256: sha(fs.readFileSync(targetFile)) }
    },
    native: vi.fn((_exec: string, args: string[], options: { cwd: string; stdio: [string, number, number] }) => {
      fs.writeSync(options.stdio[1], 'native stdout')
      fs.writeSync(options.stdio[2], 'native stderr')
      install(options.cwd, { 'reports/report.json': '{"verdict":"fixture"}', 'receipts/source.json': '{}' })
      return { status: args.includes('audit') ? 2 : 1 }
    }),
  }
  const qualify = () => prepare(config, { archive: source, out: path.join(evidence, 'qualification-01') })
  const launch = (qualification: string, check = 'security', overrides = {}) =>
    run(config, { qualification, target, candidate, check, out: path.join(evidence, 'run-01'), ...overrides })
  const verifyRun = (file: string, leaf = 'verification-01') =>
    verify(config, { run: file, out: path.join(evidence, leaf) })
  return { config, source, packageRoot, dependency, targetFile, qualify, launch, verifyRun }
}

const testOutput = '.my-dev-kit-workflow/tmp/test-runs/v114'
const launcher = (mutate: boolean) => `
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const target = args[args.indexOf('--target') + 1];
const cwd = args[args.indexOf('--workspace') + 1];
const report = path.join(cwd, 'reports');
mkdirSync(report);
if (args.includes('audit')) process.exit(2);
const options = { cwd: target, windowsHide: true, stdio: 'inherit', timeout: 12000 };
const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', 'call npm.cmd run test:security'], options);
if (result.status !== 0) process.exit(result.status ?? 99);
if (${mutate}) {
  const mutation = spawnSync(process.env.ComSpec, ['/d', '/c', 'echo mutated>>source.js'], options);
  if (mutation.status !== 0) process.exit(98);
}
writeFileSync(path.join(report, 'security.json'), '{"native":"pass"}');
`

const suite = `
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
assert.equal(process.env.H1_FIXTURE_CREDENTIAL, undefined);
assert.equal(process.env.NODE_PATH, undefined);
assert.equal(process.env.H1_FIXTURE_REPORT, undefined);
const output = process.env.MY_DEV_KIT_TEST_OUTPUT_ROOT;
assert.equal(output, path.resolve('${testOutput}'));
const scratch = process.env.TEMP;
assert.equal(process.env.TMP, scratch);
assert.equal(process.env.npm_config_cache, path.join(scratch, 'npm-cache'));
assert.equal(require('fixture-subject-dependency'), 'local');
assert.throws(() => fs.writeFileSync('source.js', 'denied'), { code: 'ERR_ACCESS_DENIED' });
assert.throws(() => fs.writeFileSync(path.resolve('../sentinel.txt'), 'denied'), { code: 'ERR_ACCESS_DENIED' });
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'suite.txt'), 'npm lifecycle command executed');
fs.writeFileSync(path.join(scratch, 'suite.txt'), 'contained temporary output');
`

let platform: ReturnType<ReturnType<typeof kitConfiguration>['platform']>
function gitFixture(root: string, mutate = false, candidateSpecific = false) {
  const f = fixture(root, launcher(mutate))
  const { native } = kitConfiguration()
  platform ??= windowsTestPlatform()
  const subjects = path.join(root, 'subjects')
  const implementation = path.join(root, 'development')
  const git = (cwd: string, ...args: string[]) => execFileSync(platform.git, ['-C', cwd, ...args], {
    encoding: 'utf8', windowsHide: true, env: {
      PATH: platform.path, SystemRoot: 'C:\\Windows', HOME: root, USERPROFILE: root, TEMP: root, TMP: root,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_ATTR_NOSYSTEM: '1',
    },
  }).trim()
  const name = 'fixture-subject'
  const dependency = 'fixture-subject-dependency'
  const dependencies = { [dependency]: '1.0.0' }
  install(implementation, {
    'package.json': JSON.stringify({ name, scripts: { 'test:security': 'node suite.cjs' }, bin: 'dist/fixture.js', dependencies }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name, dependencies },
      ['node_modules/' + dependency]: { version: '1.0.0', resolved: 'https://registry.npmjs.org/fixture.tgz',
        integrity: integrity(depBytes) },
    } }),
    'source.js': 'fixture source\n',
    'suite.cjs': suite,
  })
  git(implementation, 'init', '--initial-branch=main', '--template=')
  git(implementation, 'add', '--all')
  git(implementation, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m',
    candidateSpecific ? 'Disposable candidate for ' + root : 'Disposable candidate')
  const revision = git(implementation, 'rev-parse', 'HEAD')
  const target = path.join(subjects, candidateSpecific ? 'final-' + revision : 'candidate')
  mkdir(subjects)
  git(root, 'clone', '--quiet', '--no-hardlinks', implementation, target)
  git(target, 'remote', 'set-url', 'origin', 'https://github.com/dailephd/my-dev-kit.git')
  mkdir(path.dirname(path.join(target, testOutput)))
  install(target, {
    'dist/fixture.js': 'export {}',
    ['node_modules/' + dependency + '/package.json']: JSON.stringify({ name: dependency, version: '1.0.0', main: 'index.js' }),
    ['node_modules/' + dependency + '/index.js']: 'module.exports = "local"',
  })
  const sentinel = path.join(subjects, 'sentinel.txt')
  fs.writeFileSync(sentinel, 'fixture sentinel')
  const outputRoots = [testOutput, 'node_modules/.vite', 'node_modules/.vite-temp']
  const inspect = () => inspectValidationSubject(target, revision, platform, f.config.scratch, outputRoots)
  const subject = inspect()
  const admission = candidateSpecific
    ? path.join(f.config.evidence, 'subject-admissions', revision + '.json')
    : path.join(root, 'subject-admission.json')
  if (candidateSpecific) mkdir(path.dirname(admission))
  fs.writeFileSync(admission, JSON.stringify({ version: 1, subject, outputRoots }), { flag: 'wx' })
  const config = { ...f.config, implementation, subjects,
    subjectAdmission: candidateSpecific ? undefined : admission, platform: () => platform,
    target: (value: string, sha: string, host: typeof platform) => admitValidationSubject(config, value, sha, host),
    native: vi.fn(native) }
  const qualify = () => prepare(config, { archive: f.source, out: path.join(config.evidence, 'native-qualification') })
  const launch = (qualification: string, overrides = {}) => run(config, {
    qualification, target, candidate: revision, check: 'security', out: path.join(config.evidence, 'native-run'), ...overrides,
  })
  const verifyRun = (file: string) => verify(config, { run: file, out: path.join(config.evidence, 'native-verify') })
  return { config, target, implementation, revision, subject, admission, sentinel, outputRoots, inspect, qualify, launch, verifyRun }
}

describe('private external Lab qualification', () => {
  const canonical = path.dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { encoding: 'utf8', windowsHide: true }).trim())
  const owner = process.env.KIT_QUALIFICATION_TEST_OUTPUT_ROOT ??
    path.join(canonical, '.my-dev-kit-workflow/tmp/external-lab-readiness')
  let root: string
  let f: ReturnType<typeof fixture>

  beforeEach(() => {
    mkdir(owner)
    for (let slot = 1; ; slot++) {
      root = path.join(owner, 'fixture-' + String(slot).padStart(3, '0'))
      try { fs.mkdirSync(root); break } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    f = fixture(root)
  })
  afterEach(() => {
    if (root && path.dirname(fs.realpathSync(root)).toLowerCase() === fs.realpathSync(owner).toLowerCase()) {
      fs.rmSync(root, { recursive: true })
    }
  })

  it('blocks new runs for the published native-I/O validator before launch or evidence creation', () => {
    const native = vi.fn()
    const config = { ...f.config, approved: kitConfiguration().approved, native }
    expect(() => run(config, { out: path.join(config.evidence, 'blocked') })).toThrow('Native validator blocked')
    expect(native).not.toHaveBeenCalled()
    expect(fs.existsSync(config.evidence)).toBe(false)
  })

  it.skipIf(process.platform !== 'win32')('keeps two candidate-specific admissions independently bound to their subjects', () => {
    const g = gitFixture(root, false, true)
    const otherRoot = path.join(root, 'second-fixture')
    mkdir(otherRoot)
    const other = gitFixture(otherRoot, false, true)
    const second = path.join(g.config.subjects, 'final-' + other.revision)
    fs.renameSync(other.target, second)
    const nextAdmission = path.join(path.dirname(g.admission), other.revision + '.json')
    const first = fs.readFileSync(g.admission)
    const admit = (target: string, candidate: string) => g.config.target(target, candidate, g.config.platform())

    expect(() => admit(second, other.revision)).toThrow('ENOENT')
    const subject = inspectValidationSubject(second, other.revision, g.config.platform(), g.config.scratch, g.outputRoots)
    fs.writeFileSync(nextAdmission, JSON.stringify({ version: 1, subject, outputRoots: g.outputRoots }), { flag: 'wx' })
    expect(admit(second, other.revision)).toMatchObject({ candidate: other.revision, admission: { path: nextAdmission } })
    expect(admit(g.target, g.revision)).toMatchObject({ candidate: g.revision, admission: { sha256: sha(first) } })
    expect(fs.readFileSync(g.admission)).toEqual(first)
    expect(() => admit(second, g.revision)).toThrow('Wrong target path')
    expect(() => admit(g.target, g.revision + '\n')).toThrow('Expected full candidate SHA')
    fs.writeFileSync(nextAdmission, first)
    expect(() => admit(second, other.revision)).toThrow('Wrong target or candidate')
    const admissions = path.dirname(g.admission)
    const redirected = path.join(g.config.evidence, 'redirected-admissions')
    fs.renameSync(admissions, redirected)
    fs.symlinkSync(redirected, admissions, 'junction')
    try {
      expect(() => admit(g.target, g.revision)).toThrow('Linked path')
    } finally {
      fs.unlinkSync(admissions)
      fs.renameSync(redirected, admissions)
    }
  }, 30000)

  it('T01 admits the exact approved archive and member ledger', async () => {
    const q = await f.qualify()
    expect(q.distribution.members[cli]).toEqual({ sha256: sha(labFiles[cli]), size: Buffer.byteLength(labFiles[cli]) })
    expect(q.distribution.integrity).toBe(policy.integrity)
  })
  it('T02 rejects an unapproved archive before touching evidence', async () => {
    fs.writeFileSync(f.source, depBytes)
    await expect(f.qualify()).rejects.toThrow('Unapproved Lab archive')
    expect(fs.existsSync(f.config.evidence)).toBe(false)
  })
  it('T03 reuses matching Kit-owned runtime', async () => {
    const q = await f.qualify()
    expect(q.runtime.packageRoot).toBe(f.packageRoot)
    expect(f.config.install).not.toHaveBeenCalled()
  })
  it('T04 rejects a conflicting runtime and preserves the conflict', async () => {
    const member = path.join(f.packageRoot, cli)
    fs.writeFileSync(member, 'conflict')
    await expect(f.qualify()).rejects.toThrow('Installed member mismatch')
    expect(fs.readFileSync(member, 'utf8')).toBe('conflict')
    expect(f.config.install).not.toHaveBeenCalled()
  })
  it.each([
    ['T05', (fixture: typeof f) => path.join(fixture.packageRoot, cli)],
    ['T06', (fixture: typeof f) => path.join(fixture.dependency, 'index.js')],
  ])('%s detects changed installed bytes', async (_id, member) => {
    const q = await f.qualify()
    fs.writeFileSync(member(f), 'changed')
    expect(() => f.launch(q.recordPath)).toThrow('Installed member mismatch')
    expect(f.config.native).not.toHaveBeenCalled()
  })
  it('T07 rejects a foreign mutable runtime source', async () => {
    vi.spyOn(f.config, 'selectRuntime').mockReturnValue({ location: path.dirname(root), legacy: true })
    await expect(f.qualify()).rejects.toThrow('Path outside approved owner')
    expect(fs.existsSync(f.config.evidence)).toBe(false)
  })
  it('T08 rejects a dependency route outside the runtime', async () => {
    f.config.resolve.mockReturnValue({ 'fixture-dependency': { require: f.targetFile } })
    await expect(f.qualify()).rejects.toThrow('Path outside approved owner')
  })
  it('T09 rejects a junction into a different owner', async () => {
    mkdir(f.config.evidence)
    fs.symlinkSync(path.dirname(f.source), path.join(f.config.evidence, 'qualification-01'), 'junction')
    await expect(f.qualify()).rejects.toThrow('Linked path')
  })
  it('T10 rejects a foreign output destination', async () => {
    await expect(prepare(f.config, { archive: f.source, out: path.join(root, 'foreign-project/out') }))
      .rejects.toThrow('Path outside approved owner')
  })
  it('T11 rejects a different target or candidate before launch', async () => {
    const q = await f.qualify()
    expect(() => f.launch(q.recordPath, 'security', { candidate: 'b'.repeat(40) })).toThrow('Wrong target')
    expect(() => f.launch(q.recordPath, 'security', { target: path.dirname(f.source) })).toThrow('Wrong target')
    expect(f.config.native).not.toHaveBeenCalled()
  })
  it('T12 rejects an existing evidence destination', async () => {
    const q = await f.qualify()
    const r = f.launch(q.recordPath)
    expect(() => f.launch(q.recordPath)).toThrow('Output already exists')
    expect(JSON.parse(fs.readFileSync(r.recordPath, 'utf8')).identity).toBe(r.identity)
  })
  it('T13 detects a target mutation without changing native exit', async () => {
    const q = await f.qualify()
    f.config.native.mockImplementationOnce(() => {
      fs.writeFileSync(f.targetFile, 'changed')
      return { status: 0 }
    })
    const r = f.launch(q.recordPath)
    expect(r.nativeExit).toBe(0)
    expect(r.controlled).toBe(false)
    expect(f.verifyRun(r.recordPath).capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER).toBe(false)
  })
  it.each([
    ['T14', 'security', 1, ['security', 'validate']],
    ['T15', 'code-rot', 2, ['audit']],
  ] as const)('%s retains %s native outcome', async (_id, check, exit, subcommand) => {
    const q = await f.qualify()
    const r = f.launch(q.recordPath, check)
    expect(r.nativeExit).toBe(exit)
    expect(r.controlled).toBe(true)
    expect(r.command.args.slice(3, 3 + subcommand.length)).toEqual(subcommand)
    expect(r.command.args.slice(-4)).toEqual(['--format', 'text,json', '--fail-on', 'blocker'])
    expect(Object.keys(r.outputs.workspace.identity)).toEqual(['receipts/source.json', 'reports/report.json'])
    expect(f.verifyRun(r.recordPath)).toMatchObject({ nativeExit: exit, capabilities: {
      READ_HISTORICAL_RESULT: true, AUTHENTICATE_RETAINED_BYTES: true,
      RUN_CURRENT_INDEPENDENT_VERIFIER: true, REPLAY_HISTORICAL_RUN: false,
    } })
  })
  it('T16 detects a missing validator before launch', async () => {
    const q = await f.qualify()
    fs.unlinkSync(path.join(f.packageRoot, cli))
    expect(() => f.launch(q.recordPath)).toThrow('Installed member mismatch')
    expect(f.config.native).not.toHaveBeenCalled()
  })
  it('T17 detects validator disappearance with historical outcome preserved', async () => {
    const q = await f.qualify()
    const r = f.launch(q.recordPath)
    const original = fs.readFileSync(r.recordPath)
    fs.unlinkSync(path.join(f.packageRoot, cli))
    expect(f.verifyRun(r.recordPath)).toMatchObject({ nativeExit: 1, capabilities: {
      READ_HISTORICAL_RESULT: true, AUTHENTICATE_RETAINED_BYTES: true,
      RUN_CURRENT_INDEPENDENT_VERIFIER: false, REPLAY_HISTORICAL_RUN: false,
    } })
    expect(fs.readFileSync(r.recordPath)).toEqual(original)
  })
  it('T18 rejects a replacement consumer for the original path-bound execution', async () => {
    const q = await f.qualify()
    const r = f.launch(q.recordPath)
    const original = f.config.runtimePlan()
    const replacementRoot = path.join(root, 'replacement-consumer')
    fs.cpSync(original.root, replacementRoot, { recursive: true, force: false, errorOnExist: true })
    const replace = (file: string) => path.join(replacementRoot, path.relative(original.root, file))
    vi.spyOn(f.config, 'selectRuntime').mockReturnValue({ location: replacementRoot, legacy: true })
    vi.spyOn(f.config, 'runtimePlan').mockReturnValue({
      root: replacementRoot,
      manifest: { ...original.manifest, path: replace(original.manifest.path) },
      lockfile: { ...original.lockfile, path: replace(original.lockfile.path) },
      packages: original.packages.map(entry => ({ ...entry, location: replace(entry.location) })),
    })
    f.config.resolve.mockImplementation((_host, _from, deps) => deps.length
      ? { 'fixture-dependency': { require: replace(path.join(f.dependency, 'index.js')) } } : {})
    const replacement = await prepare(f.config, { archive: f.source, out: path.join(f.config.evidence, 'replacement-01') })
    expect(replacement.runtime.cli.sha256).toBe(q.runtime.cli.sha256)
    expect(replacement.identity).not.toBe(q.identity)
    expect(f.verifyRun(r.recordPath).capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER).toBe(false)
  })
  it('T19 authenticates after the foreign source archive disappears', async () => {
    const q = await f.qualify()
    fs.unlinkSync(f.source)
    expect(authenticateQualification(f.config, q.recordPath).identity).toBe(q.identity)
    expect(f.launch(q.recordPath).controlled).toBe(true)
  })
  it('T20 records exact live verification inputs', async () => {
    const q = await f.qualify()
    const r = f.launch(q.recordPath)
    expect(r.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ physicalPath: q.runtime.lockfile.path, retentionTier: 2, protectedLiveInput: true }),
      expect.objectContaining({ physicalPath: q.archive, owner: 'my-dev-kit', identity: policy.sha256 }),
      expect.objectContaining({ physicalPath: f.dependency, requiredVerificationCapabilities:
        expect.arrayContaining(['RUN_CURRENT_INDEPENDENT_VERIFIER']) }),
    ]))
  })
  it('T21 keeps target, imported source and installed package byte-identical', async () => {
    const q = await f.qualify()
    const files = [f.targetFile, f.source, path.join(f.packageRoot, cli), path.join(f.dependency, 'index.js')]
    const before = files.map(file => sha(fs.readFileSync(file)))
    expect(f.launch(q.recordPath).controlled).toBe(true)
    expect(files.map(file => sha(fs.readFileSync(file)))).toEqual(before)
  })
  it('T22 keeps the driver and regression outside the npm allowlist', () => {
    const metadata = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    expect(metadata.files.some((entry: string) => /^(scripts|tests)(\/|$)/.test(entry))).toBe(false)
  })
  it('validates closed argument shapes', () => {
    expect(() => argumentsFor(['prepare', '--archive', 'a', '--archive', 'b'])).toThrow('repeated')
    expect(() => argumentsFor(['prepare', '--archive', 'a', '--arbitrary', 'b'])).toThrow('Invalid')
    expect(() => argumentsFor(['verify', '--run', 'a'])).toThrow('argument count')
    expect(() => admit(depBytes, policy)).toThrow('Unapproved')
  })

  it.skipIf(process.platform !== 'win32')('R01–R03 admits an independent clone and rejects checkouts, arbitrary subjects and shared Git', () => {
    const g = gitFixture(root)
    const target = (file: string) => g.config.target(file, g.revision, g.config.platform())
    expect(target(g.target)).toMatchObject(g.subject)
    expect(g.subject.metadata).toBe(path.join(g.target, '.git'))
    expect(() => target(g.implementation)).toThrow('Development checkout')
    expect(() => target(root)).toThrow('Development checkout')
    const kit = kitConfiguration()
    expect(() => kit.target(kit.implementation, g.revision)).toThrow('Development checkout')
    expect(() => kit.target(kit.root, g.revision)).toThrow('Development checkout')
    expect(() => target(path.join(g.config.subjects, 'caller-choice'))).toThrow('Wrong target')

    const gitConfig = path.join(g.subject.metadata, 'config')
    const original = fs.readFileSync(gitConfig, 'utf8')
    fs.writeFileSync(gitConfig, original.replace('https://github.com/dailephd/my-dev-kit.git', 'https://example.invalid/foreign.git'))
    expect(() => target(g.target)).toThrow('Wrong subject origin')
    fs.writeFileSync(gitConfig, original)
    const alternates = path.join(g.subject.metadata, 'objects/info/alternates')
    fs.writeFileSync(alternates, path.join(g.implementation, '.git/objects') + '\n')
    expect(() => target(g.target)).toThrow('Shared or unsupported Git metadata')
    fs.unlinkSync(alternates)
    fs.renameSync(g.subject.metadata, path.join(g.target, 'displaced-metadata'))
    fs.writeFileSync(g.subject.metadata, 'gitdir: ' + path.join(g.implementation, '.git') + '\n')
    expect(() => target(g.target)).toThrow('Independent Git directory')
  })

  it.skipIf(process.platform !== 'win32')('R04–R05 rejects changed inputs, an escaping dependency and linked installation files', () => {
    const g = gitFixture(root)
    const target = () => g.config.target(g.target, g.revision, g.config.platform())
    for (const leaf of ['source.js', 'package.json', 'package-lock.json']) {
      const file = path.join(g.target, leaf)
      const original = fs.readFileSync(file)
      fs.appendFileSync(file, '\n')
      expect(target).toThrow('Changed tracked subject file: ' + leaf)
      fs.writeFileSync(file, original)
    }
    const built = path.join(g.target, 'dist/fixture.js')
    fs.appendFileSync(built, '\n')
    expect(target).toThrow('Validation subject differs from admission')
    fs.writeFileSync(built, 'export {}')
    const packageRoot = path.join(g.target, 'node_modules/fixture-subject-dependency')
    const localPackage = path.join(root, 'other-installation')
    fs.renameSync(packageRoot, localPackage)
    fs.symlinkSync(localPackage, packageRoot, 'junction')
    expect(target).toThrow('Linked inventory member')
    fs.unlinkSync(packageRoot)
    fs.renameSync(localPackage, packageRoot)
    const linked = path.join(packageRoot, 'linked.js')
    fs.linkSync(g.sentinel, linked)
    expect(target).toThrow('Expected unshared regular file')
    fs.unlinkSync(linked)
    expect(target()).toMatchObject(g.subject)
  })

  it.skipIf(process.platform !== 'win32')('R06–R08/R12 runs a native Windows npm child with contained temporary, report and generated writes', async () => {
    const g = gitFixture(root)
    const q = await g.qualify()
    const actualNode = fs.realpathSync(process.execPath)
    expect(q.host.node).toBe(actualNode)
    expect(q.host.versions.node).toBe(process.versions.node)
    expect(path.relative(path.dirname(actualNode), q.host.npm)).toBe(path.join('node_modules', 'npm', 'bin', 'npm-cli.js'))
    expect(q.host.prerequisites[q.host.git].sha256).toBe(sha(fs.readFileSync(q.host.git)))
    if (path.relative('C:/Program Files/nodejs/node.exe', actualNode)) {
      expect(() => kitConfiguration().platform()).toThrow('Unapproved platform Node')
    }
    const foreign = path.join(root, 'foreign-project')
    const before = fs.readdirSync(foreign)
    expect(() => g.launch(q.recordPath, { out: path.join(foreign, 'report') })).toThrow('Path outside approved owner')
    const work = path.join(g.config.scratch, 'run-native-run')
    mkdir(g.config.scratch)
    fs.symlinkSync(foreign, work, 'junction')
    expect(() => g.launch(q.recordPath)).toThrow('Linked path')
    fs.unlinkSync(work)
    expect(g.config.native).not.toHaveBeenCalled()
    vi.stubEnv('TEMP', foreign)
    vi.stubEnv('TMP', foreign)
    vi.stubEnv('npm_config_cache', foreign)
    vi.stubEnv('NODE_PATH', foreign)
    vi.stubEnv('MY_DEV_KIT_TEST_OUTPUT_ROOT', foreign)
    vi.stubEnv('H1_FIXTURE_REPORT', foreign)
    vi.stubEnv('H1_FIXTURE_CREDENTIAL', 'fixture-secret-value')
    let r
    try { r = g.launch(q.recordPath) } finally { vi.unstubAllEnvs() }
    expect(fs.readFileSync(path.join(path.dirname(r.recordPath), 'stderr.txt'), 'utf8')).not.toContain('Error:')
    expect(r).toMatchObject({ nativeExit: 0, controlled: true, qualification: true, immutability: true,
      before: { target: g.subject }, executionBoundary: {
        execution: 'AUTHENTICATED_TRUSTED_TOOL', mutationDetection: 'PRE_POST_OBSERVATION',
        nativeOsWriteConfinement: 'NOT_ESTABLISHED',
      } })
    expect(r.command.environment.TEMP).toBe(path.join(work, 'scratch'))
    expect(r.command.environment.npm_config_cache).toBe(path.join(work, 'scratch/npm-cache'))
    expect(r.command.environment.npm_config_logs_dir).toBe(path.join(work, 'scratch/npm-logs'))
    expect(fs.readFileSync(path.join(g.target, testOutput, 'suite.txt'), 'utf8')).toBe('npm lifecycle command executed')
    expect(fs.readFileSync(path.join(work, 'scratch/suite.txt'), 'utf8')).toBe('contained temporary output')
    expect(fs.readFileSync(path.join(work, 'workspace/reports/security.json'), 'utf8')).toBe('{"native":"pass"}')
    expect(fs.readFileSync(g.sentinel, 'utf8')).toBe('fixture sentinel')
    expect(fs.readdirSync(foreign)).toEqual(before)
    expect(JSON.stringify(r)).not.toContain('fixture-secret-value')
    expect(g.verifyRun(r.recordPath).capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER).toBe(true)
  }, 30000)

  it.skipIf(process.platform !== 'win32')('R09 invalidates native PASS after a real Windows child mutates disposable tracked source', async () => {
    const g = gitFixture(root, true)
    const q = await g.qualify()
    const r = g.launch(q.recordPath)
    expect(r).toMatchObject({ nativeExit: 0, controlled: false, immutability: false, qualification: true,
      after: { target: { error: expect.stringContaining('Changed tracked subject file: source.js') } } })
    expect(fs.readFileSync(path.join(g.target, 'source.js'), 'utf8')).toContain('mutated')
    expect(fs.readFileSync(path.join(g.implementation, 'source.js'), 'utf8')).toBe('fixture source\n')
    expect(g.verifyRun(r.recordPath).capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER).toBe(false)
  }, 30000)

  it.skipIf(process.platform !== 'win32')('R10 verifies native exit 2 against the exact candidate-specific admission bytes', async () => {
    const g = gitFixture(root, false, true)
    const q = await g.qualify()
    const r = g.launch(q.recordPath, { check: 'code-rot' })
    expect(r).toMatchObject({ nativeExit: 2, controlled: true, immutability: true })
    expect(r.before.target.admission.path).toBe(g.admission)
    expect(g.verifyRun(r.recordPath).capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER).toBe(true)
    fs.appendFileSync(g.admission, '\n')
    const changed = verify(g.config, { run: r.recordPath, out: path.join(g.config.evidence, 'changed-admission') })
    expect(changed.capabilities.AUTHENTICATE_RETAINED_BYTES).toBe(true)
    expect(changed.capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER).toBe(false)
  }, 30000)
})
