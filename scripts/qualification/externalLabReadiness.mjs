import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const script = fileURLToPath(import.meta.url)
const name = '@dailephd/my-dev-kit-lab'
const archiveName = 'dailephd-my-dev-kit-lab-0.11.1.tgz'
const approved = Object.freeze({
  name,
  version: '0.11.1',
  sha256: '36f9a2f19fa7bfec6ce908ff628b66e87f9643e9b81678c054a3d6e215473025',
  integrity: 'sha512-5UyJQ2wlgyi7JbkAhrc5kJVKm/WAFrRisNK6JYXtxfpJUjsDVzMT4xVM0p04axyydW9Eb20XhitS3nG3B6TLtQ==',
  cli: 'dist/scripts/cli.js',
})
const admissionPath = '.my-dev-kit-context/readiness/v1.16.5/execution-01/replacement-validator-admission.json'
const replacementLock = '5fbc260158e8ae1d26534a548552ef314f070ac5cf6f15f4bb11c0954bdd6cf5'
const retainedQualification = '8701891b377bf03bcf131fefa00495ddfd642a2606a60373f69c57c7f672e663'
const guardedSubjectDriver = Object.freeze({
  sha256: '933a7f3edd35d23f797052c0213ed9b1aeca8baabe9b203734dd3dd499fe7e00', size: 47354,
})
const generatedSubjectRoots = ['.my-dev-kit-workflow/tmp/test-runs/v114', 'node_modules/.vite', 'node_modules/.vite-temp']
const guardedBoundary = Object.freeze({
  execution: 'AUTHENTICATED_TRUSTED_TOOL',
  resourceOwnership: 'ADMITTED_INDEPENDENT_SUBJECT_AND_KIT_WORKSPACE',
  nodeWriteRestrictions: 'NODE_PERMISSION_GUARD_WHERE_INHERITED',
  mutationDetection: 'PRE_POST_OBSERVATION',
  nativeOsWriteConfinement: 'NOT_ESTABLISHED',
})
const legacyCandidate = '002d384821492e1f9450555db4d72eb2c0fba2be'
const legacySubjectAdmission = 'cad10ebc1e9ccb170faa9dee3e033c59fa1402109211dbc88845e8d742c74337'
const hash = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)
const digest = value => hash(JSON.stringify(value))
function json(file) {
  return parseJson(fs.readFileSync(file))
}
function parseJson(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8'
  return JSON.parse(bytes.toString(encoding).replace(/^\uFEFF/, ''))
}
const write = (file, bytes) => fs.writeFileSync(file, bytes, { flag: 'wx' })
const samePath = (a, b) => path.relative(a, b) === ''
const within = (root, file) => {
  const relative = path.relative(root, file)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

function component(value) {
  assert(value && !/[<>:"/\\|?*\x00-\x1f]/.test(value) && !/[. ]$/.test(value) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value), 'Invalid path component: ' + value)
}

// Reject links at every component, including ancestors of paths we will create.
export function owned(root, candidate) {
  const absolute = path.resolve(candidate)
  assert(within(root, absolute), 'Path outside approved owner: ' + absolute)
  const parsed = path.parse(absolute)
  let cursor = parsed.root
  for (const part of absolute.slice(cursor.length).split(path.sep).filter(Boolean)) {
    component(part)
    cursor = path.join(cursor, part)
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false })
    if (stat) {
      assert(!stat.isSymbolicLink() && samePath(fs.realpathSync(cursor), cursor), 'Linked path: ' + cursor)
      assert(!stat.isFile() || stat.nlink === 1, 'Hardlinked file: ' + cursor)
    }
  }
  return absolute
}

function fileIdentity(file, platformOwned = false) {
  const entry = fs.lstatSync(file)
  assert(entry.isFile() && (platformOwned || entry.nlink === 1), 'Expected unshared regular file: ' + file)
  const handle = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(handle)
    assert(stat.isFile() && stat.ino === entry.ino && stat.dev === entry.dev &&
      (platformOwned || stat.nlink === 1), 'Inventory member changed: ' + file)
    const hasher = createHash('sha256')
    const block = Buffer.allocUnsafe(Math.max(1, Math.min(stat.size, 256 * 1024)))
    let size = 0
    for (let read; (read = fs.readSync(handle, block, 0, block.length, null)) !== 0;) {
      size += read
      hasher.update(block.subarray(0, read))
    }
    assert(size === stat.size && fs.fstatSync(handle).mtimeMs === stat.mtimeMs, 'Inventory member changed: ' + file)
    return { sha256: hasher.digest('hex'), size }
  } finally {
    fs.closeSync(handle)
  }
}

function ledger(root, { skip = () => false, directories } = {}) {
  assert(fs.lstatSync(root).isDirectory(), 'Expected inventory directory: ' + root)
  const members = {}
  const visit = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, entry)
      const key = prefix + entry
      const stat = fs.lstatSync(file)
      assert(!stat.isSymbolicLink() && samePath(fs.realpathSync(file), file), 'Linked inventory member: ' + file)
      if (skip(key, stat)) continue
      if (stat.isDirectory()) {
        directories?.push(key)
        visit(file, key + '/')
      }
      else Object.defineProperty(members, key, { value: fileIdentity(file), enumerable: true })
    }
  }
  visit(root, '')
  return Object.fromEntries(Object.entries(members).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

function requireIntegrity(bytes, integrity) {
  assert(/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity), 'Expected registry SHA-512 integrity')
  assert.equal('sha512-' + hash(bytes, 'sha512', 'base64'), integrity, 'Registry integrity mismatch')
}

// npm's pinned distributions use regular ustar package members. No extraction is needed.
export function packageLedger(bytes) {
  const tar = gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 })
  const members = new Map()
  const seen = new Set()
  let metadata
  let offset = 0
  const field = (start, length) => tar.toString('utf8', offset + start, offset + start + length).split('\0')[0]
  while (offset + 512 <= tar.length && tar.subarray(offset, offset + 512).some(Boolean)) {
    const type = field(156, 1)
    const prefix = field(345, 155)
    const filename = (prefix ? prefix + '/' : '') + field(0, 100)
    const [top, ...parts] = filename.split('/')
    assert(top === 'package' && parts.length && (type === '0' || type === ''), 'Unsupported archive member: ' + filename)
    for (const part of parts) component(part)
    const relative = parts.join('/')
    assert(!seen.has(relative.toLowerCase()), 'Duplicate archive member: ' + filename)
    seen.add(relative.toLowerCase())
    const sizeText = field(124, 12).trim()
    assert(/^[0-7]+$/.test(sizeText), 'Invalid archive member size')
    const size = Number.parseInt(sizeText, 8)
    const end = offset + 512 + size
    assert(end <= tar.length, 'Truncated archive')
    const data = tar.subarray(offset + 512, end)
    members.set(relative, { sha256: hash(data), size })
    if (relative === 'package.json') metadata = JSON.parse(data)
    offset += 512 + Math.ceil(size / 512) * 512
  }
  assert(metadata && offset + 1024 <= tar.length && !tar.subarray(offset).some(Boolean), 'Invalid archive terminator or metadata')
  return { metadata, members: Object.fromEntries([...members].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) }
}

export function admit(bytes, policy = approved) {
  assert.equal(hash(bytes), policy.sha256, 'Unapproved Lab archive')
  requireIntegrity(bytes, policy.integrity)
  const { metadata, members } = packageLedger(bytes)
  assert.equal(metadata.name, policy.name)
  assert.equal(metadata.version, policy.version)
  assert.equal(metadata.bin?.['my-dev-kit-lab'], policy.cli)
  assert(metadata.type === 'module' && Object.hasOwn(members, policy.cli), 'Missing declared Lab executable')
  return { ...policy, members, memberLedgerSha256: digest(members) }
}

function native(executable, args, options) {
  return spawnSync(executable, args, { ...options, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
}

function result(executable, args, options) {
  const command = native(executable, args, options)
  assert.equal(command.status, 0, command.error?.message ?? String(command.stderr))
  return String(command.stdout)
}

function windowsPrerequisites(node, nodeHome, git) {
  assert(process.platform === 'win32' && Number(process.versions.node.split('.')[0]) >= 24,
    'This qualification requires Windows and Node >=24')
  const system = 'C:/Windows/System32'
  const npm = path.join(nodeHome, 'node_modules/npm/bin/npm-cli.js')
  const files = [node, npm, path.join(nodeHome, 'npm.cmd'), git, path.join(system, 'cmd.exe'),
    path.join(system, 'taskkill.exe'), path.join(system, 'WindowsPowerShell/v1.0/powershell.exe')]
  return { node, npm, git, platform: process.platform, architecture: process.arch,
    versions: process.versions, npmTreeSha256: digest(ledger(path.join(nodeHome, 'node_modules/npm'))),
    prerequisites: Object.fromEntries(files.map(file => [file, fileIdentity(file, true)])),
    path: [nodeHome, system, path.dirname(git), path.join(system, 'WindowsPowerShell/v1.0')].join(path.delimiter) }
}

function platform() {
  const node = fs.realpathSync(process.execPath)
  const nodeHome = 'C:/Program Files/nodejs'
  assert(samePath(node, path.join(nodeHome, 'node.exe')), 'Unapproved platform Node')
  return windowsPrerequisites(node, nodeHome, 'C:/Program Files/Git/cmd/git.exe')
}

// Native fixtures bind the already running host supplied by the test runner.
// The production configuration always uses platform(), never this entrypoint.
export function windowsTestPlatform() {
  const node = fs.realpathSync(process.execPath)
  const nodeHome = path.dirname(node)
  assert(samePath(node, path.join(nodeHome, 'node.exe')), 'Expected Windows Node executable')
  const git = fs.realpathSync(result('C:/Windows/System32/where.exe', ['git.exe'], {
    cwd: nodeHome, env: { SystemRoot: 'C:\\Windows', PATH: process.env.PATH, PATHEXT: '.COM;.EXE;.BAT;.CMD' },
  }).trim().split(/\r?\n/, 1)[0])
  assert(!within(process.cwd(), node) && !within(process.cwd(), git), 'Test host cannot use project executables')
  return windowsPrerequisites(node, nodeHome, git)
}

function environment(host, scratch) {
  return {
    PATH: host.path,
    SystemRoot: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    TEMP: scratch, TMP: scratch, HOME: scratch, USERPROFILE: scratch,
    APPDATA: scratch, LOCALAPPDATA: scratch,
    npm_config_cache: path.join(scratch, 'npm-cache'),
    npm_config_userconfig: path.join(scratch, 'absent-user.npmrc'),
    npm_config_globalconfig: path.join(scratch, 'absent-global.npmrc'),
    npm_config_registry: 'https://registry.npmjs.org/',
    npm_config_ignore_scripts: 'true',
    npm_config_update_notifier: 'false',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(scratch, 'absent-gitconfig'),
    GIT_OPTIONAL_LOCKS: '0',
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    PLAYWRIGHT_BROWSERS_PATH: path.join(scratch, 'playwright'),
  }
}

function resolutionProbe(host, from, specs, cwd, env) {
  const source = [
    "import { createRequire } from 'node:module';",
    "import { pathToFileURL, fileURLToPath } from 'node:url';",
    'const [from, ...specs] = process.argv.slice(1);',
    'const url = pathToFileURL(from).href;',
    'const resolve = createRequire(url).resolve;',
    'const attempt = f => { try { return f() } catch (e) {',
    "if (['ERR_PACKAGE_PATH_NOT_EXPORTED','MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND'].includes(e.code)) return null; throw e } };",
    'console.log(JSON.stringify(Object.fromEntries(specs.map(s => [s, {',
    '  require: attempt(() => resolve(s)), import: attempt(() => fileURLToPath(import.meta.resolve(s, url)))',
    '}]))));',
  ].join('\n')
  return JSON.parse(result(host.node, ['--experimental-import-meta-resolve', '--input-type=module', '-e',
    source, from, ...specs], { cwd, env }))
}

function registryUrl(packageName, version) {
  assert(/^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(packageName) && /^\d+\.\d+\.\d+$/.test(version))
  return 'https://registry.npmjs.org/' + packageName + '/-/' + packageName.split('/').at(-1) + '-' + version + '.tgz'
}

function runtimePlan(root, distribution, archive, legacy) {
  const manifestPath = owned(root, path.join(root, 'package.json'))
  const lockPath = owned(root, path.join(root, 'package-lock.json'))
  const manifest = json(manifestPath)
  const lock = json(lockPath)
  const lockfile = fileIdentity(lockPath)
  if (legacy) {
    assert.equal(lockfile.sha256, replacementLock, 'Replacement lockfile mismatch')
    assert.equal(fileIdentity(manifestPath).sha256, '268ded97c08f1298808d97ee701907cd7db627901aa11fc760be859e7c8acea8',
      'Replacement manifest mismatch')
  }
  assert.equal(lock.lockfileVersion, 3)
  assert.deepEqual(manifest.dependencies, lock.packages[''].dependencies)
  assert.deepEqual(Object.keys(manifest.dependencies), [name])
  const packages = []
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key) continue
    const match = /^node_modules\/((?:@[a-z0-9-]+\/)?[a-z0-9-]+)$/.exec(key)
    assert(match && !entry.link, 'Unsupported consumer lock location: ' + key)
    const packageName = match[1]
    const location = owned(root, path.join(root, key))
    if (entry.optional && entry.os && !entry.os.includes(process.platform) && !fs.existsSync(location)) continue
    const primary = packageName === name
    if (primary) {
      assert.equal(entry.integrity, distribution.integrity)
      assert.equal(entry.version, distribution.version)
      assert.equal(entry.resolved, manifest.dependencies[name])
      assert(entry.resolved.startsWith('file:'), 'Expected archive-based Lab installation')
      if (!legacy) assert(samePath(path.resolve(root, entry.resolved.slice(5)), archive), 'Unexpected Lab lockfile archive')
    } else {
      assert.equal(entry.resolved, registryUrl(packageName, entry.version))
    }
    packages.push({ packageName, location, version: entry.version, integrity: entry.integrity,
      registry: primary ? registryUrl(name, entry.version) : entry.resolved })
  }
  assert(packages.some(entry => entry.packageName === name), 'Lab missing from consumer lock')
  return { root, manifest: { path: manifestPath, ...fileIdentity(manifestPath) },
    lockfile: { path: lockPath, ...lockfile }, packages }
}

function archiveFor(config, pkg) {
  return owned(config.root, path.join(config.durable,
    pkg.packageName === name ? archiveName : pkg.packageName.replace(/[@/]/g, '-') + '-' + pkg.version + '.tgz'))
}

function inspectRuntime(config, distribution, archive, host) {
  const plan = config.runtimePlan(distribution, archive)
  owned(config.root, plan.root)
  const modules = owned(plan.root, path.join(plan.root, 'node_modules'))
  const installed = ledger(modules)
  const answer = []
  for (const pkg of plan.packages) {
    const retained = archiveFor(config, pkg)
    const bytes = fs.readFileSync(retained)
    requireIntegrity(bytes, pkg.integrity)
    const { metadata, members } = packageLedger(bytes)
    assert.equal(metadata.name, pkg.packageName)
    assert.equal(metadata.version, pkg.version)
    const relative = path.relative(modules, pkg.location).split(path.sep).join('/') + '/'
    const actual = Object.fromEntries(Object.entries(installed)
      .filter(([key]) => key.startsWith(relative)).map(([key, value]) => [key.slice(relative.length), value]))
    assert.deepEqual(actual, members, 'Installed member mismatch: ' + pkg.packageName)
    const dependencies = Object.keys(metadata.dependencies ?? {})
    const importer = path.join(pkg.location, pkg.packageName === name ? distribution.cli : 'package.json')
    // Kit is CLI-only. Lab resolves its manifest, then opens its declared bin.
    const specifier = dependency => dependency === '@dailephd/my-dev-kit' ? dependency + '/package.json' : dependency
    const found = config.resolve(host, importer, dependencies.map(specifier))
    const routes = Object.fromEntries(dependencies.map(dependency => [dependency, found[specifier(dependency)]]))
    for (const dependency of dependencies) {
      const expected = plan.packages.find(candidate => candidate.packageName === dependency)
      assert(expected && Object.values(routes[dependency] ?? {}).some(Boolean), 'Unresolved runtime dependency: ' + dependency)
      for (const value of Object.values(routes[dependency]).filter(Boolean)) {
        const entry = owned(expected.location, value)
        assert(fs.lstatSync(entry).isFile(), 'Dependency entrypoint is not a file')
      }
    }
    const executables = typeof metadata.bin === 'string' ? [metadata.bin] : Object.values(metadata.bin ?? {})
    for (const executable of executables) {
      const entry = owned(pkg.location, path.resolve(pkg.location, executable))
      assert(fs.lstatSync(entry).isFile(), 'Invalid declared executable')
    }
    answer.push({ ...pkg, retainedArchive: { path: retained, sha256: hash(bytes) },
      memberCount: Object.keys(members).length, memberLedgerSha256: digest(members), routes })
  }
  for (const key of Object.keys(installed)) {
    assert(key === '.package-lock.json' || key.startsWith('.bin/') ||
      answer.some(pkg => key.startsWith(path.relative(modules, pkg.location).split(path.sep).join('/') + '/')),
    'Unadmitted installed member: ' + key)
  }
  const lab = answer.find(pkg => pkg.packageName === name)
  const cli = owned(lab.location, path.join(lab.location, distribution.cli))
  return { root: plan.root, manifest: plan.manifest, lockfile: plan.lockfile, cli: { path: cli, ...fileIdentity(cli) },
    packageRoot: lab.location, installedLedgerSha256: digest(installed), packages: answer }
}

function resource(physicalPath, identity, purpose, producer, capabilities) {
  return { owner: 'my-dev-kit', physicalPath, identity, purpose, producer,
    currentConsumers: ['externalLabReadiness'], retentionTier: 2, protectedLiveInput: true,
    retirementPrerequisite: 'Independent verification complete and explicit closeout authorization',
    requiredVerificationCapabilities: capabilities }
}

const bytesCapability = 'AUTHENTICATE_RETAINED_BYTES'
const verifyCapability = 'RUN_CURRENT_INDEPENDENT_VERIFIER'
const replayCapability = 'REPLAY_HISTORICAL_RUN'
const live = [bytesCapability, verifyCapability, replayCapability]

function runtimeResources(runtime) {
  return [
    resource(runtime.root, runtime.installedLedgerSha256, 'Consumer runtime and installed closure', 'npm consumer installation', live),
    resource(runtime.manifest.path, runtime.manifest.sha256, 'Consumer manifest', 'npm consumer installation', live),
    resource(runtime.lockfile.path, runtime.lockfile.sha256, 'Exact consumer lockfile', 'npm consumer installation', live),
    ...runtime.packages.flatMap(pkg => [
      resource(pkg.location, pkg.memberLedgerSha256, 'Installed ' + pkg.packageName, 'npm consumer installation', live),
      resource(pkg.retainedArchive.path, pkg.retainedArchive.sha256, 'Authenticated distribution for ' + pkg.packageName, 'npm registry', live),
    ]),
  ]
}

function seal(file, kind, body) {
  const payload = { kind, version: 1, ...body }
  const record = { ...payload, identity: digest(payload) }
  write(file, JSON.stringify(record, null, 2) + '\n')
  return record
}

function unseal(file, kind) {
  const { identity, ...payload } = json(file)
  assert.equal(payload.kind, kind)
  assert.equal(payload.version, 1)
  assert.equal(payload.recordPath, file, 'Record path mismatch')
  assert.equal(identity, digest(payload), 'Record seal mismatch')
  return { ...payload, identity }
}

function output(config, value) {
  const out = owned(config.evidence, value)
  assert(samePath(path.dirname(out), config.evidence), 'Output must be a direct qualification directory')
  assert(/^[a-z0-9][a-z0-9-]*$/.test(path.basename(out)), 'Invalid qualification directory identifier')
  assert(!fs.lstatSync(out, { throwIfNoEntry: false }), 'Output already exists')
  return out
}

function newDirectory(config, dir) {
  owned(config.root, dir)
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  fs.mkdirSync(dir)
  owned(config.root, dir)
  return dir
}

function recordPath(config, value, expectedName) {
  const file = owned(config.evidence, value)
  assert(path.basename(file) === expectedName && samePath(path.dirname(path.dirname(file)), config.evidence),
    'Invalid evidence record path')
  return file
}

function gitSubject(target, host, env) {
  const metadata = owned(target, path.join(target, '.git'))
  assert(fs.lstatSync(metadata, { throwIfNoEntry: false })?.isDirectory(), 'Independent Git directory required')
  const git = (...args) => result(host.git, ['--no-replace-objects', '-C', target, ...args], { cwd: target, env })
  for (const entry of ['commondir', 'gitdir', 'config.worktree', 'shallow', 'info/grafts',
    'objects/info/alternates', 'objects/info/http-alternates', 'worktrees', 'modules']) {
    assert(!fs.lstatSync(path.join(metadata, entry), { throwIfNoEntry: false }), 'Shared or unsupported Git metadata: ' + entry)
  }
  const config = owned(metadata, path.join(metadata, 'config'))
  for (const binding of git('config', '--file', config, '--no-includes', '--null', '--list').split('\0').filter(Boolean)) {
    const key = binding.split('\n', 1)[0]
    assert(/^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|autocrlf)|remote\.origin\.(url|fetch)|branch\..+\.(remote|merge))$/.test(key),
      'Unsupported subject Git configuration: ' + key)
  }
  assert(samePath(git('rev-parse', '--show-toplevel').trim(), target), 'Wrong target repository')
  for (const flag of ['--git-dir', '--git-common-dir']) {
    assert(samePath(git('rev-parse', '--path-format=absolute', flag).trim(), metadata), 'Wrong Git metadata directory')
  }
  assert.equal(git('remote', 'get-url', 'origin').trim(), 'https://github.com/dailephd/my-dev-kit.git', 'Wrong subject origin')
  return { git, metadata }
}

function subjectInstallation(target, members) {
  const manifest = json(path.join(target, 'package.json'))
  const lock = json(path.join(target, 'package-lock.json'))
  assert(manifest.name && lock.lockfileVersion === 3 && lock.packages?.['']?.name === manifest.name &&
    manifest.version === lock.packages[''].version && !manifest.workspaces,
    'Expected qualified subject manifest and npm lockfile')
  const locations = new Map([['', manifest]])
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key) continue
    assert(/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)*node_modules\/(?:@[^/]+\/)?[^/]+$/.test(key),
      'Invalid locked subject dependency path')
    assert(!entry.link && /^https:\/\//.test(entry.resolved ?? '') && entry.integrity,
      'Linked or unqualified subject dependency: ' + key)
    const file = owned(target, path.join(target, key, 'package.json'))
    if (!Object.hasOwn(members, key + '/package.json')) {
      assert(entry.optional || entry.devOptional, 'Missing locked subject dependency: ' + key)
      continue
    }
    const installed = json(file)
    assert.equal(installed.version, entry.version, 'Wrong installed subject dependency: ' + key)
    if (installed.main) owned(path.dirname(file), path.resolve(path.dirname(file), installed.main))
    locations.set(key, installed)
  }
  for (const [key, installed] of locations) {
    const required = { ...installed.dependencies, ...installed.peerDependencies,
      ...(!key ? installed.devDependencies : {}) }
    for (const name of Object.keys({ ...required, ...installed.optionalDependencies })) {
      assert(/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name), 'Invalid subject dependency name')
      let cursor = path.resolve(target, key)
      let local = false
      for (; within(target, cursor); cursor = path.dirname(cursor)) {
        const route = path.join(cursor, 'node_modules', name)
        if (locations.has(path.relative(target, route).split(path.sep).join('/'))) {
          local = true
          break
        }
        assert(!fs.existsSync(route), 'Unqualified subject dependency route: ' + route)
        if (samePath(cursor, target)) break
      }
      if (local) continue
      assert(Object.hasOwn(installed.optionalDependencies ?? {}, name) || installed.peerDependenciesMeta?.[name]?.optional,
        'Missing contained subject dependency: ' + name)
      for (let ancestor = path.dirname(target); ; ancestor = path.dirname(ancestor)) {
        assert(!fs.existsSync(path.join(ancestor, 'node_modules', name)), 'Escaping subject dependency: ' + name)
        if (ancestor === path.dirname(ancestor)) break
      }
    }
  }
  const bins = typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(manifest.bin ?? {})
  for (const bin of bins) {
    const entry = owned(target, path.resolve(target, bin))
    assert(Object.hasOwn(members, path.relative(target, entry).split(path.sep).join('/')), 'Missing qualified subject executable')
  }
}

// Called by admission against the approved clone and repeated during run/verify.
export function inspectValidationSubject(target, candidate, host, scratch, outputRoots) {
  validateCandidate(candidate)
  assert(Array.isArray(outputRoots) && new Set(outputRoots).size === outputRoots.length &&
    outputRoots.every(key => generatedSubjectRoots.includes(key)), 'Unapproved subject generated-output root')
  const metadata = path.join(target, '.git')
  const directories = []
  const members = ledger(target, { directories, skip(key, stat) {
    if (!outputRoots.includes(key)) return false
    assert(stat.isDirectory(), 'Expected subject output directory: ' + key)
    return true
  } })
  const { git } = gitSubject(target, host, { ...environment(host, scratch),
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0' })
  assert.equal(git('rev-parse', 'HEAD').trim(), candidate, 'Wrong target candidate')
  const tracked = new Set()
  for (const entry of git('ls-tree', '-rz', '--full-tree', 'HEAD').split('\0').filter(Boolean)) {
    const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/s.exec(entry)
    assert(match, 'Unsupported subject Git tree entry')
    const [, , blob, key] = match
    assert(Object.hasOwn(members, key) && !outputRoots.some(dir => key === dir || key.startsWith(dir + '/')),
      'Missing or generated tracked subject file: ' + key)
    const bytes = fs.readFileSync(owned(target, path.join(target, key)))
    const actual = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
    assert.equal(actual, blob, 'Changed tracked subject file: ' + key)
    tracked.add(key)
  }
  assert.equal(git('diff', '--cached', '--name-only', 'HEAD', '--').trim(), '', 'Subject Git index differs from candidate')
  assert(tracked.has('package.json') && tracked.has('package-lock.json'), 'Expected tracked subject package inputs')
  const installed = key => /^(?:\.git|node_modules|dist)(?:\/|$)/.test(key)
  const approvedDirectories = new Set(['.git', 'node_modules', 'dist'])
  for (const key of [...tracked, ...outputRoots]) {
    for (let dir = path.posix.dirname(key); dir !== '.'; dir = path.posix.dirname(dir)) approvedDirectories.add(dir)
  }
  for (const key of Object.keys(members)) {
    assert(tracked.has(key) || installed(key), 'Unapproved subject file: ' + key)
    assert(!/^(?:node_modules\/\.bin\/)?(?:node|npm|npx|git|cmd|taskkill|powershell)(?:\.(?:com|exe|cmd|bat|ps1))?$/i.test(key),
      'Subject shadows a platform executable: ' + key)
  }
  for (const key of directories) assert(installed(key) || approvedDirectories.has(key), 'Unapproved subject directory: ' + key)
  subjectInstallation(target, members)
  for (const key of outputRoots) {
    const dir = owned(target, path.join(target, key))
    assert(fs.lstatSync(path.dirname(dir), { throwIfNoEntry: false })?.isDirectory(),
      'Missing subject output parent: ' + key)
    if (fs.existsSync(dir)) ledger(dir)
  }
  return { path: target, candidate, tree: git('rev-parse', 'HEAD^{tree}').trim(), metadata,
    sourceSha256: digest(Object.fromEntries([...tracked].map(key => [key, members[key]]))),
    immutableSha256: digest({ members, directories }), manifest: members['package.json'],
    lockfile: members['package-lock.json'], generatedOutputs: outputRoots.map(key => path.join(target, key)) }
}

function validateCandidate(candidate) {
  assert(typeof candidate === 'string' && candidate.length === 40 && /^[0-9a-f]+$/.test(candidate),
    'Expected full candidate SHA')
}

export function admitValidationSubject(config, value, candidate, host) {
  validateCandidate(candidate)
  const target = path.resolve(value)
  assert(![config.root, config.implementation].some(dir => samePath(dir, target)), 'Development checkout cannot be the validation subject')
  owned(config.subjects, target)
  assert(samePath(path.dirname(target), config.subjects), 'Expected a direct Kit-owned validation subject')
  const legacy = candidate === legacyCandidate
  // Only private fixture configurations supply a fixed admission path.
  const fixtureAdmission = config.subjectAdmission
  if (fixtureAdmission === undefined) {
    const expected = path.join(config.subjects, legacy ? 'final-002d3848' : 'final-' + candidate)
    assert.equal(target, expected, 'Wrong target path for candidate')
  }
  const file = owned(config.root, fixtureAdmission ?? path.join(config.evidence,
    legacy ? 'validation-subject-admission.json' : 'subject-admissions/' + candidate + '.json'))
  const identity = fileIdentity(file)
  if (legacy && fixtureAdmission === undefined) {
    assert.equal(identity.sha256, legacySubjectAdmission, 'Legacy subject admission identity mismatch')
  }
  const bytes = fs.readFileSync(file)
  assert(hash(bytes) === identity.sha256 && bytes.length === identity.size, 'Subject admission changed while reading')
  const admission = parseJson(bytes)
  assert(admission.version === 1 && admission.subject?.path === target && admission.subject.candidate === candidate,
    'Wrong target or candidate for subject admission')
  const subject = inspectValidationSubject(target, candidate, host, config.scratch, admission.outputRoots)
  assert.deepEqual(subject, admission.subject, 'Validation subject differs from admission')
  return { ...subject, admission: { path: file, ...identity } }
}

function configFor(root) {
  root = owned(root, root)
  const workflow = path.join(root, '.my-dev-kit-workflow')
  const durable = owned(root, path.join(workflow, 'tools/lab-0.11.1'))
  const staging = path.join(durable, 'consumer')
  const scratch = owned(root, path.join(workflow, 'tmp/external-lab-readiness'))
  const evidence = owned(root, path.join(root, '.my-dev-kit-context/readiness/external-lab'))
  const implementation = owned(root, path.join(workflow, 'worktrees/facts03-candidate-fix'))
  const admission = owned(root, path.join(root, admissionPath))
  const approvedReplacementParent = path.join(workflow, 'tmp/facts03-v1165-readiness')
  const selectRuntime = () => {
    if (fs.existsSync(admission)) {
      assert.equal(fileIdentity(admission).sha256, 'fcfa83ab188f519383834777a7aa2ec11de290253b90374a013c949fd3a8d90e',
        'Replacement admission identity mismatch')
      const packageRoot = owned(approvedReplacementParent, json(admission).path)
      const replacement = path.resolve(packageRoot, '../../..')
      assert(samePath(path.join(replacement, 'node_modules', name), packageRoot), 'Invalid replacement admission path')
      if (fs.existsSync(replacement)) return { location: replacement, legacy: true }
    }
    return { location: staging, legacy: false }
  }
  const config = {
    root, evidence, scratch, durable, implementation, approved, retainedQualification,
    subjects: path.join(approvedReplacementParent, 'subjects'),
    platform, native,
    resolve: (host, importer, deps) => deps.length ? resolutionProbe(host, importer, deps, root, environment(host, scratch)) : {},
    selectRuntime,
    admissionIdentity: () => fs.existsSync(admission) ? { path: admission, ...fileIdentity(admission) } : null,
    runtimePlan: (distribution, archive) => {
      const { location, legacy } = selectRuntime()
      return runtimePlan(location, distribution, archive, legacy)
    },
    async fetchPackage(pkg) {
      const response = await fetch(pkg.registry, { redirect: 'error', signal: AbortSignal.timeout(120_000) })
      assert(response.ok, 'Registry archive unavailable: ' + pkg.packageName)
      return Buffer.from(await response.arrayBuffer())
    },
    install(host, archive, working) {
      newDirectory({ root }, staging)
      const spec = 'file:' + path.relative(staging, archive).split(path.sep).join('/')
      write(path.join(staging, 'package.json'), JSON.stringify({ private: true, dependencies: { [name]: spec } }))
      result(host.node, [host.npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev'],
        { cwd: staging, env: environment(host, working) })
    },
    target: (value, candidate, host) => admitValidationSubject(config, value, candidate, host),
  }
  return config
}

function retainArchive(config, location, bytes) {
  owned(config.root, location)
  if (!fs.existsSync(location)) write(location, bytes)
  assert.deepEqual(fs.readFileSync(owned(config.root, location)), bytes, 'Conflicting retained archive')
}

export async function prepare(config, { archive, out }) {
  const destination = output(config, out)
  const archiveSource = owned(path.parse(path.resolve(archive)).root, archive)
  const bytes = fs.readFileSync(archiveSource)
  const distribution = admit(bytes, config.approved)
  const host = config.platform()
  const runtime = config.selectRuntime()
  owned(config.root, runtime.location)
  const needsInstall = !fs.existsSync(runtime.location)
  assert(!runtime.legacy || !needsInstall, 'Admitted replacement runtime unavailable')
  if (!needsInstall) {
    assert(fs.existsSync(path.join(runtime.location, 'package-lock.json')), 'Conflicting existing installation')
  }
  const working = owned(config.scratch, path.join(config.scratch, 'prepare-' + path.basename(destination)))
  const available = fs.statfsSync(config.root)
  assert(available.bavail * available.bsize > 512 * 1024 * 1024, 'Insufficient qualification disk capacity')
  newDirectory(config, destination)
  newDirectory(config, working)
  fs.mkdirSync(config.durable, { recursive: true })
  const retained = owned(config.root, path.join(config.durable, archiveName))
  retainArchive(config, retained, bytes)
  if (needsInstall) config.install(host, retained, working)
  for (const pkg of config.runtimePlan(distribution, retained).packages) {
    const filename = archiveFor(config, pkg)
    if (!fs.existsSync(filename)) {
      const downloaded = await config.fetchPackage(pkg, host, working)
      requireIntegrity(downloaded, pkg.integrity)
      retainArchive(config, filename, downloaded)
    }
  }
  const identity = inspectRuntime(config, distribution, retained, host)
  const admission = config.admissionIdentity?.() ?? null
  const resources = runtimeResources(identity)
  if (admission) resources.push(resource(admission.path, admission.sha256, 'Authenticated replacement location', 'Kit replacement admission', live))
  const recordPath = path.join(destination, 'qualification.json')
  return seal(recordPath, 'external-lab-qualification', { recordPath, owner: config.root,
    distribution, archive: retained, archiveSourceProvenance: archiveSource,
    runtime: identity, host, admission, driver: fileIdentity(script), historicalRuntimeEquivalent: false,
    resources })
}

function authenticateRecord(config, file) {
  return unseal(recordPath(config, file, 'qualification.json'), 'external-lab-qualification')
}

export function authenticateQualification(config, file, forSubjectExecution = false) {
  const q = authenticateRecord(config, file)
  assert.equal(q.owner, config.root)
  // The exact accepted custody record can supply runtime identity to a new
  // subject run. Historical runs still use their original path-bound contract.
  if (!forSubjectExecution || q.identity !== config.retainedQualification) {
    assert.deepEqual(q.driver, fileIdentity(script))
  }
  const archive = owned(config.durable, path.join(config.durable, archiveName))
  assert.equal(q.archive, archive)
  const distribution = admit(fs.readFileSync(archive), config.approved)
  assert.deepEqual(distribution, q.distribution)
  const host = config.platform()
  assert.deepEqual(host, q.host, 'Platform prerequisites changed')
  assert(fs.existsSync(owned(config.root, q.runtime.root)), 'Original validator runtime unavailable')
  const runtime = inspectRuntime(config, distribution, archive, host)
  assert.deepEqual(runtime, q.runtime, 'Qualified runtime changed')
  const admission = config.admissionIdentity?.() ?? null
  assert.deepEqual(admission, q.admission)
  const resources = runtimeResources(runtime)
  if (admission) resources.push(resource(admission.path, admission.sha256, 'Authenticated replacement location', 'Kit replacement admission', live))
  assert.deepEqual(resources, q.resources)
  return q
}

export function invocation(q, target, check, work, scratch, outputRoots, hostedPython) {
  const checks = {
    security: ['security', 'validate', '--target', target, '--profile', 'node-cli-package'],
    'code-rot': ['audit', '--target', target, '--types', 'code-rot',
      '--include', 'docs,tests,package,architecture,cli'],
  }
  assert(Object.hasOwn(checks, check), 'Invalid check')
  const environmentIdentity = environment(q.host, scratch)
  if (hostedPython) {
    assert(outputRoots, 'Python prerequisite requires the hosted candidate subject')
    environmentIdentity.PATH += ';' + path.win32.dirname(hostedPython.executable)
  }
  // Limit writes in the Lab Node process and Node descendants that inherit this
  // environment. Native platform tools are trusted prerequisites, not sandboxed.
  // NODE_OPTIONS treats backslashes inside quotes as escapes on Windows.
  const allow = (mode, roots) => roots.map(dir => dir.split(path.sep).join('/')).flatMap(dir => [dir, dir + '/*'])
    .map(dir => '--allow-fs-' + mode + '="' + dir + '"')
  if (outputRoots) {
    Object.assign(environmentIdentity, {
      GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0',
      npm_config_logs_dir: path.join(scratch, 'npm-logs'),
      npm_config_script_shell: environmentIdentity.ComSpec,
      XDG_CACHE_HOME: path.join(scratch, 'cache'),
      XDG_CONFIG_HOME: path.join(scratch, 'config'),
      XDG_DATA_HOME: path.join(scratch, 'data'),
    })
    const testOutputs = path.join(target, generatedSubjectRoots[0])
    if (outputRoots.includes(testOutputs)) environmentIdentity.MY_DEV_KIT_TEST_OUTPUT_ROOT = testOutputs
  }
  environmentIdentity.NODE_OPTIONS = ['--permission', '--allow-child-process',
    ...(outputRoots ? ['--no-global-search-paths'] : []),
    ...allow('read', [work, scratch, q.runtime.root, target, path.dirname(q.host.node),
      ...(outputRoots ? Object.keys(q.host.prerequisites ?? {}) : [])]),
    ...allow('write', [work, scratch, ...(outputRoots ?? [])])].join(' ')
  return { executable: q.host.node, cwd: work, args: [q.runtime.cli.path, '--workspace', work,
    ...checks[check], '--format', 'text,json', '--fail-on', 'blocker'], environment: environmentIdentity }
}

const attempt = operation => {
  try { return { identity: operation() } } catch (error) { return { error: error.message } }
}

function executionPaths(config, evidence) {
  const working = owned(config.root, owned(config.scratch, path.join(config.scratch, 'run-' + path.basename(evidence))))
  return { working, workspace: owned(working, path.join(working, 'workspace')),
    scratch: owned(working, path.join(working, 'scratch')) }
}

function subjectInvocation(config, q, target, check, workspace, scratch, out) {
  assert(![q.runtime.root, workspace, scratch, out, config.implementation].filter(Boolean)
    .some(dir => within(dir, target.path) || within(target.path, dir)), 'Overlapping subject and execution resources')
  assert(![workspace, scratch, out].some(dir => within(q.runtime.root, dir) || within(dir, q.runtime.root)),
    'Overlapping validator and execution resources')
  return invocation(q, target.path, check, workspace, scratch, target.generatedOutputs)
}

function generatedEvidence(config, target, scratch) {
  const roots = target.generatedOutputs ?? []
  if (roots.length) {
    const subject = owned(config.subjects, target.path)
    assert(samePath(path.dirname(subject), config.subjects), 'Invalid recorded validation subject')
    assert(roots.every(root => generatedSubjectRoots.some(key => samePath(root, path.join(subject, key)))),
      'Invalid recorded subject output root')
  }
  return {
    scratch: digest(ledger(owned(scratch, scratch))),
    subject: Object.fromEntries(roots.map(root => {
      owned(target.path, root)
      return [root, fs.existsSync(root) ? digest(ledger(root)) : null]
    })),
  }
}

export function run(config, options) {
  const out = output(config, options.out)
  assert(config.approved.sha256 !== approved.sha256,
    'Native validator blocked: durable receipt writes require an independently isolated Windows environment')
  const q = authenticateQualification(config, options.qualification, true)
  const check = options.check
  const target = config.target(options.target, options.candidate, q.host)
  const executionBoundary = guardedBoundary
  const { working, workspace, scratch } = executionPaths(config, out)
  const command = subjectInvocation(config, q, target, check, workspace, scratch, out)
  newDirectory(config, out)
  newDirectory(config, working)
  newDirectory(config, scratch)
  newDirectory(config, workspace)
  const before = { target, qualification: q.identity, driver: fileIdentity(script) }
  const dependencies = [...q.resources,
    resource(q.recordPath, fileIdentity(q.recordPath).sha256, 'Path-bound qualification record', 'externalLabReadiness prepare', live),
    resource(target.path, target.immutableSha256 ?? target.sourceSha256, 'Independent validation subject',
      'Git candidate ' + target.candidate, [verifyCapability, replayCapability]),
    resource(workspace, null, 'Lab workspace and native reports/receipts', 'Lab native CLI', live),
    resource(scratch, null, 'Native temporary and cache location', 'externalLabReadiness run', [replayCapability])]
  const platformDependencies = q.host
  if (target.admission) dependencies.push(resource(target.admission.path, target.admission.sha256,
    'Kit validation subject admission', 'Exact candidate preparation', [verifyCapability, replayCapability]))
  const beforeRecord = { before, command, dependencies, platformDependencies, executionBoundary }
  const beforePath = path.join(out, 'before.json')
  write(beforePath, JSON.stringify(beforeRecord, null, 2))
  const beforeIdentity = fileIdentity(beforePath)
  const stdout = path.join(out, 'stdout.txt')
  const stderr = path.join(out, 'stderr.txt')
  let nativeResult
  const stdoutFd = fs.openSync(stdout, 'wx')
  try {
    const stderrFd = fs.openSync(stderr, 'wx')
    try {
      nativeResult = config.native(command.executable, command.args,
        { cwd: command.cwd, env: command.environment, stdio: ['ignore', stdoutFd, stderrFd] })
    } catch (error) {
      nativeResult = { status: null, error }
    } finally { fs.closeSync(stderrFd) }
  } finally { fs.closeSync(stdoutFd) }
  const after = {
    target: attempt(() => config.target(target.path, target.candidate, q.host)),
    qualification: attempt(() => authenticateQualification(config, q.recordPath, true).identity),
    driver: fileIdentity(script),
  }
  const outputs = { stdout: fileIdentity(stdout), stderr: fileIdentity(stderr),
    before: fileIdentity(beforePath),
    workspace: attempt(() => ledger(owned(config.scratch, workspace))),
    generated: attempt(() => generatedEvidence(config, target, scratch)),
    evidenceLayout: attempt(() => {
      const files = fs.readdirSync(owned(config.evidence, out)).sort()
      assert.deepEqual(files, ['before.json', 'stderr.txt', 'stdout.txt'], 'Unexpected run evidence output')
      return files
    }) }
  const immutability = digest(target) === digest(after.target.identity ?? null) &&
    digest(after.driver) === digest(before.driver) && digest(outputs.before) === digest(beforeIdentity) &&
    Boolean(outputs.workspace.identity && outputs.generated.identity && outputs.evidenceLayout.identity)
  const qualification = after.qualification.identity === q.identity
  const controlled = immutability && qualification && Number.isInteger(nativeResult.status) &&
    !nativeResult.error && !nativeResult.signal
  const recordPath = path.join(out, 'run.json')
  return seal(recordPath, 'external-lab-run', { recordPath, qualificationPath: q.recordPath,
    check, command, before, after, nativeExit: nativeResult.status, nativeSignal: nativeResult.signal ?? null,
    launchError: nativeResult.error?.message ?? null, controlled, immutability, qualification,
    executionBoundary, outputs, dependencies, platformDependencies })
}

export function verify(config, options) {
  const out = output(config, options.out)
  const file = recordPath(config, options.run, 'run.json')
  const recorded = unseal(file, 'external-lab-run')
  const { workspace, scratch } = executionPaths(config, path.dirname(file))
  const bytes = attempt(() => {
    for (const [key, leaf] of Object.entries({ stdout: 'stdout.txt', stderr: 'stderr.txt', before: 'before.json' })) {
      assert.deepEqual(fileIdentity(owned(config.evidence, path.join(path.dirname(file), leaf))), recorded.outputs[key])
    }
    assert.deepEqual(ledger(owned(config.scratch, workspace)), recorded.outputs.workspace.identity)
    if (recorded.executionBoundary) {
      assert.deepEqual(recorded.executionBoundary, guardedBoundary, 'Unknown execution boundary')
      assert.deepEqual(generatedEvidence(config, recorded.before.target, scratch), recorded.outputs.generated.identity)
      assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(),
        [...recorded.outputs.evidenceLayout.identity, 'run.json'].sort())
    }
    const q = authenticateRecord(config, recorded.qualificationPath)
    assert.equal(q.identity, recorded.before.qualification)
    assert.deepEqual(admit(fs.readFileSync(owned(config.durable, q.archive)), config.approved), q.distribution)
    return fileIdentity(file)
  })
  const current = attempt(() => {
    const subjectRun = Boolean(recorded.executionBoundary)
    const q = authenticateQualification(config, recorded.qualificationPath, subjectRun)
    assert.equal(q.identity, recorded.before.qualification, 'Original qualification identity required')
    // The one pinned predecessor drove the retained qualification with the
    // guarded profile. Reconstruct that command; never reinterpret its receipt
    // as a native-I/O execution. Other drivers require their original source.
    const historicalGuard = subjectRun && q.identity === config.retainedQualification &&
      digest(recorded.before.driver) === digest(guardedSubjectDriver)
    assert.deepEqual(recorded.before.driver, historicalGuard ? guardedSubjectDriver : fileIdentity(script),
      'Original execution driver required')
    const target = config.target(recorded.before.target.path, recorded.before.target.candidate, q.host)
    const command = subjectRun
      ? subjectInvocation(config, q, target, recorded.check, workspace, scratch, path.dirname(file))
      : invocation(q, target.path, recorded.check, workspace, scratch)
    assert.deepEqual(command, recorded.command)
    if (subjectRun) assert(recorded.controlled && recorded.immutability && recorded.qualification, 'Subject execution invalidated')
    assert.equal(recorded.after.qualification.identity, q.identity, 'Original post-execution qualification unavailable')
    assert.deepEqual(recorded.after.target.identity, recorded.before.target, 'Original target changed during execution')
    assert.deepEqual(recorded.after.driver, recorded.before.driver)
    assert.deepEqual(target, recorded.before.target)
    const before = { before: recorded.before, command: recorded.command, dependencies: recorded.dependencies,
      platformDependencies: q.host }
    if (subjectRun) before.executionBoundary = recorded.executionBoundary
    assert.deepEqual(json(path.join(path.dirname(file), 'before.json')), before)
    assert(bytes.identity, bytes.error)
    assert(Number.isInteger(recorded.nativeExit) && !recorded.launchError && !recorded.nativeSignal, 'Native execution incomplete')
    return q.identity
  })
  newDirectory(config, out)
  const recordPathOut = path.join(out, 'verification.json')
  return seal(recordPathOut, 'external-lab-verification', { recordPath: recordPathOut, run: file,
    runIdentity: recorded.identity, nativeExit: recorded.nativeExit, capabilities: {
      READ_HISTORICAL_RESULT: true,
      AUTHENTICATE_RETAINED_BYTES: Boolean(bytes.identity),
      RUN_CURRENT_INDEPENDENT_VERIFIER: Boolean(current.identity),
      REPLAY_HISTORICAL_RUN: false,
    }, retainedBytes: bytes, independentVerification: current,
    replayDisposition: current.identity ? 'Original local inputs verified; external service state and native result are not replayed'
      : 'Original local execution dependencies unavailable or unauthenticated',
    authorship: 'Unsigned local evidence' })
}

export function argumentsFor(args) {
  const [operation, ...rest] = args
  const shapes = { prepare: ['archive', 'out'], run: ['qualification', 'target', 'candidate', 'check', 'out'],
    verify: ['run', 'out'] }
  assert(Object.hasOwn(shapes, operation) && rest.length === shapes[operation].length * 2, 'Invalid operation or argument count')
  const options = Object.create(null)
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i].slice(2)
    assert(rest[i].startsWith('--') && shapes[operation].includes(key) && !Object.hasOwn(options, key) &&
      rest[i + 1] && !rest[i + 1].startsWith('--'), 'Invalid or repeated argument: ' + rest[i])
    options[key] = rest[i + 1]
  }
  if (operation === 'run') {
    assert(['security', 'code-rot'].includes(options.check) && /^[0-9a-f]{40}$/.test(options.candidate), 'Invalid check or candidate')
  }
  return { operation, options }
}

export function kitConfiguration() {
  const checkout = path.resolve(path.dirname(script), '../..')
  const worktrees = path.dirname(checkout)
  const workspace = path.dirname(worktrees)
  const canonical = path.basename(worktrees) === 'worktrees' && path.basename(workspace) === '.my-dev-kit-workflow'
    ? path.dirname(workspace) : checkout
  return configFor(canonical)
}

// Shared inspection and command primitives for the hosted qualification adapter.
export { archiveFor, attempt, digest, environment, fileIdentity, hash, inspectRuntime,
  ledger, native, registryUrl, requireIntegrity, resolutionProbe, result, runtimePlan }

if (process.argv[1] && samePath(process.argv[1], script)) {
  try {
    const { operation, options } = argumentsFor(process.argv.slice(2))
    const record = await { prepare, run, verify }[operation](kitConfiguration(), options)
    console.log(JSON.stringify({ recordPath: record.recordPath, identity: record.identity,
      nativeExit: record.nativeExit, controlled: record.controlled, capabilities: record.capabilities }))
    if (operation === 'run') process.exitCode = record.controlled ? record.nativeExit : 1
    if (operation === 'verify' && !record.capabilities.RUN_CURRENT_INDEPENDENT_VERIFIER) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
