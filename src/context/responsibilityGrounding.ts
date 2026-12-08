import { createHash } from 'node:crypto'
import * as path from 'node:path'
import ts from 'typescript'
import type { CodeGraph, CodeGraphNode } from '../graph/codeGraphTypes.js'
import { readSourceBytes } from '../lookup/getSourceSlice.js'
import { readSourceAuditEvidence, readSourceAuditFileBytes } from '../lookup/readSourceAuditEvidence.js'
import { CompiledSourceResolver, compiledWitnessMetadata, type CompiledSourceWitness } from '../languages/typescript/compiledSourceMap.js'
import { extractFromSource } from '../symbol-index/symbolExtractor.js'
import { deriveGroundedTestCommand } from './testInfrastructureDiscovery.js'
import type { EvidenceItemRef, ResponsibilityGrounding, TestCommandEvidenceEntry } from './types.js'
import { canonicalizeEvidenceIdentityPath } from './rawEvidenceIdentity.js'

const maxSourceBytes = 256 * 1024
const maxBatchBytes = 16 * 1024 * 1024
const testPath = /(?:^|\/)[^/]+\.(?:spec|test)\.[cm]?[jt]sx?$/
const tsPath = /\.[cm]?[jt]sx?$/
const workflowPath = /^\.github\/workflows\/[^/]+\.ya?ml$/
const configPath = /(?:^|\/)[\w.-]+\.config\.[cm]?[jt]s$/
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export interface GroundedResponsibilityEvidence {
  productionSymbols: EvidenceItemRef[]
  contracts: EvidenceItemRef[]
  tests: EvidenceItemRef[]
  oracles: EvidenceItemRef[]
  commands: TestCommandEvidenceEntry[]
  unresolved: string[]
}

interface ObservedSource {
  file: string
  sha256: string
  bytes: Buffer
  text: string
  syntax?: ts.SourceFile
}

function reference(
  source: ObservedSource, itemKind: EvidenceItemRef['itemKind'], id: string, relationship: string,
  basis: string, line?: number
): EvidenceItemRef {
  return {
    id, itemKind, path: source.file, relationship, basis,
    sourceLocation: { filePath: source.file, ...(line !== undefined ? { line } : {}) },
    provenance: 'responsibility-grounding:verified-source',
    metadata: { sha256: source.sha256 },
  }
}

function anyNode(node: ts.Node, predicate: (candidate: ts.Node) => boolean): boolean {
  return predicate(node) || Boolean(node.forEachChild(child => anyNode(child, predicate) || undefined))
}

function identifier(node: ts.Node): string | undefined {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined
}

function lineAt(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

function contractDeclaration(node: ts.Node): boolean {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) return true
  if (ts.isFunctionDeclaration(node) && node.type && node.parameters.every(parameter => parameter.type)) return true
  if (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0 && node.initializer) {
    const expression = node.initializer
    return !!node.type || ts.isLiteralExpression(expression) || ts.isArrayLiteralExpression(expression) ||
      ts.isObjectLiteralExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)
  }
  return false
}

function symbolContract(source: ObservedSource, symbol: CodeGraphNode): boolean {
  const syntax = source.syntax
  if (!syntax || !symbol.line || !symbol.symbolName) return false
  return anyNode(syntax, node =>
    contractDeclaration(node) && 'name' in node && !!node.name && identifier(node.name as ts.Node) === symbol.symbolName &&
    lineAt(syntax, node) === symbol.line
  )
}

// YAML support is a deliberately narrow witness for one plain key/value line in a workflow.
function matchesConfigurationRule(source: ObservedSource, line: number, key: string): boolean {
  if (workflowPath.test(source.file)) {
    const lines = source.text.split(/\r?\n/)
    const statement = lines[line - 1] ?? ''
    const match = /^( *)([\w-]+): +([\w./@:-]+) *(?:#.*)?$/.exec(statement)
    if (!match || match[2] !== key) return false
    // A plain-looking line in an indented block scalar is content, not a rule.
    let indentation = match[1].length
    for (let i = line - 2; i >= 0 && indentation > 0; i--) {
      const previous = /^( *)(\S.*)$/.exec(lines[i])
      if (!previous || previous[1].length >= indentation || previous[2].startsWith('#')) continue
      if (/[: -]\s*[|>][+\d-]*\s*(?:#.*)?$/.test(previous[2])) return false
      indentation = previous[1].length
    }
    return true
  }
  const syntax = source.syntax
  return !!syntax && configPath.test(source.file) && anyNode(syntax, node =>
    ts.isPropertyAssignment(node) && identifier(node.name) === key && lineAt(syntax, node) === line &&
    (ts.isLiteralExpression(node.initializer) || ts.isArrayLiteralExpression(node.initializer) ||
      ts.isObjectLiteralExpression(node.initializer) || node.initializer.kind === ts.SyntaxKind.TrueKeyword ||
      node.initializer.kind === ts.SyntaxKind.FalseKeyword)
  )
}

function testAssertion(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false
  if (ts.isIdentifier(node.expression) && node.expression.text === 'assert') return true
  if (!ts.isPropertyAccessExpression(node.expression)) return false
  const { expression, name } = node.expression
  if (ts.isIdentifier(expression) && expression.text === 'assert' &&
      /^(?:ok|equal|strictEqual|deepEqual|deepStrictEqual|throws|rejects|match|doesNotThrow|notEqual)$/.test(name.text)) return true
  if (!/^(?:to[A-Z]|rejects|resolves)/.test(name.text)) return false
  return anyNode(expression, child => ts.isCallExpression(child) &&
    ts.isIdentifier(child.expression) && child.expression.text === 'expect')
}

type CaseSelector = NonNullable<ResponsibilityGrounding['testCases']>[number]

function inspectTest(source: ObservedSource, resolveFixture: (specifier: string) => ObservedSource | undefined,
  relevantImports?: Set<string>, selectedCase?: CaseSelector): { caseLine?: number; assertionLine?: number; runner?: string; referencedBinding?: string } {
  const syntax = source.syntax
  if (!syntax || !testPath.test(source.file)) return {}
  const testBindings = new Map<string, string>()
  for (const statement of syntax.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    const module = statement.moduleSpecifier.text
    if (module !== 'vitest' && module !== '@playwright/test' && module !== 'node:test' && !module.startsWith('.')) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    const runner = module.startsWith('.') ? resolveFixture(module)?.syntax?.statements
      .filter(ts.isImportDeclaration)
      .map(entry => ts.isStringLiteral(entry.moduleSpecifier) ? entry.moduleSpecifier.text : '')
      .find(name => name === 'vitest' || name === '@playwright/test') : module
    if (!runner) continue
    for (const binding of bindings.elements) {
      if (/^(?:test|it)$/.test((binding.propertyName ?? binding.name).text) ||
          (module.startsWith('.') && /^(?:test|it)$/.test(binding.name.text))) testBindings.set(binding.name.text, runner)
    }
  }
  for (const binding of extractFromSource(source.file, source.text).importBindings ?? []) {
    if (binding.sourceSpecifier === 'node:test' && /^(?:test|it|default)$/.test(binding.importedName))
      testBindings.set(binding.localName, 'node:test')
  }
  let caseLine: number | undefined
  let assertionLine: number | undefined
  let runner: string | undefined
  let referencedBinding: string | undefined
  let matchingTitles = 0
  anyNode(syntax, node => {
    if (!ts.isCallExpression(node)) return false
    const callee = node.expression
    const base = ts.isPropertyAccessExpression(callee) && /^(?:only|concurrent)$/.test(callee.name.text)
      ? callee.expression : callee
    if (!ts.isIdentifier(base) || !testBindings.has(base.text) || node.arguments.length < 2) return false
    if (selectedCase) {
      const title = node.arguments[0]
      if (!ts.isStringLiteralLike(title) || title.text !== selectedCase.title) return false
      matchingTitles++
      if (matchingTitles > 1) return true
    }
    const body = node.arguments.find(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))
    if (!body) return false
    let binding: string | undefined
    if (relevantImports && !anyNode(body, child => {
      if (!ts.isIdentifier(child) || !relevantImports.has(child.text)) return false
      binding = child.text
      return true
    })) return false
    const currentLine = lineAt(syntax, node)
    caseLine ??= lineAt(syntax, node)
    runner ??= testBindings.get(base.text)
    const found = anyNode(body, child => {
      if (!testAssertion(child) || (selectedCase?.assertionLine !== undefined && lineAt(syntax, child) !== selectedCase.assertionLine)) return false
      caseLine = currentLine
      referencedBinding = binding
      runner = testBindings.get(base.text)
      assertionLine = lineAt(syntax, child)
      return true
    })
    return !selectedCase && found
  })
  if (matchingTitles > 1) return {}
  return { caseLine, assertionLine, runner, referencedBinding }
}

function testReferencesOwner(test: ObservedSource, ownerFiles: Set<string>): boolean {
  if (!test.syntax) return false
  return anyNode(test.syntax, node => {
    if (!ts.isStringLiteralLike(node)) return false
    const value = node.text
    if (ownerFiles.has(value)) return true
    if (value === '.github/workflows') return [...ownerFiles].some(file => workflowPath.test(file))
    if (!value.startsWith('.')) return false
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(test.file), value))
    const withoutModuleExtension = target.replace(/\.[cm]?js$/, '')
    return [...ownerFiles].some(file => file === target ||
      file.replace(tsPath, '') === withoutModuleExtension || file.replace(/\/index\.[cm]?[jt]sx?$/, '') === withoutModuleExtension)
  })
}

export function resolveResponsibilityGrounding(options: {
  declarations: ResponsibilityGrounding[]
  indexDir: string
  repoRoot: string
  graph: CodeGraph
}): Map<string, GroundedResponsibilityEvidence> {
  const { declarations, indexDir, repoRoot, graph } = options
  const audit = readSourceAuditEvidence(indexDir)
  if (canonicalizeEvidenceIdentityPath(audit.source.projectRoot) !== canonicalizeEvidenceIdentityPath(repoRoot)) {
    throw new Error('Responsibility grounding source audit belongs to a different project root.')
  }
  const indexed = new Map(audit.files.map(file => [file.path, file]))
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const cache = new Map<string, ObservedSource>()
  let totalBytes = 0
  const observe = (file: string, mustBeIndexed: boolean): ObservedSource => {
    const indexedFile = indexed.get(file)
    if (mustBeIndexed && !indexedFile?.contentSha256) {
      throw new Error(`Responsibility grounding requires a content-authenticated indexed file: "${file}".`)
    }
    const cached = cache.get(file)
    if (cached) return cached
    const maxBytes = Math.min(maxSourceBytes, maxBatchBytes - totalBytes)
    const bytes = indexedFile?.contentSha256
      ? readSourceAuditFileBytes(audit, indexedFile, maxBytes)
      : readSourceBytes(repoRoot, file, maxBytes)
    totalBytes += bytes.length
    const text = bytes.toString('utf8')
    const source = {
      file, text, bytes, sha256: digest(bytes),
      ...(tsPath.test(file) ? { syntax: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) } : {}),
    }
    cache.set(file, source)
    return source
  }

  const compiled = new CompiledSourceResolver(repoRoot, file => indexed.has(file) ? observe(file, true).bytes : undefined)

  const resolveSymbol = (id: string) => {
    const symbol = nodes.get(id)
    if (!symbol?.path || symbol.kind !== 'symbol' || testPath.test(symbol.path)) {
      throw new Error(`Unknown or invalid responsibility grounding symbol: "${id}".`)
    }
    const source = observe(symbol.path, true)
    const item = reference(source, 'symbol', id, 'explicit indexed symbol', 'exact graph identity and indexed source digest', symbol.line)
    return { symbol, source, item: { ...item, symbolId: id, nodeId: id } }
  }

  return new Map(declarations.map(declaration => {
    const productionSymbols: EvidenceItemRef[] = []
    const contracts: EvidenceItemRef[] = []
    const tests: EvidenceItemRef[] = []
    const oracles: EvidenceItemRef[] = []
    const commands: TestCommandEvidenceEntry[] = []
    const unresolved: string[] = []
    const ownerFiles = new Set<string>()
    const fileSelectors = new Set([...(declaration.focusFiles ?? []), ...(declaration.changedFiles ?? [])])
    for (const file of fileSelectors) {
      if (testPath.test(file)) throw new Error(`Test file cannot be an implementation owner: "${file}".`)
      const source = observe(file, true)
      ownerFiles.add(file)
      productionSymbols.push(reference(source, 'file', file, 'explicit indexed owner', 'indexed source digest'))
    }
    const symbolSelectors = new Set([...(declaration.focusSymbols ?? []), ...(declaration.changedSymbols ?? [])])
    for (const id of symbolSelectors) {
      const { source, item } = resolveSymbol(id)
      ownerFiles.add(source.file)
      productionSymbols.push(item)
    }
    for (const rule of declaration.configurationRules ?? []) {
      if (!workflowPath.test(rule.file) && !configPath.test(rule.file)) {
        throw new Error(`Unsupported responsibility configuration artifact: "${rule.file}".`)
      }
      const source = observe(rule.file, false)
      if (source.sha256 !== rule.sha256) throw new Error(`Stale responsibility configuration artifact: "${rule.file}".`)
      if (!matchesConfigurationRule(source, rule.line, rule.key)) {
        unresolved.push(`configuration rule not corroborated: ${rule.file}:${rule.line} (${rule.key})`)
        continue
      }
      const item = reference(source, 'config-file', `${rule.file}:${rule.line}:${rule.key}`, 'static configuration rule',
        'exact key and value syntax at digest-verified location', rule.line)
      ownerFiles.add(rule.file)
      if (!productionSymbols.some(owner => owner.path === rule.file)) productionSymbols.push(item)
      contracts.push(item)
    }
    for (const id of declaration.contractSymbols ?? []) {
      const { symbol, source, item } = resolveSymbol(id)
      if (ownerFiles.has(source.file) && symbolContract(source, symbol)) {
        contracts.push({ ...item, relationship: 'source declaration contract', basis: 'typed declaration or static constant at indexed symbol location' })
      } else {
        unresolved.push(`contract declaration not corroborated in the responsibility scope: ${id}`)
      }
    }
    const cases = new Map(declaration.testCases?.map(test => [test.file, test] as const))
    for (const file of new Set([...(declaration.testFiles ?? []), ...cases.keys()])) {
      const selectedCase = cases.get(file)
      if (!testPath.test(file)) throw new Error(`Unsupported responsibility test file: "${file}".`)
      const source = observe(file, true)
      const bindings = new Map<string, CompiledSourceWitness>()
      for (const binding of extractFromSource(file, source.text).importBindings ?? []) {
        const result = compiled.resolve(file, binding.sourceSpecifier)
        if (result && ownerFiles.has(result.path) && result.names.includes(binding.importedName) &&
            binding.localName) {
          bindings.set(binding.localName, result)
        }
      }
      const directOwner = testReferencesOwner(source, ownerFiles)
      const resolveFixture = (specifier: string) => {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)).replace(/\.[cm]?js$/, '')
        const fixture = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(candidate => indexed.get(candidate)?.contentSha256)
        return fixture ? observe(fixture, true) : undefined
      }
      const compiledShape = bindings.size ? inspectTest(source, resolveFixture, new Set(bindings.keys()), selectedCase) : undefined
      const shape = compiledShape?.caseLine ? compiledShape : directOwner ? inspectTest(source, resolveFixture, undefined, selectedCase) : {}
      const witness = shape.referencedBinding ? bindings.get(shape.referencedBinding) : undefined
      if (!shape.caseLine || (!directOwner && !witness)) {
        unresolved.push(`test declaration or source relationship not corroborated: ${file}`)
        continue
      }
      const related = reference(source, 'test-file', file, 'existing: responsibility-specific test',
        'indexed test declaration and static owner reference', shape.caseLine)
      tests.push({ ...related, metadata: { ...related.metadata, runner: shape.runner ?? null,
        ...(selectedCase ? { testCaseTitle: selectedCase.title } : {}),
        ...(witness ? compiledWitnessMetadata(witness) : {}) } })
      if (shape.assertionLine) {
        const oracle = reference(source, 'test-file', `oracle:${file}`, 'oracle:existing-test-assertions',
          'static assertion within a test case, no execution inferred', shape.assertionLine)
        oracles.push({ ...oracle, metadata: { ...oracle.metadata, oracleKind: 'existing-test-assertions',
          ...(selectedCase ? { testCaseTitle: selectedCase.title } : {}) } })
      }
    }
    for (const selector of declaration.testScripts ?? []) {
      const command = deriveGroundedTestCommand({
        selector, ownerFiles, tests,
        read: (file, mustBeIndexed) => {
          if (mustBeIndexed && !indexed.get(file)?.contentSha256) return null
          try {
            return observe(file, mustBeIndexed)
          } catch (error) {
            const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined
            if (!mustBeIndexed && cause?.code === 'ENOENT') return null
            throw error
          }
        },
      })
      if (command) commands.push(command)
      else unresolved.push(`test script not corroborated for a selected test: ${typeof selector === 'string' ? selector : `${selector.manifest}#${selector.script}`}`)
    }
    return [declaration.responsibilityId, { productionSymbols, contracts, tests, oracles, commands, unresolved }]
  }))
}
