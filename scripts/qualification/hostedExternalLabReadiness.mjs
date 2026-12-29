import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  admit, admitValidationSubject, archiveFor, attempt, digest, environment, fileIdentity, hash,
  inspectRuntime, inspectValidationSubject, invocation, ledger, native, owned, packageLedger,
  registryUrl, requireIntegrity, resolutionProbe, result, runtimePlan, windowsTestPlatform,
} from './externalLabReadiness.mjs'

const repository = 'dailephd/my-dev-kit'
const branch = 'qualification/v1.16.5-h1-hosted-windows'
const candidateBranch = 'fix/v1.16.5-facts03-readiness'
const candidateMode = 'CANDIDATE_READINESS'
const candidateOutputRoots = ['.my-dev-kit-workflow/tmp/test-runs/v114', 'node_modules/.vite', 'node_modules/.vite-temp']
const workflow = '.github/workflows/h1-hosted-windows.yml'
const jobName = 'qualify'
const lab = '@dailephd/my-dev-kit-lab'
const fixture = 'kit-c3-hosted-fixture'
const runnerImages = { win25: 'windows-2025', 'win25-vs2026': 'windows-2025-vs2026' }
const script = fileURLToPath(import.meta.url)
const ops = ['security', 'code-rot']
const boundary = {
  WORKSTATION_NATIVE_WRITE_CONFINEMENT: 'NOT_ESTABLISHED',
  HOSTED_EXECUTION_BOUNDARY: 'GITHUB_HOSTED_EPHEMERAL_WINDOWS_VM',
  WITHIN_VM_FILESYSTEM_CONFINEMENT: 'NOT_ESTABLISHED',
}
// Public registry identities from the accepted C1 installed closure, excluding Darwin-only fsevents.
const dependencies = {
  '@dailephd/my-dev-kit': ['1.16.1', '7815b246eaa12d82ba27c740796316dca99c8342f04ec2f0b9020387757392a6'],
  [lab]: ['0.11.1', '36f9a2f19fa7bfec6ce908ff628b66e87f9643e9b81678c054a3d6e215473025'],
  commander: ['12.1.0', '56affc6ddafe486f94b428ae2823d059cf60d4dae2f33eaaf1b1ec4306f73173'],
  playwright: ['1.60.0', 'a3b87b237e26894c869b7ae8e47e93addc7547c1b161429b4c110f0badd5bd61'],
  'playwright-core': ['1.60.0', '8b1df81ba75e90a41eb5c996350ea7ecc1c915ea643ec55138f91c949c5a25bf'],
  'smol-toml': ['1.9.1', '4ac8392f1918c22a4366be19047cf53aa42646077d4c711b2ef73263beefb172'],
  typescript: ['5.9.3', '10e108c9cf7d5f2879053dff18515fb405abf2ccef63eaaf017d9c571687a1d3'],
  'web-tree-sitter': ['0.25.10', '6636457aca5e6945fb73671362ae19c9c4e513bb516a53d58c4a2b4d12533e0f'],
}
const sha = /^[a-f0-9]{64}$/
const commitSha = /^[a-f0-9]{40}$/
const cliSha = '4ea976380b2253304e32b3479216a3bec822561bad3795f5aa257d04b4bdca94'
const qualifiedClosure = '342a538809fab77c437e8e3f65a1e0aa550986c21a8b6b18618ee67deb6299bb'
const mkdir = dir => { fs.mkdirSync(dir); return dir }
const write = (file, data) => fs.writeFileSync(file, data, { flag: 'wx' })
const writeJson = (file, data) => write(file, JSON.stringify(data, null, 2) + '\n')
const parse = bytes => JSON.parse(bytes.toString())
const itemIdentity = bytes => ({ sha256: hash(bytes), size: bytes.length })
const posInt = value => {
  assert(/^[1-9]\d*$/.test(String(value)), 'Expected a positive decimal GitHub identity')
  return String(value)
}
const gh = (...args) => {
  const child = native('gh.exe', args, {})
  assert.equal(child.status, 0, child.error?.message ?? String(child.stderr))
  return child.stdout
}
const api = endpoint => gh('api', '--hostname', 'github.com', '--allow-escape-sequences',
  'repos/' + repository + '/actions/' + endpoint)
const artifactName = (id, attempt) => 'h1-hosted-windows-' + id + '-' + attempt

function authenticateJob(identity, run, job) {
  assert(commitSha.test(identity.commit), 'Missing workflow commit')
  assert.equal(identity.repository, repository)
  assert.equal(identity.workflow, workflow)
  assert.equal(identity.job, jobName)
  assert.equal(identity.run, posInt(run.id))
  assert.equal(identity.attempt, posInt(run.run_attempt))
  assert.equal(identity.jobId, posInt(job.id))
  assert.equal(run.repository?.full_name, repository)
  assert.equal(run.head_repository?.full_name, repository)
  assert([branch, candidateBranch].includes(run.head_branch), 'Unexpected hosted branch')
  if (run.head_branch === candidateBranch) {
    assert.equal(identity.mode, candidateMode)
    assert.equal(identity.workflowCommit, identity.commit)
    assert.equal(identity.candidate, identity.commit)
    assert.match(identity.tree, commitSha)
  } else {
    assert.equal(identity.mode, undefined)
  }
  assert.equal(run.event, 'push')
  assert.equal(run.path, workflow)
  assert.equal(run.head_sha, identity.commit)
  assert.equal(posInt(job.run_id), identity.run)
  assert.equal(job.head_sha, identity.commit)
  assert.equal(job.name, jobName)
  assert.deepEqual(job.labels, ['windows-2025'])
  assert.equal(job.runner_group_name, 'GitHub Actions')
  assert.match(job.runner_name, /^GitHub Actions \d+$/)
  posInt(job.runner_id)
  assert.equal(job.runner_name, identity.runner)
  assert.equal(identity.os, 'Windows')
  assert(Object.hasOwn(runnerImages, identity.image), 'Unexpected Windows runner image')
  assert.match(identity.imageVersion, /^\d+(?:\.\d+)+$/)
  return identity.mode
}

function authenticateWorkflowRef(env, run) {
  assert([branch, candidateBranch].includes(run.head_branch), 'Unexpected hosted branch')
  const ref = 'refs/heads/' + run.head_branch
  assert.equal(env.GITHUB_REF, ref)
  assert.equal(env.GITHUB_WORKFLOW_REF, repository + '/' + workflow + '@' + ref)
  assert.equal(env.GITHUB_SHA, run.head_sha)
  assert.equal(env.GITHUB_WORKFLOW_SHA, run.head_sha)
}

const repoApi = endpoint => parse(gh('api', '--hostname', 'github.com', 'repos/' + repository + '/' + endpoint))

function candidateGitIdentity(commit) {
  const entry = repoApi('git/commits/' + commit)
  assert.equal(entry.sha, commit)
  assert.match(entry.tree?.sha, commitSha)
  return entry.tree.sha
}

function candidateInputs(commit, tree) {
  assert.equal(candidateGitIdentity(commit), tree, 'Unexpected candidate tree')
  const source = key => {
    const entry = repoApi('contents/' + key + '?ref=' + commit)
    assert.equal(entry.path, key)
    assert.equal(entry.encoding, 'base64')
    const bytes = Buffer.from(entry.content, 'base64')
    assert.equal(bytes.length, entry.size)
    return bytes
  }
  const manifest = source('package.json')
  const { name, version } = parse(manifest)
  return { manifest: itemIdentity(manifest), lockfile: itemIdentity(source('package-lock.json')), name, version }
}

function readJob(id, attempt) {
  const run = parse(api('runs/' + id + '/attempts/' + attempt))
  const { jobs, total_count } = parse(api('runs/' + id + '/attempts/' + attempt + '/jobs'))
  assert.equal(total_count, 1)
  assert.equal(jobs.length, 1)
  return { run, job: jobs[0] }
}

async function fetchArchive(packageName, url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
  assert(response.ok, 'Registry fetch failed: ' + packageName)
  return Buffer.from(await response.arrayBuffer())
}

function lockfileEntry(metadata, resolved, integrity) {
  return {
    version: metadata.version, resolved, integrity,
    dependencies: metadata.dependencies, optionalDependencies: metadata.optionalDependencies,
    peerDependencies: metadata.peerDependencies, peerDependenciesMeta: metadata.peerDependenciesMeta,
    bin: metadata.bin, engines: metadata.engines,
  }
}

async function install(config, host, env, readArchive = fetchArchive) {
  const installRoot = config.installRoot
  const manifest = { name: 'kit-hosted-validator', version: '0.0.0', private: true,
    dependencies: { [lab]: 'file:../' + path.basename(archiveFor(config, { packageName: lab })) } }
  const packages = { '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies } }
  // Keep the optional entry in the lock so npm can validate the published graph.
  // runtimePlan allows it to be absent only on an unsupported platform.
  packages['node_modules/fsevents'] = {
    version: '2.3.2', resolved: registryUrl('fsevents', '2.3.2'), optional: true, os: ['darwin'],
    integrity: 'sha512-xiqMQR4xAeHTuB9uWm+fFRcIOgKBMiOBP+eXiyT7jsgVCq1bkVygt00oASowB7EdtpOHaaPgKt812P9ab+DDKA==',
  }
  let distribution
  for (const [packageName, [version, sha256]] of Object.entries(dependencies)) {
    const url = registryUrl(packageName, version)
    const bytes = await readArchive(packageName, url)
    assert.equal(hash(bytes), sha256, 'Unapproved distribution: ' + packageName)
    const { metadata } = packageLedger(bytes)
    assert.equal(metadata.name, packageName)
    assert.equal(metadata.version, version)
    if (packageName === lab) distribution = admit(bytes)
    const integrity = 'sha512-' + hash(bytes, 'sha512', 'base64')
    requireIntegrity(bytes, integrity)
    const file = archiveFor(config, { packageName, version })
    write(file, bytes)
    packages['node_modules/' + packageName] = lockfileEntry(metadata,
      packageName === lab ? manifest.dependencies[lab] : url, integrity)
    result(host.node, [host.npm, 'cache', 'add', file, '--ignore-scripts'], { cwd: installRoot, env })
  }
  writeJson(path.join(installRoot, 'package.json'), manifest)
  writeJson(path.join(installRoot, 'package-lock.json'), { name: manifest.name, version: manifest.version,
    lockfileVersion: 3, requires: true, packages })
  result(host.node, [host.npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=optional'],
    { cwd: installRoot, env })
  return distribution
}

function fixtureFiles() {
  const manifest = { name: fixture, version: '0.0.0', private: true,
    bin: { [fixture]: 'src/index.js' }, scripts: { 'test:security': 'node --check src/index.js' } }
  const lock = { name: fixture, version: '0.0.0',
    lockfileVersion: 3, packages: { '': { name: fixture, version: '0.0.0' } } }
  return {
    '.gitattributes': '* -text\n',
    'README.md': '# Hosted qualification fixture\n',
    'package-lock.json': JSON.stringify(lock, null, 2) + '\n',
    'package.json': JSON.stringify(manifest, null, 2) + '\n',
    'src/index.js': '#!/usr/bin/env node\nconsole.log("hosted fixture");\n',
  }
}

function fixtureInventory() {
  return Object.fromEntries(Object.entries(fixtureFiles()).map(([key, content]) =>
    [key, itemIdentity(Buffer.from(content))]))
}

function prepareSubject(config, host, env, identity) {
  if (identity.mode === candidateMode) {
    const candidate = identity.candidate
    const gitEnv = { ...env, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' }
    assert.equal(result(host.git, ['rev-parse', '--is-shallow-repository'], {
      cwd: config.implementation, env: gitEnv,
    }).trim(), 'false', 'Candidate source must have non-shallow Git metadata')
    const target = mkdir(path.join(config.subjects, 'final-' + candidate))
    const git = (...args) => result(host.git, args, { cwd: target, env: gitEnv })
    git('init', '--initial-branch=main')
    git('config', 'core.autocrlf', 'false')
    // A local transport fetch copies objects. It neither links the checkout nor copies its configuration.
    git('fetch', '--no-tags', '--no-write-fetch-head', config.implementation, candidate)
    assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'false', 'Independent candidate must have non-shallow Git metadata')
    git('checkout', '--detach', candidate)
    git('remote', 'add', 'origin', 'https://github.com/' + repository + '.git')
    result(host.node, [host.npm, 'ci', '--no-audit', '--no-fund'], { cwd: target, env })
    result(host.node, [host.npm, 'run', 'build'], { cwd: target, env })
    fs.mkdirSync(path.join(target, '.my-dev-kit-workflow/tmp/test-runs'), { recursive: true })
    const subject = inspectValidationSubject(target, candidate, host, config.scratch, candidateOutputRoots)
    assert.equal(subject.tree, identity.tree, 'Wrong checked-out candidate tree')
    const admissions = mkdir(path.join(config.subjects, 'admissions'))
    config.subjectAdmission = path.join(admissions, candidate + '.json')
    writeJson(config.subjectAdmission, { version: 1, subject, outputRoots: candidateOutputRoots })
    return () => admitValidationSubject(config, target, candidate, host)
  }
  const target = mkdir(path.join(config.subjects, 'probe'))
  const git = (...args) => result(host.git, args, { cwd: target, env })
  mkdir(path.join(target, 'src'))
  for (const [key, bytes] of Object.entries(fixtureFiles())) write(path.join(target, key), bytes)
  git('init', '--initial-branch=main')
  git('remote', 'add', 'origin', 'https://github.com/' + repository + '.git')
  git('add', '--', '.')
  git('-c', 'user.name=Hosted Qualification', '-c', 'user.email=hosted-qualification@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-m', 'Independent synthetic subject')
  const candidate = git('rev-parse', 'HEAD').trim()
  result(host.node, [host.npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: target, env })
  const outputRoots = []
  const subject = inspectValidationSubject(target, candidate, host, config.scratch, outputRoots)
  writeJson(config.subjectAdmission, { version: 1, subject, outputRoots })
  return () => admitValidationSubject(config, target, candidate, host)
}

const relativePath = (root, file) => {
  const key = path.win32.relative(root, file).replaceAll('\\', '/')
  assert(key && !key.startsWith('../') && !path.win32.isAbsolute(key), 'Receipt path escaped workspace')
  return key
}

function securityReportBase(packageIdentity = { name: fixture, version: '0.0.0' }) {
  const name = packageIdentity.name.replace(/^@[^/]+\//, '').replace(/[^a-z0-9._-]/gi, '-')
    .replace(/-+/g, '-').replace(/^-|-$/g, '')
  assert(/^[a-z0-9_.-]+$/i.test(name) && /^[a-z0-9_.-]+$/i.test(packageIdentity.version), 'Invalid security report identity')
  return 'reports/security/' + name + '-v' + packageIdentity.version + '-security-validation'
}

const auditBase = 'reports/audits/code-rot/code-rot-audit'
const terminalPath = /^lab-output\/evidence\/audit-[0-9a-f-]+\/outcome\.json$/

function collect(work, check, destination, packageIdentity) {
  const inventory = ledger(work)
  const base = check === 'security' ? securityReportBase(packageIdentity) : auditBase
  const keys = [base + '.json', base + '.txt']
  if (check === 'code-rot') {
    const terminal = Object.keys(inventory).filter(key => terminalPath.test(key) ||
      (packageIdentity && /^lab-output\/evidence\/audit-[0-9a-f-]+\/failure\.json$/.test(key)))
    if (packageIdentity) assert(terminal.length <= 1, 'Conflicting terminal audit receipts')
    if (terminal.length === 1) {
      keys.push(terminal[0])
      const receipt = parse(fs.readFileSync(path.join(work, terminal[0])))
      const prefix = path.posix.dirname(terminal[0]) + '/'
      for (const checkpoint of receipt.checkpoints ?? []) {
        const key = relativePath(work, checkpoint.path)
        assert(key.startsWith(prefix), 'Unexpected checkpoint location')
        keys.push(key)
      }
    }
  }
  for (const key of new Set(keys)) {
    if (!Object.hasOwn(inventory, key)) continue
    const output = path.join(destination, key)
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.copyFileSync(owned(work, path.join(work, key)), output, fs.constants.COPYFILE_EXCL)
  }
  return inventory
}

function execute(check, config, q, identify, evidence, packageIdentity) {
  const dir = mkdir(path.join(evidence, check))
  const work = mkdir(path.join(config.workspace, check))
  const scratch = mkdir(path.join(config.scratch, check))
  const before = identify()
  const command = invocation(q, before.subject.path, check, work, scratch, before.subject.generatedOutputs)
  command.environment.NODE_OPTIONS = '--no-global-search-paths'
  let child
  if (packageIdentity) {
    const stdout = fs.openSync(path.join(dir, 'stdout.txt'), 'wx')
    try {
      const stderr = fs.openSync(path.join(dir, 'stderr.txt'), 'wx')
      try {
        child = native(command.executable, command.args, {
          cwd: command.cwd, env: command.environment, stdio: ['ignore', stdout, stderr],
        })
      } finally {
        fs.closeSync(stderr)
      }
    } finally {
      fs.closeSync(stdout)
    }
  } else {
    child = native(command.executable, command.args, { cwd: command.cwd, env: command.environment })
    write(path.join(dir, 'stdout.txt'), child.stdout ?? '')
    write(path.join(dir, 'stderr.txt'), child.stderr ?? '')
  }
  const after = attempt(identify)
  const outputs = attempt(() => collect(work, check, dir, packageIdentity))
  return { check, command, before, after, workspace: outputs, nativeExit: child.status,
    nativeSignal: child.signal ?? null, launchError: child.error?.message ?? null,
    unchanged: digest(before) === digest(after.identity ?? null) }
}

async function hosted() {
  const env = process.env
  assert(process.platform === 'win32' && process.versions.node.startsWith('24.') &&
    env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_SERVER_URL === 'https://github.com', 'Expected the dedicated GitHub-hosted Windows job')
  const id = posInt(env.GITHUB_RUN_ID)
  const attemptNumber = posInt(env.GITHUB_RUN_ATTEMPT)
  const { run, job } = readJob(id, attemptNumber)
  authenticateWorkflowRef(env, run)
  const identity = { repository: env.GITHUB_REPOSITORY, workflow, commit: env.GITHUB_SHA,
    job: env.GITHUB_JOB, run: id, attempt: attemptNumber, jobId: posInt(job.id), runner: env.RUNNER_NAME,
    os: env.RUNNER_OS, image: env.ImageOS, imageVersion: env.ImageVersion }
  let packageInputs
  if (run.head_branch === candidateBranch) {
    const tree = candidateGitIdentity(env.GITHUB_SHA)
    Object.assign(identity, { mode: candidateMode, workflowCommit: env.GITHUB_WORKFLOW_SHA,
      candidate: env.GITHUB_SHA, tree })
    packageInputs = candidateInputs(identity.candidate, tree)
  }
  authenticateJob(identity, run, job)
  delete env.GH_TOKEN
  const checkout = fs.realpathSync(process.cwd())
  const host = windowsTestPlatform()
  assert.equal(result(host.git, ['rev-parse', 'HEAD'], { cwd: checkout }).trim(), identity.commit)
  if (packageInputs) assert.equal(result(host.git, ['rev-parse', 'HEAD^{tree}'], { cwd: checkout }).trim(), identity.tree)
  const parent = owned(checkout, path.join(checkout, '.my-dev-kit-workflow/tmp'))
  fs.mkdirSync(parent, { recursive: true })
  const root = mkdir(owned(parent, path.join(parent, 'h1-hosted-windows')))
  const durable = mkdir(path.join(root, 'tools'))
  const config = { root, durable, implementation: checkout, installRoot: mkdir(path.join(durable, 'consumer')),
    subjects: mkdir(path.join(root, 'subjects')), workspace: mkdir(path.join(root, 'workspace')),
    scratch: mkdir(path.join(root, 'scratch')), subjectAdmission: path.join(root, 'subjects', 'admission.json') }
  const evidence = mkdir(path.join(root, 'evidence'))
  const childEnv = { ...environment(host, config.scratch), npm_config_cache: mkdir(path.join(root, 'npm-cache')),
    GIT_TERMINAL_PROMPT: '0', NODE_OPTIONS: '--no-global-search-paths' }
  if (packageInputs) {
    assert.equal(host.versions.node, '24.24.0')
    assert.equal(result(host.node, [host.npm, '--version'], { cwd: config.scratch, env: childEnv }).trim(), '11.21.3')
  }
  config.runtimePlan = (distribution, archive) => runtimePlan(config.installRoot, distribution, archive, false)
  config.resolve = (host, from, specs) => resolutionProbe(host, from, specs, config.installRoot, childEnv)
  const distribution = await install(config, host, childEnv)
  const archive = archiveFor(config, { packageName: lab })
  const inspect = () => inspectRuntime(config, admit(fs.readFileSync(archive)), archive, host)
  const runtime = inspect()
  authenticateRuntime(runtime)
  if (packageInputs) assert.equal(runtime.installedLedgerSha256, qualifiedClosure, 'Unexpected qualified Windows runtime ledger')
  const subject = prepareSubject(config, host, childEnv, identity)
  if (packageInputs) {
    fs.copyFileSync(config.subjectAdmission, path.join(evidence, 'subject-admission.json'), fs.constants.COPYFILE_EXCL)
  }
  const platform = () => ({ ...windowsTestPlatform(),
    npmVersion: result(host.node, [host.npm, '--version'], { cwd: config.scratch, env: childEnv }).trim(),
    gitVersion: result(host.git, ['--version'], { cwd: config.scratch, env: childEnv }).trim() })
  const identify = () => ({ subject: subject(), runtime: inspect(), host: platform(),
    workflow: fileIdentity(path.join(checkout, workflow)), driver: fileIdentity(script),
    shared: fileIdentity(path.join(path.dirname(script), 'externalLabReadiness.mjs')) })
  const executions = []
  for (const check of ops) {
    const execution = execute(check, config, { host, runtime }, identify, evidence, packageInputs)
    executions.push(execution)
    if (packageInputs && !execution.unchanged) break
  }
  const { members: archiveMembers, ...distributionIdentity } = distribution
  assert(Object.keys(archiveMembers).length > 0)
  const record = { version: packageInputs ? 2 : 1, identity, boundary, distribution: distributionIdentity,
    ...(packageInputs && { candidatePackage: { name: packageInputs.name, version: packageInputs.version } }),
    executions, members: ledger(evidence) }
  writeJson(path.join(evidence, 'hosted.json'), record)
  const read = key => fs.readFileSync(owned(evidence, path.join(evidence, key)))
  await verifyOperations(record, read, Object.keys(record.members), packageInputs,
    key => fileIdentity(owned(evidence, path.join(evidence, key))))
}

function authenticateRuntime(runtime) {
  assert.equal(runtime.cli.sha256, cliSha, 'Unexpected Lab CLI identity')
  const actual = Object.fromEntries(runtime.packages.map(pkg =>
    [pkg.packageName, [pkg.version, pkg.retainedArchive.sha256]]))
  assert.equal(runtime.packages.length, Object.keys(dependencies).length)
  assert.deepEqual(actual, dependencies, 'Unexpected installed closure')
  assert.match(runtime.installedLedgerSha256, sha)
}

function verifyRunRecord(execution, check, record) {
  const candidate = record.version === 2
  assert.equal(execution.check, check)
  if (candidate) {
    assert(execution.nativeExit === null || Number.isInteger(execution.nativeExit))
    assert(execution.nativeSignal === null || typeof execution.nativeSignal === 'string')
    assert(execution.launchError === null || typeof execution.launchError === 'string')
    if (execution.nativeSignal !== null || execution.launchError !== null) assert.equal(execution.nativeExit, null)
  } else {
    assert.equal(execution.nativeExit, 0, 'Native ' + check + ' did not complete successfully')
    assert.equal(execution.nativeSignal, null)
    assert.equal(execution.launchError, null)
  }
  assert.equal(execution.unchanged, true)
  assert.deepEqual(execution.before, execution.after.identity, 'Observed mutation')
  assert(execution.workspace.identity, 'Missing native workspace inventory')
  const { host, runtime, subject } = execution.before
  authenticateRuntime(runtime)
  assert.equal(host.platform, 'win32')
  assert.match(host.versions.node, /^24\.\d+\.\d+$/)
  assert.match(host.npmVersion, /^\d+\.\d+\.\d+$/)
  assert.match(host.gitVersion, /^git version \d/)
  assert.match(host.npmTreeSha256, sha)
  assert.match(host.prerequisites[host.node].sha256, sha)
  for (const binary of [host.npm, host.git]) assert.match(host.prerequisites[binary].sha256, sha)
  assert.match(subject.candidate, commitSha)
  assert.match(subject.tree, commitSha)
  assert.match(subject.sourceSha256, sha)
  assert.match(subject.immutableSha256, sha)
  assert.match(subject.admission.sha256, sha)
  if (candidate) {
    assert.equal(host.versions.node, '24.24.0')
    assert.equal(host.npmVersion, '11.21.3')
    assert.equal(runtime.installedLedgerSha256, qualifiedClosure)
    assert.equal(record.identity.mode, candidateMode)
    assert.equal(subject.candidate, record.identity.commit)
    assert.equal(subject.tree, record.identity.tree)
    const subjects = path.win32.dirname(subject.path)
    assert.equal(path.win32.basename(subjects), 'subjects')
    assert.equal(path.win32.basename(path.win32.dirname(subjects)), 'h1-hosted-windows')
    assert.equal(subject.path, path.win32.join(subjects, 'final-' + subject.candidate))
    assert.equal(subject.metadata, path.win32.join(subject.path, '.git'))
    assert.equal(subject.admission.path, path.win32.join(subjects, 'admissions', subject.candidate + '.json'))
    assert.deepEqual(subject.generatedOutputs, candidateOutputRoots.map(key => path.win32.join(subject.path, key)))
    assert.equal(commandRoot(subject, check), execution.command.cwd)
  } else {
    assert.deepEqual(subject.generatedOutputs, [])
    assert.equal(subject.sourceSha256, digest(fixtureInventory()))
  }
  assert.deepEqual(execution.before, record.executions[0].before)
  const command = execution.command
  assert.equal(command.executable, host.node)
  assert.equal(command.environment.NODE_OPTIONS, '--no-global-search-paths')
  assert.deepEqual(command.args, [runtime.cli.path, '--workspace', command.cwd, ...(check === 'security'
    ? ['security', 'validate', '--target', subject.path, '--profile', 'node-cli-package']
    : ['audit', '--target', subject.path, '--types', 'code-rot', '--include', 'docs,tests,package,architecture,cli']),
  '--format', 'text,json', '--fail-on', 'blocker'])
  return subject
}

const commandRoot = (subject, check) => path.win32.join(subject.path, '..', '..', 'workspace', check)

async function verifyOperations(record, read, members = Object.keys(record.members), packageInputs,
  identify = async key => itemIdentity(await read(key))) {
  assert.equal(record.version, packageInputs ? 2 : 1)
  assert.deepEqual(record.boundary, boundary)
  assert.deepEqual(record.executions.map(execution => execution.check), ops)
  assert.equal(record.distribution.name, lab)
  assert.deepEqual([record.distribution.version, record.distribution.sha256], dependencies[lab])
  assert.equal(record.distribution.integrity,
    'sha512-5UyJQ2wlgyi7JbkAhrc5kJVKm/WAFrRisNK6JYXtxfpJUjsDVzMT4xVM0p04axyydW9Eb20XhitS3nG3B6TLtQ==')
  assert.deepEqual([...members].sort(), Object.keys(record.members).sort(), 'Artifact inventory mismatch')
  for (const key of members) assert.deepEqual(await identify(key), record.members[key],
    'Altered artifact member: ' + key)
  if (packageInputs) return verifyCandidateOperations(record, read, packageInputs)
  for (const [index, check] of ops.entries()) {
    const execution = record.executions[index]
    const subject = verifyRunRecord(execution, check, record)
    const original = key => {
      const member = check + '/' + key
      const item = record.members[member]
      assert.deepEqual(item, execution.workspace.identity[key], 'Native output identity mismatch')
      assert(item?.size > 0, 'Empty native report')
      return item
    }
    const json = async key => {
      original(key)
      return parse(await read(check + '/' + key))
    }
    for (const stream of ['stdout.txt', 'stderr.txt']) assert(Object.hasOwn(record.members, check + '/' + stream))
    if (check === 'security') {
      const base = 'reports/security/' + fixture + '-v0.0.0-security-validation'
      original(base + '.txt')
      const report = await json(base + '.json')
      assert.equal(report.metadata.targetRoot, subject.path)
      assert(subject.candidate.startsWith(report.metadata.commit) && /^[a-f0-9]{7,40}$/.test(report.metadata.commit))
      assert.equal(report.metadata.toolPackageName, lab)
      assert.equal(report.metadata.toolPackageVersion, dependencies[lab][0])
      assert.equal(report.metadata.profile, 'node-cli-package')
      assert.equal(report.metadata.failOnBreached, false)
      assert(['ready', 'ready-except-optional-manual-checks'].includes(report.verdict),
        'Unacceptable security verdict: ' + report.verdict)
      for (const id of ['npm-audit-full', 'npm-audit-runtime', 'npm-outdated', 'npm-ls',
        'npm-pack-dry-run', 'cli-adversarial-suite', 'fuzz-smoke']) {
        assert.equal(report.checks.filter(row => row.id === id && row.status === 'passed').length, 1,
          'Required security check did not pass: ' + id)
      }
      const optional = ['osv-scanner', 'codeql-scan', 'semgrep-scan']
      assert(report.checks.every(row => row.status === 'passed' ||
        (row.status === 'skipped' && optional.includes(row.id))), 'Unexpected security check status')
    } else {
      const base = 'reports/audits/code-rot/code-rot-audit'
      const report = await json(base + '.json')
      original(base + '.txt')
      assert.equal(report.target.rootPath, subject.path)
      assert.equal(report.summary.finalExitCode, 0)
      assert.equal(report.summary.failOnBreached, false)
      assert(report.summary.selectedDetectorCount > 0)
      assert.deepEqual(report.skippedDetectors, [])
      assert.deepEqual(report.detectorErrors, [])
      const outcomes = members.filter(key =>
        /^code-rot\/lab-output\/evidence\/audit-[0-9a-f-]+\/outcome\.json$/.test(key))
      assert.equal(outcomes.length, 1, 'Expected one original terminal receipt')
      const outcome = outcomes[0].slice('code-rot/'.length)
      const prefix = path.posix.dirname(outcome) + '/'
      const terminal = await json(outcome)
      assert.equal(terminal.schemaVersion, '1.0.0')
      assert.equal(terminal.executionId, path.posix.basename(path.posix.dirname(outcome)))
      assert.equal(terminal.evidence.exitCode, 0)
      const checkEntry = entry => {
        const key = relativePath(execution.command.cwd, entry.path)
        assert.deepEqual(original(key), { size: entry.bytes, sha256: entry.sha256 })
        return key
      }
      assert.deepEqual(terminal.evidence.reports.map(checkEntry).sort(), [base + '.json', base + '.txt'])
      const checkpoints = terminal.checkpoints.map(checkEntry)
      assert.equal(new Set(checkpoints).size, checkpoints.length)
      assert(checkpoints.every(key => key.startsWith(prefix)))
      assert(checkpoints.includes(prefix + 'initial.json') && checkpoints.includes(prefix + 'audit-result.json'))
    }
  }
}

async function verifyCandidateOperations(record, read, packageInputs) {
  const { name, version, manifest, lockfile } = packageInputs
  assert.deepEqual(record.candidatePackage, { name, version }, 'Wrong admitted package identity')
  const admission = parse(await read('subject-admission.json'))
  const selected = new Set(['subject-admission.json'])
  const outcomes = []
  for (const [index, check] of ops.entries()) {
    const execution = record.executions[index]
    const { admission: admissionFile, ...subject } = verifyRunRecord(execution, check, record)
    assert.deepEqual(subject.manifest, manifest)
    assert.deepEqual(subject.lockfile, lockfile)
    assert.deepEqual(admission, { version: 1, subject, outputRoots: candidateOutputRoots })
    assert.deepEqual(record.members['subject-admission.json'], { sha256: admissionFile.sha256, size: admissionFile.size })
    const inventory = execution.workspace.identity
    const select = key => {
      const member = check + '/' + key
      assert(Object.hasOwn(record.members, member), 'Missing native evidence: ' + member)
      selected.add(member)
      return record.members[member]
    }
    select('stdout.txt')
    select('stderr.txt')
    const original = key => {
      const item = select(key)
      assert(item.size > 0, 'Empty native evidence: ' + key)
      assert.deepEqual(item, inventory[key], 'Native output identity mismatch: ' + key)
      return item
    }
    const json = async key => {
      original(key)
      return parse(await read(check + '/' + key))
    }
    const base = check === 'security' ? securityReportBase(record.candidatePackage) : auditBase
    const report = Object.hasOwn(inventory, base + '.json') ? await json(base + '.json') : null
    const textReport = Object.hasOwn(inventory, base + '.txt') ? original(base + '.txt') : null
    if (report) {
      assert.equal(report.metadata.packageName, name)
      assert.equal(report.metadata.packageVersion, version)
    }
    const nativeExit = execution.nativeExit
    if (check === 'security') {
      let rawVerdict = null
      let eligible = false
      if (report) {
        const { metadata, verdict, checks } = report
        assert.equal(metadata.targetRoot, subject.path)
        assert(/^[a-f0-9]{7,40}$/.test(metadata.commit) && subject.candidate.startsWith(metadata.commit))
        assert.equal(metadata.toolPackageName, lab)
        assert.equal(metadata.toolPackageVersion, dependencies[lab][0])
        assert.equal(metadata.toolRoot, execution.before.runtime.packageRoot)
        assert.equal(metadata.profile, 'node-cli-package')
        assert.equal(metadata.failOnThreshold, 'blocker')
        assert.deepEqual(metadata.formats, ['text', 'json'])
        assert(typeof metadata.failOnBreached === 'boolean')
        rawVerdict = verdict
        assert(['ready', 'ready-for-release-preparation', 'ready-except-optional-manual-checks',
          'not-ready-security-blocker-remains', 'inconclusive-audit-environment-incomplete'].includes(rawVerdict))
        const required = ['npm-audit-full', 'npm-audit-runtime', 'npm-outdated', 'npm-ls',
          'npm-pack-dry-run', 'cli-adversarial-suite', 'fuzz-smoke']
        const optional = ['osv-scanner', 'codeql-scan', 'semgrep-scan']
        eligible = ['ready', 'ready-for-release-preparation', 'ready-except-optional-manual-checks'].includes(rawVerdict) &&
          metadata.failOnBreached === false &&
          required.every(id => checks.filter(row => row.id === id && row.status === 'passed').length === 1) &&
          checks.every(row => row.status === 'passed' || (row.status === 'skipped' && optional.includes(row.id)))
      }
      outcomes.push({ check, nativeExit, rawVerdict, reportsComplete: !!(report && textReport),
        effectiveDisposition: nativeExit === 0 && eligible && textReport ? 'NATIVE_SUCCESS' :
          nativeExit > 0 || rawVerdict === 'not-ready-security-blocker-remains' ? 'NATIVE_FAILURE' : 'INCOMPLETE' })
      continue
    }
    const terminals = Object.keys(inventory).filter(key => terminalPath.test(key) ||
      /^lab-output\/evidence\/audit-[0-9a-f-]+\/failure\.json$/.test(key))
    assert(terminals.length <= 1, 'Conflicting terminal audit receipts')
    let receipt = 'ABSENT'
    let checkpointCount = 0
    if (terminals.length) {
      const terminalKey = terminals[0]
      const terminal = await json(terminalKey)
      const prefix = path.posix.dirname(terminalKey) + '/'
      const executionId = path.posix.basename(path.posix.dirname(terminalKey))
      assert.equal(terminal.schemaVersion, '1.0.0')
      assert.equal(terminal.executionId, executionId)
      assert.equal(terminal.evidence.exitCode, nativeExit)
      const entryIdentity = entry => {
        const key = relativePath(execution.command.cwd, entry.path)
        assert.deepEqual(original(key), { size: entry.bytes, sha256: entry.sha256 })
        return key
      }
      const checkpoints = terminal.checkpoints.map(entryIdentity)
      checkpointCount = checkpoints.length
      assert.equal(new Set(checkpoints).size, checkpointCount)
      assert(checkpoints.every(key => key.startsWith(prefix) && key !== terminalKey))
      assert(checkpoints.includes(prefix + 'initial.json'), 'Missing initial audit checkpoint')
      const initial = await json(prefix + 'initial.json')
      assert.equal(initial.schemaVersion, terminal.schemaVersion)
      assert.equal(initial.executionId, executionId)
      assert.equal(initial.evidence.target.rootPath, subject.path)
      assert.equal(initial.evidence.cwd, execution.command.cwd)
      assert.equal(initial.evidence.labVersion, dependencies[lab][0])
      assert.deepEqual(initial.evidence.launcherArgv.args, execution.command.args.slice(1))
      const reports = terminal.evidence.reports.map(entryIdentity).sort()
      if (terminalPath.test(terminalKey)) {
        assert.deepEqual(reports, [base + '.json', base + '.txt'])
        assert(checkpoints.includes(prefix + 'audit-result.json'), 'Missing audit result checkpoint')
        const result = await json(prefix + 'audit-result.json')
        assert.equal(result.schemaVersion, terminal.schemaVersion)
        assert.equal(result.executionId, executionId)
        assert.equal(result.evidence.exitCode, nativeExit)
        receipt = 'AUTHENTICATED_OUTCOME'
      } else {
        receipt = 'AUTHENTICATED_FAILURE'
      }
    }
    if (report) {
      assert.equal(report.target.rootPath, subject.path)
      assert.equal(report.summary.finalExitCode, nativeExit)
      assert.equal(report.config.failOn, 'blocker')
      assert.deepEqual(report.config.types, ['code-rot'])
      assert.deepEqual(report.config.formats, ['text', 'json'])
    }
    const eligible = report && textReport && receipt === 'AUTHENTICATED_OUTCOME' &&
      report.summary.failOnBreached === false && report.summary.selectedDetectorCount > 0 &&
      report.skippedDetectors.length === 0 && report.detectorErrors.length === 0
    outcomes.push({ check, nativeExit, receipt, checkpointCount, reportsComplete: !!(report && textReport),
      effectiveDisposition: nativeExit === 0 && eligible ? 'NATIVE_SUCCESS' :
        nativeExit > 0 ? 'NATIVE_FAILURE' : 'INCOMPLETE' })
  }
  assert.deepEqual([...selected].sort(), Object.keys(record.members).sort(), 'Unexpected retained candidate evidence')
  return { mode: candidateMode, evidenceAuthentication: 'AUTHENTICATED', observedSubjectImmutability: true, outcomes }
}

function acceptArtifact(identity, run, job, artifact, bytes, imageLog) {
  const mode = authenticateJob(identity, run, job)
  assert.equal(run.status, 'completed')
  assert.equal(job.status, 'completed')
  const conclusions = mode === candidateMode ? ['success', 'failure', 'cancelled', 'timed_out'] : ['success']
  assert(conclusions.includes(run.conclusion) && conclusions.includes(job.conclusion), 'Unexpected hosted conclusion')
  assert.equal(artifact.name, artifactName(identity.run, identity.attempt))
  assert.equal(artifact.expired, false)
  assert.equal(posInt(artifact.workflow_run?.id), identity.run)
  assert.equal(artifact.workflow_run?.head_sha, identity.commit)
  assert.equal(artifact.workflow_run?.repository_id, run.repository.id)
  assert.equal(artifact.workflow_run?.head_branch, run.head_branch)
  posInt(artifact.id)
  const item = Buffer.isBuffer(bytes) ? itemIdentity(bytes) : bytes
  assert.equal(artifact.digest, 'sha256:' + item.sha256, 'GitHub artifact digest mismatch')
  assert.equal(artifact.size_in_bytes, item.size)
  assert.equal(imageLog.name, runnerImages[identity.image])
  assert.equal(imageLog.version, identity.imageVersion)
}

function zipMembers(file) {
  // .NET handles ZIP64 and hashes each decompressed stream without extracting it.
  const open = [
    '$ErrorActionPreference = "Stop"',
    '$ProgressPreference = "SilentlyContinue"',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [IO.Compression.ZipFile]::OpenRead($env:KIT_HOSTED_EVIDENCE_ZIP)',
  ]
  const command = (body, entry = '') => {
    const code = [...open, 'try {', ...body, '} finally { $zip.Dispose() }'].join('\n')
    return ['C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
      { windowsHide: true, env: {
        SystemRoot: 'C:\\Windows', KIT_HOSTED_EVIDENCE_ZIP: file, KIT_HOSTED_EVIDENCE_MEMBER: entry,
      } }]
  }
  const [exe, args, options] = command([
    '$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)',
    '$buffer = New-Object byte[] 262144',
    '$hash = [Security.Cryptography.SHA256]::Create()',
    'try { foreach ($entry in $zip.Entries) {',
    '  if ($entry.FullName -notmatch "\\A[a-z0-9_.-]+(?:/[a-z0-9_.-]+)*\\z" -or',
    '      $entry.FullName -match "\\.(?:/|\\z)" -or !$seen.Add($entry.FullName)) { throw "Invalid artifact member path" }',
    '  $stream = $entry.Open()',
    '  $size = 0L',
    '  try {',
    '    while (($count = $stream.Read($buffer, 0, $buffer.Length)) -ne 0) {',
    '      $size += $count',
    '      if ($size -gt $entry.Length) { throw "ZIP member exceeds declared size" }',
    '      $null = $hash.TransformBlock($buffer, 0, $count, $buffer, 0)',
    '    }',
    '    if ($size -ne $entry.Length) { throw "ZIP member has wrong size" }',
    '    $null = $hash.TransformFinalBlock($buffer, 0, 0)',
    '    $hex = [BitConverter]::ToString($hash.Hash).Replace("-","").ToLowerInvariant()',
    '    $hash.Initialize()',
    '  }',
    '  finally { $stream.Dispose() }',
    '  @{name=$entry.FullName;size=$entry.Length;sha256=$hex} | ConvertTo-Json -Compress',
    '} } finally { $hash.Dispose() }',
  ])
  const index = spawnSync(exe, args, { ...options, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(index.status, 0, index.error?.message ?? String(index.stderr))
  const entries = new Map()
  for (const line of index.stdout.toString().trim().split(/\r?\n/)) {
    const entry = parse(line)
    assert(/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(entry.name) &&
      !entry.name.split('/').some(part => part.endsWith('.')) &&
      !entries.has(entry.name.toLowerCase()), 'Invalid artifact member path')
    assert(Number.isSafeInteger(entry.size) && entry.size >= 0 && sha.test(entry.sha256))
    entries.set(entry.name.toLowerCase(), entry)
  }
  const identify = key => {
    assert(entries.has(key), 'Missing artifact member: ' + key)
    const { size, sha256 } = entries.get(key)
    return { size, sha256 }
  }
  const read = async key => {
    const item = identify(key)
    const [executable, args, options] = command([
      '$entry = $zip.GetEntry($env:KIT_HOSTED_EVIDENCE_MEMBER)',
      'if ($null -eq $entry) { throw "ZIP member is missing" }',
      '$stream = $entry.Open()',
      '$output = [Console]::OpenStandardOutput()',
      'try { $stream.CopyTo($output); $output.Flush() } finally { $stream.Dispose(); $output.Dispose() }',
    ], entries.get(key).name)
    const bytes = Buffer.allocUnsafe(item.size)
    const child = spawn(executable, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] })
    const drain = async () => {
      let size = 0
      for await (const chunk of child.stdout) {
        assert(size + chunk.length <= bytes.length, 'Oversized ZIP member: ' + key)
        chunk.copy(bytes, size)
        size += chunk.length
      }
      assert.equal(size, bytes.length, 'Incomplete ZIP member: ' + key)
    }
    try {
      const [[exit]] = await Promise.all([once(child, 'close'), drain()])
      assert.equal(exit, 0, 'ZIP member read failed: ' + key)
    } finally {
      if (child.exitCode === null) child.kill()
    }
    assert.deepEqual(itemIdentity(bytes), item, 'ZIP member changed while reading: ' + key)
    return bytes
  }
  return { keys: [...entries.keys()], read, identify }
}

function runnerImage(job) {
  const log = api('jobs/' + posInt(job.id) + '/logs').toString()
  const setup = log.split('##[group]Runner Image\r\n').at(1) ?? log.split('##[group]Runner Image\n').at(1)
  assert(setup, 'GitHub setup log has no runner image')
  const group = setup.split('##[endgroup]', 1)[0]
  return { name: /^.*\bImage: (\S+)\s*$/m.exec(group)?.[1]?.toLowerCase(),
    version: /^.*\bVersion: (\d+(?:\.\d+)+)\s*$/m.exec(group)?.[1] }
}

async function downloadArtifact(artifact, archive) {
  const token = gh('auth', 'token', '--hostname', 'github.com').toString().trim()
  assert(token, 'Missing authenticated GitHub session')
  const response = await fetch('https://api.github.com/repos/' + repository + '/actions/artifacts/' +
    posInt(artifact.id) + '/zip', { headers: { Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json' } })
  assert(response.ok && response.body, 'GitHub artifact download failed')
  await pipeline(response.body, fs.createWriteStream(archive, { flags: 'wx' }))
}

async function retain(id, attemptNumber, commit, canonical) {
  assert(commitSha.test(commit))
  const { run, job } = readJob(posInt(id), posInt(attemptNumber))
  assert.equal(run.head_sha, commit)
  assert([branch, candidateBranch].includes(run.head_branch), 'Unexpected hosted branch')
  const version = run.head_branch === candidateBranch ? 2 : 1
  const attemptId = posInt(run.run_attempt)
  const runId = posInt(run.id)
  assert.equal(runId, id)
  assert.equal(attemptId, attemptNumber)
  const artifacts = parse(api('runs/' + runId + '/artifacts?per_page=100'))
  const matching = artifacts.artifacts.filter(entry => entry.name === artifactName(runId, attemptId))
  assert(matching.length <= 1, 'Conflicting GitHub artifacts for this attempt')
  const imageLog = runnerImage(job)
  const root = owned(canonical, path.join(canonical, '.my-dev-kit-context/readiness/external-lab/hosted-qualification'))
  fs.mkdirSync(root, { recursive: true })
  const out = mkdir(owned(root, path.join(root, runId + '-' + attemptId)))
  writeJson(path.join(out, 'github-run.json'), run)
  writeJson(path.join(out, 'github-job.json'), { job, imageLog })
  if (matching.length === 0) {
    const error = 'GitHub did not produce the required hosted evidence artifact'
    writeJson(path.join(out, 'artifact-metadata.json'), artifacts)
    writeJson(path.join(out, 'independent-verification.json'), { version,
      verification: 'INCOMPLETE_NO_HOSTED_ARTIFACT', error })
    console.log(JSON.stringify({ path: out, verified: false, error }))
    process.exitCode = 1
    return
  }
  const artifact = matching[0]
  writeJson(path.join(out, 'artifact-metadata.json'), artifact)
  const archive = path.join(out, 'hosted-evidence.zip')
  let archiveIdentity
  let verdict
  try {
    await downloadArtifact(artifact, archive)
    archiveIdentity = fileIdentity(archive)
    assert.equal(artifact.digest, 'sha256:' + archiveIdentity.sha256, 'GitHub artifact digest mismatch')
    assert.equal(artifact.size_in_bytes, archiveIdentity.size)
    const verified = await (async () => {
      const { keys, read, identify } = zipMembers(owned(out, archive))
      const record = parse(await read('hosted.json'))
      acceptArtifact(record.identity, run, job, artifact, archiveIdentity, imageLog)
      assert.equal(record.identity.commit, commit)
      const packageInputs = version === 2 ? candidateInputs(commit, record.identity.tree) : undefined
      const executionEvidence = await verifyOperations(record, read, keys.filter(key => key !== 'hosted.json'), packageInputs, identify)
      for (const [field, key] of Object.entries({ workflow, driver: 'scripts/qualification/hostedExternalLabReadiness.mjs',
        shared: 'scripts/qualification/externalLabReadiness.mjs' })) {
        const source = repoApi('contents/' + key + '?ref=' + commit)
        const bytes = Buffer.from(source.content, 'base64')
        const actual = record.executions[0].before[field]
        // GitHub's Windows checkout may translate text; verify both allowed representations.
        assert([bytes, Buffer.from(bytes.toString().replace(/\r?\n/g, '\r\n'))]
          .some(allowed => allowed.length === actual.size && hash(allowed) === actual.sha256),
        'Unexpected workflow or driver content: ' + field)
      }
      assert.deepEqual(fileIdentity(archive), archiveIdentity, 'Hosted archive changed during verification')
      return { identity: record.identity, boundary: record.boundary, distribution: record.distribution,
        subject: record.executions[0].before.subject, runtime: record.executions[0].before.runtime,
        host: record.executions[0].before.host, native: record.executions.map(run => run.nativeExit),
        ...(executionEvidence && { executionEvidence }) }
    })()
    verdict = { identity: verified }
  } catch (error) {
    verdict = { error: error.message }
  }
  writeJson(path.join(out, 'independent-verification.json'), { version, artifact: archiveIdentity,
    verification: 'RETAINED_EVIDENCE_AND_AUTHENTICATED_GITHUB_METADATA', ...verdict })
  console.log(JSON.stringify({ path: out, verified: Boolean(verdict.identity), error: verdict.error }))
  if (verdict.error) process.exitCode = 1
}

export { acceptArtifact, authenticateJob, authenticateRuntime, authenticateWorkflowRef, collect, install, prepareSubject,
  lockfileEntry, securityReportBase, verifyOperations, verifyRunRecord, zipMembers }

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    const [mode, ...args] = process.argv.slice(2)
    if (mode === 'hosted' && args.length === 0) await hosted()
    else if (mode === 'retain' && args.length === 4) await retain(...args)
    else throw new Error('Expected hosted or retain <run> <attempt> <commit> <canonical-root>')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
