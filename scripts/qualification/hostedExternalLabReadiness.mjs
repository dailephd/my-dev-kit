import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  admit, admitValidationSubject, archiveFor, attempt, digest, environment, fileIdentity, hash,
  inspectRuntime, inspectValidationSubject, invocation, ledger, native, owned, packageLedger,
  registryUrl, requireIntegrity, resolutionProbe, result, runtimePlan, windowsTestPlatform,
} from './externalLabReadiness.mjs'

const repository = 'dailephd/my-dev-kit'
const branch = 'qualification/v1.16.5-h1-hosted-windows'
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
  assert.equal(run.head_branch, branch)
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

function prepareSubject(config, host, env) {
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

function collect(work, check, destination) {
  const inventory = ledger(work)
  const keys = check === 'security'
    ? ['reports/security/' + fixture + '-v0.0.0-security-validation.json',
      'reports/security/' + fixture + '-v0.0.0-security-validation.txt']
    : ['reports/audits/code-rot/code-rot-audit.json', 'reports/audits/code-rot/code-rot-audit.txt']
  if (check === 'code-rot') {
    const terminal = Object.keys(inventory).filter(key => /^lab-output\/evidence\/audit-[0-9a-f-]+\/outcome\.json$/.test(key))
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
    write(output, fs.readFileSync(owned(work, path.join(work, key))))
  }
  return inventory
}

function execute(check, config, q, identify, evidence) {
  const dir = mkdir(path.join(evidence, check))
  const work = mkdir(path.join(config.workspace, check))
  const scratch = mkdir(path.join(config.scratch, check))
  const before = identify()
  const command = invocation(q, before.subject.path, check, work, scratch, before.subject.generatedOutputs)
  command.environment.NODE_OPTIONS = '--no-global-search-paths'
  const child = native(command.executable, command.args, { cwd: command.cwd, env: command.environment })
  write(path.join(dir, 'stdout.txt'), child.stdout ?? '')
  write(path.join(dir, 'stderr.txt'), child.stderr ?? '')
  const after = attempt(identify)
  const outputs = attempt(() => collect(work, check, dir))
  return { check, command, before, after, workspace: outputs, nativeExit: child.status,
    nativeSignal: child.signal ?? null, launchError: child.error?.message ?? null,
    unchanged: digest(before) === digest(after.identity ?? null) }
}

async function hosted() {
  const env = process.env
  assert(process.platform === 'win32' && process.versions.node.startsWith('24.') &&
    env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_SERVER_URL === 'https://github.com' && env.GITHUB_REF === 'refs/heads/' + branch &&
    env.GITHUB_WORKFLOW_REF === repository + '/' + workflow + '@refs/heads/' + branch &&
    env.GITHUB_SHA === env.GITHUB_WORKFLOW_SHA, 'Expected the dedicated GitHub-hosted Windows job')
  const id = posInt(env.GITHUB_RUN_ID)
  const attemptNumber = posInt(env.GITHUB_RUN_ATTEMPT)
  const { run, job } = readJob(id, attemptNumber)
  const identity = { repository: env.GITHUB_REPOSITORY, workflow, commit: env.GITHUB_SHA,
    job: env.GITHUB_JOB, run: id, attempt: attemptNumber, jobId: posInt(job.id), runner: env.RUNNER_NAME,
    os: env.RUNNER_OS, image: env.ImageOS, imageVersion: env.ImageVersion }
  authenticateJob(identity, run, job)
  delete env.GH_TOKEN
  const checkout = fs.realpathSync(process.cwd())
  const host = windowsTestPlatform()
  assert.equal(result(host.git, ['rev-parse', 'HEAD'], { cwd: checkout }).trim(), identity.commit)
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
  config.runtimePlan = (distribution, archive) => runtimePlan(config.installRoot, distribution, archive, false)
  config.resolve = (host, from, specs) => resolutionProbe(host, from, specs, config.installRoot, childEnv)
  const distribution = await install(config, host, childEnv)
  const archive = archiveFor(config, { packageName: lab })
  const inspect = () => inspectRuntime(config, admit(fs.readFileSync(archive)), archive, host)
  const runtime = inspect()
  authenticateRuntime(runtime)
  const subject = prepareSubject(config, host, childEnv)
  const platform = () => ({ ...windowsTestPlatform(),
    npmVersion: result(host.node, [host.npm, '--version'], { cwd: config.scratch, env: childEnv }).trim(),
    gitVersion: result(host.git, ['--version'], { cwd: config.scratch, env: childEnv }).trim() })
  const identify = () => ({ subject: subject(), runtime: inspect(), host: platform(),
    workflow: fileIdentity(path.join(checkout, workflow)), driver: fileIdentity(script),
    shared: fileIdentity(path.join(path.dirname(script), 'externalLabReadiness.mjs')) })
  const executions = ops.map(check => execute(check, config, { host, runtime }, identify, evidence))
  const { members: archiveMembers, ...distributionIdentity } = distribution
  assert(Object.keys(archiveMembers).length > 0)
  const record = { version: 1, identity, boundary, distribution: distributionIdentity,
    executions, members: ledger(evidence) }
  writeJson(path.join(evidence, 'hosted.json'), record)
  verifyOperations(record, key => fs.readFileSync(owned(evidence, path.join(evidence, key))))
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
  assert.equal(execution.check, check)
  assert.equal(execution.nativeExit, 0, 'Native ' + check + ' did not complete successfully')
  assert.equal(execution.nativeSignal, null)
  assert.equal(execution.launchError, null)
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
  assert.deepEqual(subject.generatedOutputs, [])
  assert.equal(subject.sourceSha256, digest(fixtureInventory()))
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

function verifyOperations(record, read, members = Object.keys(record.members)) {
  assert.equal(record.version, 1)
  assert.deepEqual(record.boundary, boundary)
  assert.deepEqual(record.executions.map(execution => execution.check), ops)
  assert.equal(record.distribution.name, lab)
  assert.deepEqual([record.distribution.version, record.distribution.sha256], dependencies[lab])
  assert.equal(record.distribution.integrity,
    'sha512-5UyJQ2wlgyi7JbkAhrc5kJVKm/WAFrRisNK6JYXtxfpJUjsDVzMT4xVM0p04axyydW9Eb20XhitS3nG3B6TLtQ==')
  assert.deepEqual([...members].sort(), Object.keys(record.members).sort(), 'Artifact inventory mismatch')
  for (const key of members) assert.deepEqual(itemIdentity(read(key)), record.members[key],
    'Altered artifact member: ' + key)
  for (const [index, check] of ops.entries()) {
    const execution = record.executions[index]
    const subject = verifyRunRecord(execution, check, record)
    const original = key => {
      const bytes = read(check + '/' + key)
      assert.deepEqual(itemIdentity(bytes), execution.workspace.identity[key], 'Native output identity mismatch')
      assert(bytes.length > 0, 'Empty native report')
      return bytes
    }
    read(check + '/stdout.txt')
    read(check + '/stderr.txt')
    if (check === 'security') {
      const base = 'reports/security/' + fixture + '-v0.0.0-security-validation'
      original(base + '.txt')
      const report = parse(original(base + '.json'))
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
      const report = parse(original(base + '.json'))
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
      const terminal = parse(original(outcome))
      assert.equal(terminal.schemaVersion, '1.0.0')
      assert.equal(terminal.executionId, path.posix.basename(path.posix.dirname(outcome)))
      assert.equal(terminal.evidence.exitCode, 0)
      const checkEntry = entry => {
        const key = relativePath(execution.command.cwd, entry.path)
        assert.deepEqual(itemIdentity(original(key)), { size: entry.bytes, sha256: entry.sha256 })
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

function acceptArtifact(identity, run, job, artifact, bytes, imageLog) {
  authenticateJob(identity, run, job)
  assert.equal(run.status, 'completed')
  assert.equal(run.conclusion, 'success')
  assert.equal(job.status, 'completed')
  assert.equal(job.conclusion, 'success')
  assert.equal(artifact.name, artifactName(identity.run, identity.attempt))
  assert.equal(artifact.expired, false)
  assert.equal(posInt(artifact.workflow_run?.id), identity.run)
  assert.equal(artifact.workflow_run?.head_sha, identity.commit)
  assert.equal(artifact.workflow_run?.repository_id, run.repository.id)
  assert.equal(artifact.workflow_run?.head_branch, branch)
  posInt(artifact.id)
  assert.equal(artifact.digest, 'sha256:' + hash(bytes), 'GitHub artifact digest mismatch')
  assert.equal(artifact.size_in_bytes, bytes.length)
  assert.equal(imageLog.name, runnerImages[identity.image])
  assert.equal(imageLog.version, identity.imageVersion)
}

function zipMembers(file) {
  // Read in place and reject duplicate and nonportable paths before interpreting any member.
  const code = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [IO.Compression.ZipFile]::OpenRead($env:KIT_HOSTED_EVIDENCE_ZIP)',
    'try { foreach ($entry in $zip.Entries) {',
    '  if ($entry.Length -gt 4000000) { throw "Oversize evidence member" }',
    '  $mem = New-Object IO.MemoryStream',
    '  $inputStream = $entry.Open()',
    '  try { $inputStream.CopyTo($mem) } finally { $inputStream.Dispose() }',
    '  @{name=$entry.FullName;bytes=[Convert]::ToBase64String($mem.ToArray())} | ConvertTo-Json -Compress',
    '} } finally { $zip.Dispose() }',
  ].join('\n')
  const output = result('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
    { env: { SystemRoot: 'C:\\Windows', KIT_HOSTED_EVIDENCE_ZIP: file } })
  const entries = new Map()
  for (const line of output.trim().split(/\r?\n/)) {
    const entry = parse(line)
    assert(/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(entry.name) &&
      !entry.name.split('/').some(part => part === '.' || part === '..') &&
      !entries.has(entry.name.toLowerCase()), 'Invalid artifact member path')
    entries.set(entry.name.toLowerCase(), Buffer.from(entry.bytes, 'base64'))
  }
  return entries
}

function runnerImage(job) {
  const log = api('jobs/' + posInt(job.id) + '/logs').toString()
  const setup = log.split('##[group]Runner Image\r\n').at(1) ?? log.split('##[group]Runner Image\n').at(1)
  assert(setup, 'GitHub setup log has no runner image')
  const group = setup.split('##[endgroup]', 1)[0]
  return { name: /^.*\bImage: (\S+)\s*$/m.exec(group)?.[1]?.toLowerCase(),
    version: /^.*\bVersion: (\d+(?:\.\d+)+)\s*$/m.exec(group)?.[1] }
}

function retain(id, attemptNumber, commit, canonical) {
  assert(commitSha.test(commit))
  const { run, job } = readJob(posInt(id), posInt(attemptNumber))
  assert.equal(run.head_sha, commit)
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
    writeJson(path.join(out, 'independent-verification.json'), { version: 1,
      verification: 'INCOMPLETE_NO_HOSTED_ARTIFACT', error })
    console.log(JSON.stringify({ path: out, verified: false, error }))
    process.exitCode = 1
    return
  }
  const artifact = matching[0]
  writeJson(path.join(out, 'artifact-metadata.json'), artifact)
  const archive = path.join(out, 'hosted-evidence.zip')
  write(archive, api('artifacts/' + posInt(artifact.id) + '/zip'))
  const verdict = attempt(() => {
    const members = zipMembers(archive)
    const read = key => {
      assert(members.has(key), 'Missing artifact member: ' + key)
      return members.get(key)
    }
    const record = parse(read('hosted.json'))
    acceptArtifact(record.identity, run, job, artifact, fs.readFileSync(archive), imageLog)
    assert.equal(record.identity.commit, commit)
    verifyOperations(record, read, [...members.keys()].filter(key => key !== 'hosted.json'))
    for (const [field, key] of Object.entries({ workflow, driver: 'scripts/qualification/hostedExternalLabReadiness.mjs',
      shared: 'scripts/qualification/externalLabReadiness.mjs' })) {
      const source = parse(gh('api', '--hostname', 'github.com',
        'repos/' + repository + '/contents/' + key + '?ref=' + commit))
      const bytes = Buffer.from(source.content, 'base64')
      const actual = record.executions[0].before[field]
      // GitHub's Windows checkout may translate text; verify both allowed representations.
      assert([hash(bytes), hash(Buffer.from(bytes.toString().replace(/\r?\n/g, '\r\n')))].includes(actual.sha256),
        'Unexpected workflow or driver content: ' + field)
    }
    return { identity: record.identity, boundary: record.boundary, distribution: record.distribution,
      subject: record.executions[0].before.subject, runtime: record.executions[0].before.runtime,
      host: record.executions[0].before.host, native: record.executions.map(run => run.nativeExit) }
  })
  writeJson(path.join(out, 'independent-verification.json'), { version: 1, artifact: fileIdentity(archive),
    verification: 'RETAINED_EVIDENCE_AND_AUTHENTICATED_GITHUB_METADATA', ...verdict })
  console.log(JSON.stringify({ path: out, verified: Boolean(verdict.identity), error: verdict.error }))
  if (verdict.error) process.exitCode = 1
}

export { acceptArtifact, authenticateJob, authenticateRuntime, install, lockfileEntry, verifyOperations, verifyRunRecord }

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    const [mode, ...args] = process.argv.slice(2)
    if (mode === 'hosted' && args.length === 0) await hosted()
    else if (mode === 'retain' && args.length === 4) retain(...args)
    else throw new Error('Expected hosted or retain <run> <attempt> <commit> <canonical-root>')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
