import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { win32 } from 'node:path'
import {
  AUDIT_CONTENT_MAX_BYTES, POWERSHELL_DESKTOP_ASSEMBLY, POWERSHELL_PARSER_ENGINE,
  TEST_MODIFIER_PROOF_MAX_BYTES, TEST_MODIFIER_PROOF_MAX_OBSERVATIONS, TEST_MODIFIER_PROOF_MAX_PATH_BYTES,
  type ExactAuditSpan, type PowerShellParserIdentity, type PowerShellReferenceOriginProof, type PowerShellReferenceReason,
} from '../../symbol-index/auditEvidenceTypes.js'

// This is the Windows installation qualified by K0-B. No ambient PATH, project
// executable, configurable Windows root, or alternate host is admitted.
const windowsRoot = 'C:\\Windows'
const system = win32.join(windowsRoot, 'System32')
const executable = win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const bootstrap = String.raw`
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
function Base64([string] $value) {
  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))
}
function Emit($fields) {
  [Console]::WriteLine([string]::Join([string][char]9, [string[]]$fields))
}
function Extent($node) {
  if ($null -eq $node) { return '-' }
  $e = $node.Extent
  $witness = Base64 $e.Text
  return "$($e.StartOffset),$($e.EndOffset),$($e.StartLineNumber),$($e.StartColumnNumber),$($e.EndLineNumber),$($e.EndColumnNumber),$witness"
}
function SourceRootSuffix($node) {
  if ($node -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -and
      $node.NestedExpressions.Count -eq 1 -and
      $node.NestedExpressions[0] -is [System.Management.Automation.Language.VariableExpressionAst] -and
      $node.NestedExpressions[0].VariablePath.UserPath -ieq 'PSScriptRoot' -and
      $node.Extent.Text -match '^"\$PSScriptRoot[/\\]([^"\x60$]+)"$') {
    return $Matches[1]
  }
}
function ModeledSuffix($node) {
  $suffix = SourceRootSuffix $node
  if ($null -ne $suffix) { return $suffix }
  if ($node -isnot [System.Management.Automation.Language.ParenExpressionAst]) { return }
  $pipe = $node.Pipeline
  if ($pipe -isnot [System.Management.Automation.Language.PipelineAst] -or $pipe.PipelineElements.Count -ne 1) { return }
  $join = $pipe.PipelineElements[0]
  if ($join -isnot [System.Management.Automation.Language.CommandAst] -or
      $join.InvocationOperator -ne 'Unknown' -or $join.Redirections.Count -ne 0 -or
      $join.CommandElements.Count -ne 3 -or $join.GetCommandName() -ine 'Microsoft.PowerShell.Management\Join-Path') { return }
  $base = $join.CommandElements[1]
  $child = $join.CommandElements[2]
  if ($base -is [System.Management.Automation.Language.VariableExpressionAst] -and
      $base.VariablePath.UserPath -ieq 'PSScriptRoot' -and
      $child -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
    return $child.Value
  }
}
function ConstantBinding($command) {
  $parts = $command.CommandElements
  if ($command -isnot [System.Management.Automation.Language.CommandAst] -or
      $command.InvocationOperator -ne 'Unknown' -or $command.Redirections.Count -ne 0 -or
      $parts.Count -ne 9 -or $command.GetCommandName() -ine 'Microsoft.PowerShell.Utility\Set-Variable') { return }
  $names = @('Name', 'Option', 'Scope', 'Value')
  for ($i = 0; $i -lt 4; $i++) {
    $parameter = $parts[1 + 2 * $i]
    if ($parameter -isnot [System.Management.Automation.Language.CommandParameterAst] -or
        $parameter.ParameterName -ine $names[$i] -or $null -ne $parameter.Argument) { return }
  }
  foreach ($i in @(2, 4, 6)) {
    if ($parts[$i] -isnot [System.Management.Automation.Language.StringConstantExpressionAst]) { return }
  }
  $name = $parts[2].Value
  if ($name -notmatch '^[A-Za-z][A-Za-z0-9_]{0,63}$' -or
      $parts[4].Value -ine 'Constant' -or $parts[6].Value -ine 'Local') { return }
  $suffix = ModeledSuffix $parts[8]
  if ($null -ne $suffix) { return @{ name = $name; suffix = $suffix } }
}
function SingleCommand($statement) {
  if ($statement -is [System.Management.Automation.Language.PipelineAst] -and $statement.PipelineElements.Count -eq 1) {
    return $statement.PipelineElements[0]
  }
}
try {
  $encoded = [Console]::ReadLine()
  $bytes = [Convert]::FromBase64String($encoded)
  if ($bytes.Length -gt INPUT_LIMIT) { exit 2 }
  $source = [Text.UTF8Encoding]::new($false, $true).GetString($bytes)
  if ($source.Length -gt 0 -and $source[0] -eq [char]0xfeff) { $source = $source.Substring(1) }
  $tokens = $null
  $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
  $commands = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true)
  $overBudget = $commands.Count -gt OBSERVATION_LIMIT -or $errors.Count -gt OBSERVATION_LIMIT
  $closed = $errors.Count -eq 0 -and $commands.Count -eq 0
  if ($closed) {
    foreach ($token in $tokens) {
      if ($token.Kind -notin @('Comment', 'NewLine', 'EndOfInput')) { $closed = $false; break }
    }
  }
  $identity = [System.Management.Automation.Language.Parser].Assembly.FullName
  $image = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
  Emit @('P', (Base64 $PSVersionTable.PSVersion.ToString()), (Base64 $PSVersionTable.PSEdition),
    (Base64 $identity), (Base64 $image), [int]$closed, [int]$overBudget)
  if ($overBudget) { exit 0 }
  foreach ($err in $errors) { Emit @('E', (Base64 $err.ErrorId)) }
  $head = $null
  $boundUse = $null
  $binding = $null
  if ($errors.Count -eq 0 -and $null -eq $ast.ParamBlock -and $null -eq $ast.DynamicParamBlock -and
      $null -eq $ast.BeginBlock -and $null -eq $ast.ProcessBlock -and
      $null -ne $ast.EndBlock -and $ast.EndBlock.Unnamed -and $ast.EndBlock.Traps.Count -eq 0 -and
      $ast.EndBlock.Statements.Count -ge 1) {
    $head = SingleCommand $ast.EndBlock.Statements[0]
    if ($head -is [System.Management.Automation.Language.CommandAst] -and $ast.EndBlock.Statements.Count -ge 2) {
      $binding = ConstantBinding $head
      if ($null -ne $binding) { $boundUse = SingleCommand $ast.EndBlock.Statements[1] }
    }
  }
  foreach ($command in $commands) {
    $operand = $command.CommandElements[0]
    $literal = '-'
    $model = '-'
    if ($operand -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
      $literal = Base64 $operand.Value
    } elseif ($command.InvocationOperator -in @('Ampersand', 'Dot') -and $command.Redirections.Count -eq 0) {
      $suffix = $null
      if ($command -eq $head) { $suffix = ModeledSuffix $operand }
      if ($command -eq $boundUse -and $operand -is [System.Management.Automation.Language.VariableExpressionAst] -and
          $operand.VariablePath.UserPath -ieq ('local:' + $binding.name)) { $suffix = $binding.suffix }
      if ($null -ne $suffix) { $model = Base64 $suffix }
    }
    Emit @('C', $command.InvocationOperator.ToString(), (Extent $command), (Extent $operand), $literal, $model)
  }
} catch { exit 2 }
`.replaceAll('INPUT_LIMIT', String(AUDIT_CONTENT_MAX_BYTES))
  .replaceAll('OBSERVATION_LIMIT', String(TEST_MODIFIER_PROOF_MAX_OBSERVATIONS))

const encodedBootstrap = Buffer.from(bootstrap, 'utf16le').toString('base64')
const fatalUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export interface PowerShellCommandObservation {
  operator: 'Unknown' | 'Ampersand' | 'Dot'
  commandSpan: ExactAuditSpan
  operandSpan: ExactAuditSpan | null
  literal: string | null
  modeledSuffix: string | null
}

interface ParserResult {
  identity: PowerShellParserIdentity | null
  encoding: PowerShellReferenceOriginProof['encoding']
  coverage: PowerShellReferenceOriginProof['observationCoverage']
  commands: PowerShellCommandObservation[]
  closed: boolean
  reason: PowerShellReferenceReason | null
}

function decodeField(field: string): string {
  const bytes = Buffer.from(field, 'base64')
  if (bytes.toString('base64') !== field) throw new Error('Invalid parser field')
  return fatalUtf8.decode(bytes)
}

function extentReader(source: string, origin: string) {
  const starts = [0]
  const ends: number[] = []
  for (const lineBreak of source.matchAll(/\r\n|\r|\n/g)) {
    ends.push(lineBreak.index)
    starts.push(lineBreak.index + lineBreak[0].length)
  }
  ends.push(source.length)
  return (encoded: string) => {
    const parts = encoded.split(',')
    if (parts.length !== 7 || parts.slice(0, 6).some(part => !/^\d{1,7}$/.test(part))) throw new Error('Invalid parser extent')
    const [start, end, startLine, nativeStartColumn, endLine, nativeEndColumn] = parts.slice(0, 6).map(Number)
    const startColumn = nativeStartColumn - 1
    const endColumn = nativeEndColumn - 1
    if (start >= end || startColumn < 0 || endColumn < 0 ||
        starts[startLine - 1] + startColumn !== start || starts[endLine - 1] + endColumn !== end ||
        start > ends[startLine - 1] || end > ends[endLine - 1] ||
        source.slice(start, end) !== decodeField(parts[6])) throw new Error('Unverified parser extent')
    return { start, end, span: { path: origin, startLine, startColumn, endLine, endColumn } }
  }
}

export function parsePowerShellReferenceOrigin(bytes: Buffer, origin: string): ParserResult {
  let encoding: ParserResult['encoding'] = 'unknown'
  const unsupported = (reason: PowerShellReferenceReason, identity: PowerShellParserIdentity | null = null): ParserResult =>
    ({ identity, encoding, coverage: 'unsupported', commands: [], closed: false, reason })
  if (bytes.length > AUDIT_CONTENT_MAX_BYTES || Buffer.byteLength(origin) > TEST_MODIFIER_PROOF_MAX_PATH_BYTES) {
    return unsupported('PROOF_BUDGET_EXCEEDED')
  }
  let source: string
  try {
    source = fatalUtf8.decode(bytes)
    encoding = source.startsWith('\uFEFF') ? 'utf8-bom' : 'utf8'
    if (encoding === 'utf8-bom') source = source.slice(1)
  } catch {
    encoding = 'unsupported'
    return unsupported('UNSUPPORTED_ENCODING')
  }
  // Directives and DSC can cause external processing. Native post-parse
  // semantic checks can also resolve types, so brackets are outside this
  // input profile. Intentionally overmatch inside comments and strings.
  const preflight = source.normalize('NFKC').replace(/[\s\x60]/gu, '')
  if (/[\u0000\uFEFF]/u.test(source) ||
      /\[|using|requires|configuration|import-dscresource|workflow|inlinescript|class|enum/iu.test(preflight)) {
    return unsupported('UNSUPPORTED_PARSE_PROFILE')
  }
  if (process.platform !== 'win32') return unsupported('PARSER_UNAVAILABLE')

  const imageDigest = () => {
    const stat = lstatSync(executable)
    if (!stat.isFile() || stat.size > TEST_MODIFIER_PROOF_MAX_BYTES ||
        realpathSync.native(executable).toLowerCase() !== executable.toLowerCase()) throw new Error('Unqualified parser image')
    return createHash('sha256').update(readFileSync(executable)).digest('hex')
  }
  let digest: string
  try {
    digest = imageDigest()
  } catch (error) {
    return unsupported((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'PARSER_UNAVAILABLE' : 'PARSER_UNQUALIFIED')
  }
  const launch = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedBootstrap], {
    cwd: system, shell: false, windowsHide: true, timeout: 10_000, maxBuffer: TEST_MODIFIER_PROOF_MAX_BYTES,
    input: bytes.toString('base64') + '\n', encoding: 'utf8',
    env: { SystemRoot: windowsRoot, windir: windowsRoot, PATH: system, PSModulePath: win32.join(win32.dirname(executable), 'Modules') },
  })
  const launchError = launch.error as NodeJS.ErrnoException | undefined
  if (launchError?.code === 'ENOBUFS') return unsupported('PROOF_BUDGET_EXCEEDED')
  if (launchError?.code === 'ENOENT') return unsupported('PARSER_UNAVAILABLE')
  if (launch.error || launch.status !== 0 || launch.stderr) return unsupported('PARSE_UNCERTAINTY')
  let verifiedIdentity: PowerShellParserIdentity | null = null
  try {
    const [header, ...records] = launch.stdout.replace(/\r?\n$/, '').split(/\r?\n/)
    const [tag, versionField, editionField, assemblyField, imageField, closed, overBudget, ...extra] = header.split('\t')
    if (tag !== 'P' || extra.length || !/^[01]$/.test(closed) || !/^[01]$/.test(overBudget)) throw new Error('Invalid parser header')
    const version = decodeField(versionField)
    const edition = decodeField(editionField)
    const assemblyIdentity = decodeField(assemblyField)
    if (!/^5\.1\.\d{1,8}\.\d{1,8}$/.test(version) || edition !== 'Desktop' || assemblyIdentity !== POWERSHELL_DESKTOP_ASSEMBLY ||
        decodeField(imageField).toLowerCase() !== executable.toLowerCase() || imageDigest() !== digest) {
      return unsupported('PARSER_UNQUALIFIED')
    }
    const identity = { engine: POWERSHELL_PARSER_ENGINE, version, edition, assemblyIdentity, executableSha256: digest } as const
    verifiedIdentity = identity
    if (overBudget === '1' || records.length > 2 * TEST_MODIFIER_PROOF_MAX_OBSERVATIONS) {
      return unsupported('PROOF_BUDGET_EXCEEDED', identity)
    }
    const commands: Array<PowerShellCommandObservation & { start: number; end: number }> = []
    const readExtent = extentReader(source, origin)
    let hasErrors = false
    for (const record of records) {
      const fields = record.split('\t')
      if (fields[0] === 'E' && fields.length === 2 && /^[a-z][a-z0-9_]{0,127}$/i.test(decodeField(fields[1]))) {
        hasErrors = true
        continue
      }
      const [kind, operator, command, operand, literal, model] = fields
      if (kind !== 'C' || fields.length !== 6 || (operator !== 'Unknown' && operator !== 'Ampersand' && operator !== 'Dot')) {
        throw new Error('Invalid command record')
      }
      const outer = readExtent(command)
      const inner = operand === '-' ? null : readExtent(operand)
      if (inner && (inner.start < outer.start || inner.end > outer.end) || (literal !== '-' || model !== '-') && !inner ||
          literal !== '-' && model !== '-') throw new Error('Invalid operand extent')
      commands.push({
        operator, commandSpan: outer.span, operandSpan: inner?.span ?? null,
        literal: literal === '-' ? null : decodeField(literal), modeledSuffix: model === '-' ? null : decodeField(model),
        start: outer.start, end: outer.end,
      })
    }
    if (commands.length > TEST_MODIFIER_PROOF_MAX_OBSERVATIONS) return unsupported('PROOF_BUDGET_EXCEEDED', identity)
    commands.sort((a, b) => a.start - b.start || a.end - b.end)
    if (commands.some((command, i) => i > 0 && command.start === commands[i - 1].start && command.end === commands[i - 1].end) ||
        closed === '1' && (commands.length > 0 || hasErrors)) throw new Error('Inconsistent parser output')
    return {
      identity, encoding, coverage: hasErrors ? 'partial' : 'complete', closed: closed === '1',
      commands: commands.map(({ start: _start, end: _end, ...command }) => command),
      reason: hasErrors ? 'PARSE_UNCERTAINTY' : null,
    }
  } catch {
    return unsupported('PARSE_UNCERTAINTY', verifiedIdentity)
  }
}
