import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { parsePowerShellReferenceOrigin } from '../../src/languages/powershell/referenceOriginParser.js'
import { readFreshSourceAuditFilePage, readSourceAuditEvidence } from '../../src/lookup/readSourceAuditEvidence.js'
import { ReferencePremises, resolveAuditImportTargetFromArtifact } from '../../src/lookup/resolveAuditImportTarget.js'
import { TEST_MODIFIER_PROOF_MAX_OBSERVATIONS } from '../../src/symbol-index/auditEvidenceTypes.js'
import { validateSourceAuditFilePage } from '../../src/symbol-index/validateAuditEvidence.js'

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) }
})

const roots: string[] = []
const called = vi.mocked(spawnSync)
const windows = process.platform === 'win32'
const originPath = 'src/origin.ps1'
const selectedText = '# selected: café 😀\r\n'
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"

afterEach(() => {
  called.mockClear()
  vi.restoreAllMocks()
})
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
})

function literalFixtureParent() {
  const gitDirectory = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    encoding: 'utf8', windowsHide: true,
  }).trim()
  let parent = dirname(fs.realpathSync.native(gitDirectory))
  for (const segment of ['.my-dev-kit-context', 'k164', 'b10-r1', 'test-output']) {
    parent = join(parent, segment)
    if (!fs.existsSync(parent)) fs.mkdirSync(parent)
    const entry = fs.lstatSync(parent)
    expect(entry.isDirectory() && !entry.isSymbolicLink(), parent).toBe(true)
  }
  return parent
}

async function fixture(
  files: (project: string, scratch: string) => Record<string, string | Buffer>,
  { literalPaths = false } = {},
) {
  const parent = literalPaths ? literalFixtureParent() : process.env.MY_DEV_KIT_TEST_OUTPUT_ROOT ?? tmpdir()
  const scratch = fs.realpathSync.native(fs.mkdtempSync(join(parent, 'kit-powershell-')))
  roots.push(scratch)
  const project = join(scratch, 'p')
  const inputs = files(project, scratch)
  if (literalPaths) {
    // Mirror the parser's lexical gate so a fixture path cannot silently turn a positive into a negative.
    const source = inputs[originPath].toString().replace(/^\uFEFF/u, '')
    const preflight = source.normalize('NFKC').replace(/[\s\x60]/gu, '')
    expect(source, scratch).not.toMatch(/[\u0000\uFEFF]/u)
    expect(preflight, scratch).not.toMatch(/\[|using|requires|configuration|import-dscresource|workflow|inlinescript|class|enum/iu)
  }
  for (const [relative, text] of Object.entries({ 'src/selected.ps1': selectedText, ...inputs })) {
    const absolute = join(project, relative)
    fs.mkdirSync(dirname(absolute), { recursive: true })
    fs.writeFileSync(absolute, text)
  }
  const index = join(scratch, 'index')
  await runIndexCommand({ root: project, src: ['src'], out: index, sourceAuditSchema: '1.2.0' })
  const artifact = readSourceAuditEvidence(index)
  const page = (name = originPath, negotiated = true) => readFreshSourceAuditFilePage(artifact, name, 0,
    resolveAuditImportTargetFromArtifact, undefined, undefined, undefined, negotiated ? true : undefined)
  return { project, scratch, artifact, page, proof: (name = originPath) => page(name).powerShellReferenceOriginProof! }
}

const installError = (code: string) => Object.assign(new Error(code), { code })
function parserDiagnostics(reasonCodes: readonly string[]) {
  const launches = called.mock.results.map(result => {
    if (result.type !== 'return') return { result: result.type }
    const { error, status, signal, stdout, stderr } = result.value
    const output = typeof stdout === 'string' ? stdout : ''
    return {
      errorCode: error && 'code' in error ? error.code : undefined,
      status, signal,
      stdoutBytes: Buffer.byteLength(output),
      stderrBytes: typeof stderr === 'string' || Buffer.isBuffer(stderr) ? Buffer.byteLength(stderr) : 0,
      parserHeaderPresent: output.startsWith('P\t'),
    }
  })
  return JSON.stringify({ reasonCodes, launches })
}

const childResult = (stdout: string, status = 0, error?: NodeJS.ErrnoException) => ({
  pid: 42, status, signal: null, output: [null, stdout, ''], stdout, stderr: '', error,
})

it('withholds parser-time directives and unsupported encodings before any native launch', () => {
  for (const source of [
    "using module './marker.psm1'", "USING ASSEMBLY './marker.dll'", '#Requires -Modules ./marker.psm1',
    'using \r\n namespace Test', 'Configuration Example { Import-DscResource -ModuleName Test }',
    "& 'D:/a/my-dev-kit/my-dev-kit/.my-dev-kit-workflow/tmp/kit-powershell/p/src/selected.ps1'",
    'workflow Work { InlineScript {} }', "us`\r\ning module './marker.psm1'",
    'param([Synthetic.Type, Synthetic.Assembly]$value)', '[scriptblock]::Create("synthetic").Invoke()',
  ]) {
    expect(parsePowerShellReferenceOrigin(Buffer.from(source), originPath)).toMatchObject({
      coverage: 'unsupported', reason: 'UNSUPPORTED_PARSE_PROFILE', identity: null, commands: [],
    })
  }
  for (const bytes of [Buffer.from([0xff, 0xfe, 0x61, 0]), Buffer.from([0xf0, 0x80]), Buffer.from('a'.repeat(200001))]) {
    expect(parsePowerShellReferenceOrigin(bytes, originPath).coverage).toBe('unsupported')
  }
  expect(called).not.toHaveBeenCalled()
})

it('keeps parser failure explicit and preserves the ordinary page', async () => {
  const f = await fixture(() => ({ [originPath]: './selected.ps1\n' }))
  const ordinary = f.page(originPath, false)
  called.mockReturnValueOnce(childResult('', 0, installError('ENOENT')))
  const { powerShellReferenceOriginProof: unavailable, ...legacy } = f.page()
  expect(legacy).toEqual(ordinary)
  expect(unavailable).toMatchObject({
    parser: null, observationCoverage: 'unsupported', observations: [], selectedTargetUpperBound: null,
    reasonCodes: ['INCOMPLETE_REFERENCE_DOMAIN', 'PARSER_UNAVAILABLE'],
  })
  if (!windows) return
  for (const [output, reason] of [
    [childResult('unexpected protocol'), 'PARSE_UNCERTAINTY'],
    [childResult('', 42), 'PARSE_UNCERTAINTY'],
    [childResult('', 0, installError('ETIMEDOUT')), 'PARSE_UNCERTAINTY'],
    [childResult('', 0, installError('ENOBUFS')), 'PROOF_BUDGET_EXCEEDED'],
  ] as const) {
    called.mockReturnValueOnce(output)
    expect(f.proof()).toMatchObject({
      parser: null, observationCoverage: 'unsupported', selectedTargetUpperBound: null,
      reasonCodes: ['INCOMPLETE_REFERENCE_DOMAIN', reason],
    })
  }
})

it.skipIf(!windows)('rejects parser spans that conflict with authenticated bytes', () => {
  const input = Buffer.from('& "./selected.ps1"\n')
  expect(parsePowerShellReferenceOrigin(input, originPath).coverage).toBe('complete')
  const response = called.mock.results[0].value!
  const rows = response.stdout.toString().trimEnd().split(/\r?\n/)
  const fields = rows[1].split('\t')
  fields[2] = fields[2].replace(/^0,/, '1,')
  called.mockReturnValueOnce(childResult(rows[0] + '\n' + fields.join('\t') + '\n'))
  expect(parsePowerShellReferenceOrigin(input, originPath)).toMatchObject({
    identity: { edition: 'Desktop' }, coverage: 'unsupported', commands: [], reason: 'PARSE_UNCERTAINTY',
  })
})

it.skipIf(!windows)('parses authentic UTF-8 BOM, CRLF and Unicode once without executing commands', async () => {
  const f = await fixture((project, scratch) => {
    const marker = quote(join(scratch, 'executed'))
    return {
      [originPath]: '\uFEFF' + [
        "'😀'; ./selected.ps1", '& ' + quote(join(project, 'src', 'selected.ps1')), '. "./selected.ps1"',
        'Write-Host café', '& $command', '. $PROFILE', 'Invoke-Expression ' + quote('Write-Output synthetic'),
        "Import-Module './module.psm1'", "Add-Type -Path './assembly.dll'",
        'Set-Content -LiteralPath ' + marker + ' -Value synthetic',
      ].join('\r\n') + '\r\n',
    }
  }, { literalPaths: true })
  const page = f.page()
  const proof = page.powerShellReferenceOriginProof!
  expect(proof, parserDiagnostics(proof.reasonCodes)).toMatchObject({
    parser: { engine: 'System.Management.Automation.Language.Parser', edition: 'Desktop' },
    resolutionPlatform: 'win32', encoding: 'utf8-bom', observationCoverage: 'complete', selectedTargetUpperBound: null,
  })
  expect(proof.observations.map(row => row.mechanism)).toEqual([
    'direct-script', 'call-operator', 'dot-source', 'static-command', 'call-operator',
    'dot-source', 'static-command', 'static-command', 'static-command', 'static-command',
  ])
  expect(proof.observations[0]).toMatchObject({
    operand: './selected.ps1', reasonCodes: ['UNQUALIFIED_PATH_BASE'],
    commandSpan: { path: originPath, startLine: 1, startColumn: 6, endLine: 1, endColumn: 20 },
  })
  expect(proof.observations[1]).toMatchObject({
    qualification: 'complete', physicalState: 'present', selectedTargetUpperBound: ['src/selected.ps1'],
    target: { path: 'src/selected.ps1', contentSha256: sha(selectedText), sizeBytes: Buffer.byteLength(selectedText),
      selectedInventoryRelation: 'selected' },
  })
  expect(proof.observations[2].operandSpan).toEqual({ path: originPath, startLine: 3, startColumn: 2, endLine: 3, endColumn: 18 })
  expect(proof.observations[3].reasonCodes).toEqual(['UNQUALIFIED_COMMAND_BINDING'])
  expect(proof.observations[4].operand).toBeNull()
  expect(fs.existsSync(join(f.scratch, 'executed'))).toBe(false)
  expect(called).toHaveBeenCalledTimes(1)
  const [exe, args, launch] = called.mock.calls[0]
  expect(exe).toMatch(/^C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell.exe$/i)
  expect(args).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand', expect.any(String)])
  expect(launch).toMatchObject({ shell: false, windowsHide: true })
  expect(Buffer.from(String(launch?.input).trim(), 'base64')).toEqual(fs.readFileSync(join(f.project, originPath)))
  expect(() => validateSourceAuditFilePage(page, f.artifact)).not.toThrow()
})

it.skipIf(!windows)('models bounded source-relative, qualified Join-Path and constant-binding destinations', async () => {
  const joinPath = 'Microsoft.PowerShell.Management\\Join-Path'
  const f = await fixture(() => ({
    'src/root.ps1': '& "$pSsCrIpTrOoT/selected.ps1"\n',
    'src/join.ps1': '. (' + joinPath + ' $PSScriptRoot "selected.ps1")\n',
    'src/constant.ps1': 'Microsoft.PowerShell.Utility\\Set-Variable -Name Dest -Option Constant -Scope Local -Value "$PSScriptRoot/selected.ps1"\n& $LOCAL:dest\n',
    'src/shadowed.ps1': 'function Join-Path { "./selected.ps1" }\n& (Join-Path $PSScriptRoot "selected.ps1")\n',
    'src/mutated.ps1': '$PSScriptRoot = "C:/different"\n& "$PSScriptRoot/selected.ps1"\n',
    'src/mutable.ps1': '$dest = "$PSScriptRoot/selected.ps1"\n& $dest\n',
    'src/unqualified.ps1': '& (Join-Path $PSScriptRoot "selected.ps1")\n',
    'src/escaped.ps1': '& "$PSScriptRoot/../outside.ps1"\n',
  }))
  for (const [file, observationIndex] of [['root', 0], ['join', 0], ['constant', 1]] as const) {
    const proof = f.proof('src/' + file + '.ps1')
    expect(proof.selectedTargetUpperBound).toBeNull()
    expect(proof.observations[observationIndex]).toMatchObject({
      operand: join(f.project, 'src', 'selected.ps1'), evaluationProfile: 'modeled-static-path', physicalState: 'present',
      target: { path: 'src/selected.ps1', selectedInventoryRelation: 'selected' }, selectedTargetUpperBound: null,
      reasonCodes: ['UNQUALIFIED_PATH_BINDING'],
    })
  }
  for (const file of ['shadowed', 'mutated', 'mutable', 'unqualified', 'escaped']) {
    const proof = f.proof('src/' + file + '.ps1')
    expect(proof.observations.length).toBeGreaterThan(0)
    expect(proof.observations.every(row => row.physicalState === 'indeterminate')).toBe(true)
    expect(proof.selectedTargetUpperBound).toBeNull()
  }
}, 35_000)

it.skipIf(!windows)('qualifies exact physical entries independently and withdraws changed premises', async () => {
  const f = await fixture((project, scratch) => ({
    [originPath]: [
      ...['src/selected.ps1', 'outside.ps1', 'src/absent.ps1', 'src/junction/peer.ps1', 'src/dangling/peer.ps1',
        'src/dir.ps1', 'src/*.ps1', 'src/junction/../outside.ps1', 'src/second.ps1', 'src/second.ps1'].map(name =>
        '& ' + quote(project + '/' + name)),
      '& ' + quote(join(scratch, 'escaping.ps1')), "& 'Registry::HKLM/foo.ps1'",
    ].join('\n'),
    'outside.ps1': '# outside selection\n',
    'src/second.ps1': '# second\n',
  }), { literalPaths: true })
  fs.writeFileSync(join(f.scratch, 'escaping.ps1'), '# escaping\n')
  fs.mkdirSync(join(f.project, 'src', 'dir.ps1'))
  fs.mkdirSync(join(f.scratch, 'junctionTarget'))
  fs.writeFileSync(join(f.scratch, 'junctionTarget', 'peer.ps1'), '# outside through junction\n')
  fs.symlinkSync(join(f.scratch, 'junctionTarget'), join(f.project, 'src', 'junction'), 'junction')
  fs.symlinkSync(join(f.scratch, 'missing'), join(f.project, 'src', 'dangling'), 'junction')
  const capture = vi.spyOn(ReferencePremises.prototype, 'capture')
  const first = f.proof()
  expect(first.observations.map(row => row.physicalState), parserDiagnostics(first.reasonCodes)).toEqual([
    'present', 'present', 'absent', 'indeterminate', 'indeterminate', 'indeterminate', 'indeterminate', 'indeterminate',
    'present', 'present', 'indeterminate', 'indeterminate',
  ])
  expect(first.observations[1]).toMatchObject({
    target: { path: 'outside.ps1', selectedInventoryRelation: 'outside-selection', contentSha256: sha('# outside selection\n') },
    selectedTargetUpperBound: [],
  })
  expect(first.observations[2]).toMatchObject({ target: null, selectedTargetUpperBound: [], reasonCodes: [] })
  expect(capture.mock.calls.filter(call => call[1] === 'src/second.ps1')).toHaveLength(1)

  const nativeRecheck = ReferencePremises.prototype.recheck
  vi.spyOn(ReferencePremises.prototype, 'recheck').mockImplementationOnce(function (this: ReferencePremises) {
    fs.writeFileSync(join(f.project, 'src', 'selected.ps1'), '# changed mid-request\n')
    return nativeRecheck.call(this)
  })
  const changed = f.proof()
  expect(changed.observations[0]).toMatchObject({
    target: null, physicalState: 'indeterminate', selectedTargetUpperBound: null, reasonCodes: ['REFERENCE_PREMISE_CHANGED'],
  })
  expect(changed.observations[1]).toEqual(first.observations[1])
  expect(changed.premiseRefs.some(premise => premise.path === 'src/selected.ps1')).toBe(false)
  expect(f.proof().observations[0]).toEqual(changed.observations[0])
}, 25_000)

it.skipIf(!windows)('distinguishes closed input, incomplete inventory, syntax errors and bounded output', async () => {
  const f = await fixture(() => ({
    [originPath]: '# comment LF\n<# block comment CRLF\r\n#>\r\n',
    'src/error.ps1': '& "./selected.ps1"\nif (\n',
    'src/expression.ps1': '$action.Invoke()\n',
    'src/budget.ps1': 'Write-Host x\n'.repeat(TEST_MODIFIER_PROOF_MAX_OBSERVATIONS + 1),
    'src/invalid.ps1': Buffer.from([0xff, 0xfe, 0x61, 0]),
  }))
  expect(f.proof()).toMatchObject({
    observationCoverage: 'complete', observations: [], selectedTargetUpperBound: [], reasonCodes: [], encoding: 'utf8',
  })
  f.artifact.coverage.inventoryComplete = false
  expect(f.proof()).toMatchObject({ selectedTargetUpperBound: null, reasonCodes: ['INCOMPLETE_REFERENCE_DOMAIN', 'INCOMPLETE_SELECTION'] })
  f.artifact.coverage.inventoryComplete = true
  expect(f.proof('src/error.ps1')).toMatchObject({
    observationCoverage: 'partial', selectedTargetUpperBound: null, reasonCodes: ['INCOMPLETE_REFERENCE_DOMAIN', 'PARSE_UNCERTAINTY'],
  })
  expect(f.proof('src/expression.ps1')).toMatchObject({ observationCoverage: 'complete', observations: [], selectedTargetUpperBound: null })
  expect(f.proof('src/budget.ps1')).toMatchObject({
    observationCoverage: 'unsupported', observations: [], selectedTargetUpperBound: null,
    reasonCodes: ['INCOMPLETE_REFERENCE_DOMAIN', 'PROOF_BUDGET_EXCEEDED'],
  })
  expect(f.proof('src/invalid.ps1')).toMatchObject({ encoding: 'unsupported', parser: null, selectedTargetUpperBound: null })
}, 25_000)

it('preserves ordinary behavior for unauthenticated origins and rejects changed bytes', async () => {
  const f = await fixture(() => ({ [originPath]: '# original\n' }))
  const file = f.artifact.files.find(entry => entry.path === originPath)!
  const digest = file.contentSha256
  file.contentSha256 = null
  expect(f.page()).toEqual(f.page(originPath, false))
  file.contentSha256 = digest
  fs.appendFileSync(join(f.project, originPath), '# changed\n')
  expect(() => f.page()).toThrow(/STALE_SOURCE_EVIDENCE/)
  expect(called).not.toHaveBeenCalled()
})
