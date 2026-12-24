import { createHash } from 'node:crypto'
import ts from 'typescript'
import {
  AUDIT_CONTENT_MAX_BYTES,
  compareTestModifierObservations,
  TEST_MODIFIER_PROOF_MAX_BYTES,
  TEST_MODIFIER_PROOF_MAX_OBSERVATIONS,
  TEST_MODIFIER_PROOF_MAX_PATH_BYTES,
  TEST_MODIFIER_PROOF_PROFILE,
  TEST_MODIFIER_CHAIN_MAX_FILES,
  TEST_MODIFIER_CHAIN_MAX_TRANSITIONS,
  TEST_MODIFIER_CHAIN_PROFILE,
  type ExactAuditSpan,
  type SourceAuditEvidenceArtifact,
  type SourceAuditFact,
  type SourceAuditFile,
  type TestModifierBindingIdentity,
  type TestModifierChain,
  type TestModifierChainProof,
  type TestModifierChainReason,
  type TestModifierChainTransition,
  type TestModifierObservation,
  type TestModifierProof,
  type TestModifierProofReason,
  type TestModifierRunnerBinding,
} from '../symbol-index/auditEvidenceTypes.js'
import {
  auditSpanAt,
  collectAuditDeclarationCounts,
  createSourceBindingChecker,
  DIRECT_TEST_IMPORT_MODULES,
  hasParseErrors,
  inspectDirectTestModifierCall,
  parseTypeScriptSource,
  TEST_FUNCTIONS,
} from '../symbol-index/symbolExtractor.js'
import type { AuditImportTargetProof } from './resolveAuditImportTarget.js'
import { captureUnshadowedPackageBinding } from './resolveAuditImportTarget.js'

const PLAYWRIGHT = '@playwright/test'
const RUNNER_METHODS = new Set([
  'afterAll', 'afterEach', 'beforeAll', 'beforeEach', 'describe', 'fail', 'fixme', 'info', 'only', 'setTimeout', 'skip',
  'slow', 'step', 'use',
])
const RUNNER_METHOD_PATHS = new Set([
  'describe.configure', 'describe.fixme', 'describe.parallel', 'describe.serial', 'describe.skip', 'step.skip',
])

type ResolveImportTarget = (artifact: SourceAuditEvidenceArtifact, importFactId: string) => AuditImportTargetProof
type ReadWrapper = (file: SourceAuditFile) => Buffer
type NamedImport = { statement: ts.ImportDeclaration; binding: ts.ImportSpecifier; specifier: string }

export function isTestModifierProofSource(file: Omit<SourceAuditFile, 'facts'>): boolean {
  return (file.language === 'typescript' || file.language === 'javascript') &&
    (file.status === 'parsed' || file.status === 'partial') && file.contentSha256 !== null &&
    file.sizeBytes !== null && file.sizeBytes <= AUDIT_CONTENT_MAX_BYTES &&
    Buffer.byteLength(file.path) <= TEST_MODIFIER_PROOF_MAX_PATH_BYTES
}

function parseSource(path: string, bytes: Buffer): ts.SourceFile | undefined {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return undefined
  }
  const sf = parseTypeScriptSource(path, text)
  return hasParseErrors(sf) ? undefined : sf
}

function sourceSpan(sf: ts.SourceFile, node: ts.Node) {
  return auditSpanAt(sf, sf.fileName, node.getStart(sf), node.getEnd(), true)
}

function moduleDeclarationCounts(sf: ts.SourceFile): Map<string, number> {
  return collectAuditDeclarationCounts(sf, true, identifier => {
    let declaration = identifier.parent
    while (ts.isBindingElement(declaration) || ts.isArrayBindingPattern(declaration) || ts.isObjectBindingPattern(declaration)) {
      declaration = declaration.parent
    }
    if (ts.isVariableDeclaration(declaration)) {
      const list = declaration.parent
      if (!ts.isVariableDeclarationList(list)) return false
      if (list.flags & ts.NodeFlags.BlockScoped) return ts.isVariableStatement(list.parent) && list.parent.parent === sf
      // A var inside a block still competes in the module scope.
      for (let scope: ts.Node = list.parent; scope !== sf; scope = scope.parent) {
        if (ts.isFunctionLike(scope) || ts.isModuleBlock(scope) || ts.isClassStaticBlockDeclaration(scope)) return false
      }
      return true
    }
    if (ts.isImportSpecifier(declaration)) return declaration.parent.parent.parent.parent === sf
    if (ts.isNamespaceImport(declaration)) return declaration.parent.parent.parent === sf
    if (ts.isImportClause(declaration)) return declaration.parent.parent === sf
    return declaration.parent === sf
  })
}

function namedImports(sf: ts.SourceFile): NamedImport[] {
  const imports: NamedImport[] = []
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    const clause = statement.importClause
    if (!clause || clause.isTypeOnly || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue
    for (const binding of clause.namedBindings.elements) {
      if (!binding.isTypeOnly) imports.push({ statement, binding, specifier: statement.moduleSpecifier.text })
    }
  }
  return imports
}

function importedName(entry: NamedImport): string {
  return (entry.binding.propertyName ?? entry.binding.name).text
}

function isPlaywrightTest(entry: NamedImport): boolean {
  return entry.specifier === PLAYWRIGHT && importedName(entry) === 'test'
}

function identifierSymbol(checker: ts.TypeChecker, identifier: ts.Identifier): ts.Symbol | undefined {
  const parent = identifier.parent
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === identifier) {
    return checker.getShorthandAssignmentValueSymbol(parent)
  }
  if (ts.isExportSpecifier(parent) && (parent.propertyName ?? parent.name) === identifier) {
    return checker.getExportSpecifierLocalTargetSymbol(parent)
  }
  return checker.getSymbolAtLocation(identifier)
}

function walk(sf: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const nodes: ts.Node[] = [sf]
  while (nodes.length) {
    const node = nodes.pop()!
    visit(node)
    const start = nodes.length
    ts.forEachChild(node, child => { nodes.push(child) })
    // The stack visits children in source order without recursive user-controlled depth.
    for (let left = start, right = nodes.length - 1; left < right; left++, right--) {
      const child = nodes[left]!
      nodes[left] = nodes[right]!
      nodes[right] = child
    }
  }
}

function isDynamicScope(node: ts.Node): boolean {
  if (ts.isWithStatement(node)) return true
  if (!ts.isCallExpression(node)) return false
  let callee: ts.Expression = node.expression
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression
  return ts.isIdentifier(callee) && callee.text === 'eval'
}

function isJsxTag(identifier: ts.Identifier): boolean {
  const parent = identifier.parent
  return (ts.isJsxOpeningElement(parent) || ts.isJsxClosingElement(parent) || ts.isJsxSelfClosingElement(parent)) &&
    parent.tagName === identifier
}

function mayReferenceGlobal(identifier: ts.Identifier): boolean {
  const parent = identifier.parent
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === identifier
  if ('name' in parent && parent.name === identifier || 'propertyName' in parent && parent.propertyName === identifier ||
      'label' in parent && parent.label === identifier) return false
  return ts.isExpression(identifier)
}

/** Distinguish calls on the runner from writes, taking aliases, and passing the object away. */
function runnerUse(identifier: ts.Identifier, chain = false): 'allowed' | 'unsupported' | 'unresolved' {
  let node: ts.Node = identifier
  const members: string[] = []
  let unsupportedAccess = false
  while (node.parent) {
    const parent: ts.Node = node.parent
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      members.push(parent.name.text)
      unsupportedAccess ||= !!parent.questionDotToken
    } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
      if (chain) {
        if (!ts.isStringLiteral(parent.argumentExpression)) return 'unresolved'
        members.push(parent.argumentExpression.text)
      }
      unsupportedAccess = true
    } else if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent) || ts.isTypeAssertionExpression(parent)) {
      unsupportedAccess = true
    } else if (ts.isCallExpression(parent) && parent.expression === node) {
      if (chain && unsupportedAccess && members.length > 0 &&
          !(members.length === 1 && RUNNER_METHODS.has(members[0]!)) &&
          !RUNNER_METHOD_PATHS.has(members.join('.'))) return 'unresolved'
      if (unsupportedAccess || parent.questionDotToken) return 'unsupported'
      if (members.length === 0 || (members.length === 1 && RUNNER_METHODS.has(members[0]!))) return 'allowed'
      if (members.some(member => member === 'skip' || member === 'only')) return 'unsupported'
      return RUNNER_METHOD_PATHS.has(members.join('.')) ? 'allowed' : 'unresolved'
    } else {
      break
    }
    node = parent
  }
  return 'unresolved'
}

function extendedRunner(
  sf: ts.SourceFile, imports: NamedImport[], declared: Map<string, number>, checker: ts.TypeChecker, requireExport: boolean,
): { declaration: ts.VariableDeclaration; base: NamedImport; initializer: ts.CallExpression; receiver: ts.Identifier } | undefined {
  if (declared.get('test') !== 1) return undefined
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
        statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword) ||
        (requireExport && !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword))) continue
    for (const declaration of statement.declarationList.declarations) {
      const initializer = declaration.initializer
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'test' || !initializer ||
          !ts.isCallExpression(initializer) || initializer.questionDotToken || !ts.isPropertyAccessExpression(initializer.expression) ||
          initializer.expression.questionDotToken || initializer.expression.name.text !== 'extend') continue
      const receiver = initializer.expression.expression
      if (!ts.isIdentifier(receiver) || declared.get(receiver.text) !== 1) continue
      const baseImports = imports.filter(isPlaywrightTest)
      const base = baseImports.find(entry => entry.binding.name.text === receiver.text)
      if (!base) continue
      const baseSymbol = checker.getSymbolAtLocation(base.binding.name)
      const runnerSymbol = checker.getSymbolAtLocation(declaration.name)
      if (!baseSymbol || !runnerSymbol || identifierSymbol(checker, receiver) !== baseSymbol ||
          baseSymbol.declarations?.length !== 1 || runnerSymbol.declarations?.length !== 1) continue
      const baseBindings = new Set(baseImports.map(entry => entry.binding.name))
      const baseSymbols = new Set(Array.from(baseBindings, name => checker.getSymbolAtLocation(name)).filter(Boolean))
      const baseNames = new Set(Array.from(baseBindings, name => name.text))
      let qualified = true
      walk(sf, node => {
        if (isDynamicScope(node) || (requireExport && ts.isExportAssignment(node) && node.isExportEquals)) qualified = false
        if (requireExport && ts.isExportSpecifier(node) && node.name.text === 'test') qualified = false
        if (!ts.isIdentifier(node) || node === receiver || baseBindings.has(node) || node === declaration.name ||
            ts.isPartOfTypeNode(node) || isJsxTag(node)) return
        if (requireExport && (node.text === 'exports' || node.text === 'module') && !identifierSymbol(checker, node)) {
          // A mixed CommonJS export can replace the declared module export.
          if (mayReferenceGlobal(node)) qualified = false
        }
        if (baseNames.has(node.text) && baseSymbols.has(identifierSymbol(checker, node)) && runnerUse(node) === 'unresolved') qualified = false
        if (requireExport && node.text === 'test' && identifierSymbol(checker, node) === runnerSymbol &&
            runnerUse(node) === 'unresolved') qualified = false
      })
      if (qualified) return { declaration, base, initializer, receiver }
    }
  }
  return undefined
}

function modifierObservations(
  sf: ts.SourceFile, origin: SourceAuditFile, binding: ts.Identifier, checker: ts.TypeChecker, symbol: ts.Symbol,
  imports: NamedImport[], declared: Map<string, number>, reasons: Set<TestModifierProofReason>,
  runnerKind: TestModifierRunnerBinding['kind'], extensionReceiver?: ts.Identifier,
): TestModifierObservation[] {
  const legacyImports = new Map(imports.filter(entry => !entry.binding.propertyName && DIRECT_TEST_IMPORT_MODULES.has(entry.specifier))
    .map(entry => [entry.binding.name.text, checker.getSymbolAtLocation(entry.binding.name)]))
  const aliases = new Map(imports.filter(entry => importedName(entry) === 'test' && entry.binding.name.text !== 'test')
    .map(entry => [entry.binding.name.text, { ...entry, symbol: checker.getSymbolAtLocation(entry.binding.name) }]))
  const legacyIdentity = (name: string, modifier: string, span: TestModifierObservation['calleeSpan']) =>
    `${name}:${modifier}:${span.startLine}:${span.startColumn}:${span.endLine}:${span.endColumn}`
  const legacyObservations = new Set(origin.facts.flatMap(fact => {
    const span = fact.span
    if (fact.kind !== 'test-observation' || fact.extractionMethod !== 'typescript-ast' || !fact.name ||
        !fact.observationKind?.startsWith('test-modifier-') ||
        span.startColumn === null || span.endLine === null || span.endColumn === null) return []
    return [legacyIdentity(fact.name, fact.observationKind.slice('test-modifier-'.length), {
      ...span, startColumn: span.startColumn, endLine: span.endLine, endColumn: span.endColumn,
    })]
  }))
  const observations: TestModifierObservation[] = []
  let unsafeRunnerUse = false
  const isRunner = (identifier: ts.Identifier): boolean => identifier.text === 'test' && identifierSymbol(checker, identifier) === symbol
  const isLegacyRunner = (identifier: ts.Identifier): boolean => {
    if (!TEST_FUNCTIONS.has(identifier.text)) return false
    const local = identifierSymbol(checker, identifier)
    return declared.get(identifier.text) === undefined && !local ||
      declared.get(identifier.text) === 1 && !!local && legacyImports.get(identifier.text) === local
  }
  walk(sf, node => {
    if (isDynamicScope(node)) unsafeRunnerUse = true
    if (ts.isIdentifier(node) && node !== binding && !ts.isPartOfTypeNode(node) && !isJsxTag(node)) {
      if (isRunner(node)) {
        const use = runnerUse(node)
        if (use === 'unresolved') unsafeRunnerUse = true
        if (use === 'unsupported') reasons.add('UNSUPPORTED_MODIFIER_FORM')
      } else if (mayReferenceGlobal(node) && isLegacyRunner(node)) {
        const parent = node.parent
        const otherMember = ts.isPropertyAccessExpression(parent) && parent.expression === node &&
          parent.name.text !== 'skip' && parent.name.text !== 'only'
        if (!otherMember && runnerUse(node) === 'unresolved') reasons.add('UNRESOLVED_BINDING_USE')
      }
      const alias = aliases.get(node.text)
      if (alias?.symbol && node !== alias.binding.name && node !== extensionReceiver &&
          identifierSymbol(checker, node) === alias.symbol && runnerUse(node) === 'unresolved') {
        if (runnerKind === 'direct-playwright' && isPlaywrightTest(alias)) unsafeRunnerUse = true
        else reasons.add('UNRESOLVED_BINDING_USE')
      }
    }
    if (!ts.isCallExpression(node)) return
    const site = inspectDirectTestModifierCall(node)
    if (!site || (!TEST_FUNCTIONS.has(site.root.text) && !aliases.has(site.root.text))) return
    if (!site.modifier) {
      reasons.add('UNSUPPORTED_MODIFIER_FORM')
      return
    }
    if (!isRunner(site.root)) {
      if (!isLegacyRunner(site.root)) reasons.add('UNQUALIFIED_RUNNER_BINDING')
      else if (!legacyObservations.has(legacyIdentity(site.root.text, site.modifier, sourceSpan(sf, node.expression)))) {
        reasons.add('INCOMPLETE_SOURCE_ANALYSIS')
      }
      return
    }
    if ((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent) ||
        ts.isCallExpression(node.parent)) && node.parent.expression === node) {
      reasons.add('UNSUPPORTED_MODIFIER_FORM')
      return
    }
    if (observations.length === TEST_MODIFIER_PROOF_MAX_OBSERVATIONS) {
      reasons.add('PROOF_BUDGET_EXCEEDED')
      return
    }
    observations.push({ modifier: site.modifier, calleeSpan: sourceSpan(sf, node.expression), callSpan: sourceSpan(sf, node) })
  })
  if (unsafeRunnerUse) {
    reasons.add('UNRESOLVED_BINDING_USE')
    return []
  }
  return observations.sort(compareTestModifierObservations)
}

export function resolveAuditTestModifierProof(
  artifact: SourceAuditEvidenceArtifact, origin: SourceAuditFile, bytes: Buffer,
  readWrapper: ReadWrapper, resolveImportTarget: ResolveImportTarget,
): TestModifierProof | undefined {
  const sf = parseSource(origin.path, bytes)
  if (!sf) return undefined
  const imports = namedImports(sf)
  const entry = imports.find(item => item.binding.name.text === 'test' && importedName(item) === 'test')
  if (entry && DIRECT_TEST_IMPORT_MODULES.has(entry.specifier)) return undefined
  if (!entry && !imports.some(isPlaywrightTest)) return undefined
  const moduleDeclared = moduleDeclarationCounts(sf)
  if (moduleDeclared.get('test') !== 1) return undefined
  const checker = createSourceBindingChecker(sf)

  let runnerBinding: TestModifierRunnerBinding | undefined
  let identifier: ts.Identifier
  let extensionReceiver: ts.Identifier | undefined
  if (entry) {
    identifier = entry.binding.name
    if (entry.specifier === PLAYWRIGHT) {
      const span = sourceSpan(sf, entry.binding)
      runnerBinding = {
        kind: 'direct-playwright', localName: 'test', bindingSpan: span, baseLocalName: 'test', baseImportSpan: span,
        extensionSpan: null, wrapper: null,
      }
    } else {
      runnerBinding = importedRunner(artifact, origin, sf, entry, readWrapper, resolveImportTarget)
    }
  } else {
    const extended = extendedRunner(sf, imports, moduleDeclared, checker, false)
    if (!extended || !ts.isIdentifier(extended.declaration.name)) return undefined
    identifier = extended.declaration.name
    extensionReceiver = extended.receiver
    runnerBinding = {
      kind: 'local-extended-playwright', localName: 'test', bindingSpan: sourceSpan(sf, extended.declaration),
      baseLocalName: extended.base.binding.name.text, baseImportSpan: sourceSpan(sf, extended.base.binding),
      extensionSpan: sourceSpan(sf, extended.initializer), wrapper: null,
    }
  }
  if (!runnerBinding || !origin.contentSha256) return undefined
  const symbol = checker.getSymbolAtLocation(identifier)
  if (!symbol || symbol.declarations?.length !== 1) return undefined
  const reasons = new Set<TestModifierProofReason>()
  // The walk qualifies every relevant modifier from authenticated bytes and
  // requires an exact retained fact for each independently modeled legacy site.
  // The shared diagnostic cap also covers unrelated analysis families.
  if (origin.status !== 'parsed') {
    reasons.add('INCOMPLETE_SOURCE_ANALYSIS')
  }
  const observations = modifierObservations(sf, origin, identifier, checker, symbol, imports,
    collectAuditDeclarationCounts(sf, true), reasons, runnerBinding.kind, extensionReceiver)
  const proof: TestModifierProof = {
    schemaVersion: '1.0.0', profile: TEST_MODIFIER_PROOF_PROFILE,
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: createHash('sha256').update(JSON.stringify(artifact.files.map(file => file.path).sort())).digest('hex'),
    originFile: origin.path, originContentSha256: origin.contentSha256,
    coverage: reasons.size ? 'partial' : 'complete', runnerBinding, observations, reasonCodes: [...reasons].sort(),
  }
  if (Buffer.byteLength(JSON.stringify(proof)) <= TEST_MODIFIER_PROOF_MAX_BYTES) return proof
  return undefined
}

type Extension = { declaration: ts.VariableDeclaration; initializer: ts.CallExpression; receiver: ts.Identifier }
type NamedExport = {
  name: ts.Identifier | ts.StringLiteral
  occurrence: ts.VariableDeclaration | ts.ExportSpecifier
  local?: ts.Identifier
  specifier?: string
  fact: SourceAuditFact
}

type ChainFile = {
  record: SourceAuditFile
  source: ts.SourceFile
  checker: ts.TypeChecker
  declared: Map<string, number>
  imports: Map<ts.ImportSpecifier, NamedImport>
  extensions: Map<ts.VariableDeclaration, Extension>
  exports: Map<string, NamedExport>
  unresolvedExports: boolean
  unsafeScope: boolean
  uses: Map<ts.Symbol, ts.Identifier[]>
  allowedUses: Set<ts.Identifier>
  relevantNames: Set<string>
}

function chainSpanKey(span: SourceAuditFact['span']): string {
  return [span.path, span.startLine, span.startColumn, span.endLine, span.endColumn].join('\0')
}

function chainBindingKey(binding: TestModifierBindingIdentity): string {
  return [binding.bindingKind, binding.name, chainSpanKey(binding.span)].join('\0')
}

function chainFile(record: SourceAuditFile, source: ts.SourceFile): ChainFile {
  const checker = createSourceBindingChecker(source)
  const declared = moduleDeclarationCounts(source)
  const imports = new Map(namedImports(source).map(entry => [entry.binding, entry]))
  const extensions = new Map<ts.VariableDeclaration, Extension>()
  const exports = new Map<string, NamedExport>()
  const allowedUses = new Set<ts.Identifier>()
  const relevantNames = new Set(TEST_FUNCTIONS)
  const uses = new Map<ts.Symbol, ts.Identifier[]>()
  const factsBySpan = new Map<string, SourceAuditFact[]>()
  for (const fact of record.facts) {
    if (fact.kind !== 'export' || fact.extractionMethod !== 'typescript-ast') continue
    const key = chainSpanKey(fact.span)
    const at = factsBySpan.get(key) ?? []
    at.push(fact)
    factsBySpan.set(key, at)
  }
  let unresolvedExports = record.capabilities.exports !== 'complete'
  let unsafeScope = false
  const exportCounts = new Map<string, number>()
  for (const fact of record.facts) {
    if (fact.kind === 'export' && fact.name) exportCounts.set(fact.name, (exportCounts.get(fact.name) ?? 0) + 1)
  }

  function addExport(entry: Omit<NamedExport, 'fact'>) {
    const { name, occurrence, specifier, local } = entry
    if (exportCounts.get(name.text) !== 1) return
    const fact = factsBySpan.get(chainSpanKey(sourceSpan(source, occurrence)))?.find(fact =>
      fact.name === name.text && fact.exported === true && fact.sourceSpecifier === specifier &&
      fact.exportOrigin === (specifier === undefined ? 'declared-export' : 're-export'))
    if (!fact) return
    exports.set(name.text, { ...entry, fact })
    if (local) allowedUses.add(local)
  }

  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const { name, initializer } = declaration
        if (!ts.isIdentifier(name)) continue
        if (initializer && ts.isCallExpression(initializer) && ts.isPropertyAccessExpression(initializer.expression) &&
            initializer.expression.name.text === 'extend') {
          relevantNames.add(name.text)
          const receiver = initializer.expression.expression
          if (ts.isIdentifier(receiver) && !initializer.questionDotToken && !initializer.expression.questionDotToken &&
              (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
              !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) {
            extensions.set(declaration, { declaration, initializer, receiver })
          }
        }
        if (statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
          addExport({ name, occurrence: declaration, local: name })
        }
      }
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      if (!clause || !ts.isNamedExports(clause)) {
        unresolvedExports ||= !statement.isTypeOnly
        continue
      }
      if (statement.isTypeOnly || statement.attributes) continue
      for (const occurrence of clause.elements) {
        if (occurrence.isTypeOnly) continue
        if (statement.moduleSpecifier) {
          if (ts.isStringLiteral(statement.moduleSpecifier)) {
            addExport({ name: occurrence.name, occurrence, specifier: statement.moduleSpecifier.text })
          }
        } else {
          const local = occurrence.propertyName ?? occurrence.name
          if (ts.isIdentifier(local)) addExport({ name: occurrence.name, occurrence, local })
        }
      }
    } else if (ts.isExportAssignment(statement) && statement.isExportEquals) {
      unresolvedExports = true
    }
  }

  for (const extension of extensions.values()) {
    const symbol = identifierSymbol(checker, extension.receiver)
    const receiver = symbol?.declarations?.[0]
    if (receiver && symbol.declarations?.length === 1 && receiver.getEnd() <= extension.receiver.getStart(source) &&
        declared.get(extension.receiver.text) === 1 && declared.get(extension.declaration.name.getText(source)) === 1 &&
        (ts.isImportSpecifier(receiver) && imports.has(receiver) || ts.isVariableDeclaration(receiver) && extensions.has(receiver))) {
      allowedUses.add(extension.receiver)
    }
  }

  walk(source, node => {
    if (isDynamicScope(node)) unsafeScope = true
    if (ts.isImportSpecifier(node)) relevantNames.add(node.name.text)
    if (!ts.isIdentifier(node) || ts.isPartOfTypeNode(node)) return
    if (ts.isExportSpecifier(node.parent) && (node.parent.isTypeOnly || node.parent.parent.parent.isTypeOnly)) return
    const symbol = identifierSymbol(checker, node)
    if (!symbol) {
      if ((node.text === 'exports' || node.text === 'module') && mayReferenceGlobal(node)) unresolvedExports = true
      return
    }
    const declaration = symbol.declarations?.[0]
    if (!declaration || !(ts.isImportSpecifier(declaration) || ts.isVariableDeclaration(declaration)) ||
        declaration.name === node) return
    const references = uses.get(symbol) ?? []
    references.push(node)
    uses.set(symbol, references)
  })
  return { record, source, checker, declared, imports, extensions, exports, unresolvedExports, unsafeScope, uses, allowedUses, relevantNames }
}

type QualifiedChain = Omit<TestModifierChain, 'chainIndex'>
type ReadChainFile = (file: SourceAuditFile) => Buffer | undefined

function hasUnsafeChainUses(file: ChainFile, symbol: ts.Symbol): boolean {
  return file.unsafeScope || (file.uses.get(symbol) ?? []).some(use =>
    !file.allowedUses.has(use) && (isJsxTag(use) || runnerUse(use, true) === 'unresolved'))
}

/** Qualify the static predicate from authenticated source and ordinary reference proofs. */
export function resolveAuditTestModifierChainProof(
  artifact: SourceAuditEvidenceArtifact, origin: SourceAuditFile, bytes: Buffer,
  readFile: ReadChainFile,
  resolveImportTarget: (artifact: SourceAuditEvidenceArtifact, factId: string) => AuditImportTargetProof | undefined,
): TestModifierChainProof {
  const selected = new Map(artifact.files.map(file => [file.path, file]))
  const files = new Map<string, ChainFile | undefined>()
  const roots = new Map<string, ReturnType<typeof captureUnshadowedPackageBinding>>()
  const references = new Map<string, AuditImportTargetProof | undefined>()
  const states = new Map<string, QualifiedChain>()
  const visited = new Set<string>()
  const reasons = new Set<TestModifierChainReason>()
  const proof: TestModifierChainProof = {
    schemaVersion: '1.0.0', profile: TEST_MODIFIER_CHAIN_PROFILE, pathIdentityProfile: 'selected-source-path-v1',
    snapshotId: artifact.source.snapshotId, selectionFingerprint: artifact.source.selectionFingerprint,
    selectedDomainDigest: createHash('sha256').update(JSON.stringify([...selected.keys()].sort())).digest('hex'),
    originFile: origin.path, originContentSha256: origin.contentSha256!,
    coverage: 'unsupported', participatingFiles: [], chains: [], observations: [], reasonCodes: [],
  }
  const originIdentity = { path: origin.path, contentSha256: origin.contentSha256!, sizeBytes: origin.sizeBytes! }

  function unresolved(reason: TestModifierChainReason): undefined {
    reasons.add(reason)
    return undefined
  }

  function acquire(record: SourceAuditFile, originBytes?: Buffer): ChainFile | undefined {
    if (files.has(record.path)) return files.get(record.path)
    if (files.size >= TEST_MODIFIER_CHAIN_MAX_FILES) return unresolved('PROOF_BUDGET_EXCEEDED')
    files.set(record.path, undefined)
    if (!isTestModifierProofSource(record)) return unresolved('INCOMPLETE_SOURCE_ANALYSIS')
    const sourceBytes = originBytes ?? readFile(record)
    if (!sourceBytes) return unresolved('REFERENCE_PREMISE_CHANGED')
    try {
      const source = parseSource(record.path, sourceBytes)
      if (!source) return unresolved('INCOMPLETE_SOURCE_ANALYSIS')
      const result = chainFile(record, source)
      files.set(record.path, result)
      return result
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      return unresolved('INCOMPLETE_SOURCE_ANALYSIS')
    }
  }

  function binding(file: ChainFile, name: ts.Identifier | ts.StringLiteral, kind: TestModifierBindingIdentity['bindingKind']): TestModifierBindingIdentity {
    return { path: file.record.path, name: name.text, bindingKind: kind, span: sourceSpan(file.source, name) }
  }

  function traverse(file: ChainFile, identity: TestModifierBindingIdentity, depth: number, resolve: () => QualifiedChain | undefined) {
    const key = file.record.contentSha256 + '\0' + chainBindingKey(identity)
    if (visited.has(key)) return unresolved('RUNNER_BINDING_CYCLE')
    const cached = states.get(key)
    if (depth > TEST_MODIFIER_CHAIN_MAX_TRANSITIONS ||
        cached && depth + cached.transitions.length > TEST_MODIFIER_CHAIN_MAX_TRANSITIONS) return unresolved('PROOF_BUDGET_EXCEEDED')
    if (cached) return cached
    visited.add(key)
    try {
      const result = resolve()
      if (result) states.set(key, result)
      return result
    } finally {
      visited.delete(key)
    }
  }

  function append(previous: QualifiedChain, transition: TestModifierChainTransition): QualifiedChain {
    return { root: previous.root, transitions: [...previous.transitions, transition], consumerBinding: transition.toBinding }
  }

  function reference(file: ChainFile, fact: SourceAuditFact): { target: ChainFile; ordinary: AuditImportTargetProof } | undefined {
    if (!references.has(fact.id)) {
      references.set(fact.id, resolveImportTarget(artifact, fact.id))
    }
    const ordinary = references.get(fact.id)
    const ref = ordinary?.sourceReferenceProof
    const witness = ref?.qualifiedReference
    if (!ordinary || !ref?.candidateEnumerationComplete || !witness) {
      const code = ref?.reasonCode
      if (code?.includes('BUDGET_EXCEEDED')) return unresolved('PROOF_BUDGET_EXCEEDED')
      if (!ordinary || code === 'REFERENCE_PREMISE_CHANGED' || (fact.targetPaths ?? []).some(path => {
        const record = selected.get(path)
        return record && isTestModifierProofSource(record) && !readFile(record)
      })) return unresolved('REFERENCE_PREMISE_CHANGED')
      return unresolved('UNQUALIFIED_WRAPPER_REFERENCE')
    }
    const record = selected.get(witness.targetPath)
    if (!record || record.path === file.record.path || record.contentSha256 !== witness.targetContentSha256) {
      return unresolved('UNQUALIFIED_WRAPPER_REFERENCE')
    }
    const target = acquire(record)
    return target && { target, ordinary }
  }

  function exported(file: ChainFile, name: string, depth: number): QualifiedChain | undefined {
    const entry = file.exports.get(name)
    if (!entry || file.unresolvedExports) return unresolved('UNQUALIFIED_EXPORT_TRANSITION')
    const toBinding = binding(file, entry.name, 'exported')
    return traverse(file, toBinding, depth, () => {
      const exportSpan = sourceSpan(file.source, entry.occurrence)
      if (entry.local) {
        const previous = local(file, entry.local, depth + 1)
        return previous && append(previous, { kind: 'local-export', fromBinding: previous.consumerBinding,
          toBinding, exportSpan, exportFactId: entry.fact.id })
      }
      if (!ts.isExportSpecifier(entry.occurrence)) return unresolved('UNQUALIFIED_EXPORT_TRANSITION')
      const target = reference(file, entry.fact)
      if (!target) return undefined
      const original = (entry.occurrence.propertyName ?? entry.occurrence.name).text
      const previous = exported(target.target, original, depth + 1)
      return previous && append(previous, { kind: 're-export', fromBinding: previous.consumerBinding,
        toBinding, exportSpan, exportFactId: entry.fact.id, importTargetProof: target.ordinary })
    })
  }

  function local(file: ChainFile, name: ts.Identifier, depth: number): QualifiedChain | undefined {
    const symbol = identifierSymbol(file.checker, name)
    const declaration = symbol?.declarations?.[0]
    if (!symbol || symbol.declarations?.length !== 1 || file.declared.get(name.text) !== 1 || !declaration ||
        !(ts.isImportSpecifier(declaration) || ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name))) {
      return unresolved('UNQUALIFIED_RUNNER_BINDING')
    }
    const localName = declaration.name as ts.Identifier
    const toBinding = binding(file, localName, 'local')
    return traverse(file, toBinding, depth, () => {
      if (hasUnsafeChainUses(file, symbol)) {
        return unresolved('UNRESOLVED_BINDING_USE')
      }
      if (file.record.status !== 'parsed') reasons.add('INCOMPLETE_SOURCE_ANALYSIS')
      if (ts.isVariableDeclaration(declaration)) {
        const extension = file.extensions.get(declaration)
        if (!extension || !file.allowedUses.has(extension.receiver)) return unresolved('UNQUALIFIED_RUNNER_BINDING')
        const previous = local(file, extension.receiver, depth + 1)
        return previous && append(previous, { kind: 'extend', fromBinding: previous.consumerBinding, toBinding,
          initializerSpan: sourceSpan(file.source, extension.initializer), receiverSpan: sourceSpan(file.source, extension.receiver) })
      }

      const entry = file.imports.get(declaration)
      if (!entry || entry.statement.attributes) return unresolved('UNQUALIFIED_RUNNER_BINDING')
      const importSpan = sourceSpan(file.source, entry.statement)
      const original = importedName(entry)
      // Aliases of the same named import share its runner object.
      if ([...file.imports.values()].some(alias => {
        if (alias === entry || alias.specifier !== entry.specifier || importedName(alias) !== original) return false
        const aliasSymbol = identifierSymbol(file.checker, alias.binding.name)
        return !!aliasSymbol && hasUnsafeChainUses(file, aliasSymbol)
      })) return unresolved('UNRESOLVED_BINDING_USE')
      const facts = file.record.facts.filter(fact => fact.kind === 'import' && fact.extractionMethod === 'typescript-ast' &&
        fact.sourceSpecifier === entry.specifier && fact.importedNames?.includes(original) &&
        chainSpanKey(fact.span) === chainSpanKey(importSpan))
      if (facts.length !== 1) return unresolved('UNQUALIFIED_RUNNER_BINDING')
      const fact = facts[0]!
      if (entry.specifier === PLAYWRIGHT) {
        if (!isPlaywrightTest(entry) || fact.targetPaths?.length) return unresolved('UNQUALIFIED_RUNNER_BINDING')
        if (!roots.has(file.record.path)) {
          roots.set(file.record.path, captureUnshadowedPackageBinding(artifact, file.record, PLAYWRIGHT))
        }
        if (!roots.get(file.record.path)) return unresolved('UNQUALIFIED_RUNNER_BINDING')
        return { root: { binding: toBinding, importFactId: fact.id, sourceSpecifier: PLAYWRIGHT, importedName: 'test' },
          transitions: [], consumerBinding: toBinding }
      }
      const target = reference(file, fact)
      if (!target) return undefined
      const previous = exported(target.target, original, depth + 1)
      return previous && append(previous, { kind: 'import', fromBinding: previous.consumerBinding, toBinding,
        importSpan, importFactId: fact.id, importTargetProof: target.ordinary })
    })
  }

  const entry = acquire(origin, bytes)
  if (!entry) {
    proof.participatingFiles = [originIdentity]
    proof.reasonCodes = [...reasons].sort()
    return proof
  }
  if (origin.status !== 'parsed') reasons.add('INCOMPLETE_SOURCE_ANALYSIS')
  if (entry.unsafeScope) reasons.add('UNRESOLVED_BINDING_USE')
  for (const imported of entry.imports.values()) {
    if (!isPlaywrightTest(imported)) continue
    const symbol = identifierSymbol(entry.checker, imported.binding.name)
    if (symbol && hasUnsafeChainUses(entry, symbol)) reasons.add('UNRESOLVED_BINDING_USE')
  }
  const legacyFacts = new Set(origin.facts.flatMap(fact =>
    fact.kind === 'test-observation' && fact.extractionMethod === 'typescript-ast' && fact.observationKind?.startsWith('test-modifier-')
      ? [fact.name + '\0' + fact.observationKind + '\0' + chainSpanKey(fact.span)] : []))
  const legacyImports = new Set([...entry.imports.values()]
    .filter(item => DIRECT_TEST_IMPORT_MODULES.has(item.specifier))
    .map(item => item.binding))
  const observations: Array<TestModifierObservation & { chain: QualifiedChain }> = []
  const resolvedConsumers = new Map<ts.Symbol, QualifiedChain | undefined>()
  const admitted = new Set<QualifiedChain>()
  let chainBytes = 0
  walk(entry.source, node => {
    const call = ts.isCallExpression(node)
    const callee = call || ts.isNewExpression(node) ? node.expression : ts.isTaggedTemplateExpression(node) ? node.tag : undefined
    if (!callee) return
    const site = inspectDirectTestModifierCall({ expression: callee, questionDotToken: call ? node.questionDotToken : undefined })
    if (!site || !entry.relevantNames.has(site.root.text)) return
    if (!call || !site.modifier || ((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent) ||
        ts.isCallExpression(node.parent)) && node.parent.expression === node)) {
      reasons.add('UNSUPPORTED_MODIFIER_FORM')
      return
    }
    const calleeSpan = sourceSpan(entry.source, node.expression)
    const symbol = identifierSymbol(entry.checker, site.root)
    const declaration = symbol?.declarations?.[0]
    if ((!symbol && TEST_FUNCTIONS.has(site.root.text)) ||
        (declaration && ts.isImportSpecifier(declaration) && legacyImports.has(declaration))) {
      if (!legacyFacts.has(site.root.text + '\0test-modifier-' + site.modifier + '\0' + chainSpanKey(calleeSpan))) {
        reasons.add('INCOMPLETE_SOURCE_ANALYSIS')
      }
      return
    }
    if (observations.length >= TEST_MODIFIER_PROOF_MAX_OBSERVATIONS) {
      reasons.add('PROOF_BUDGET_EXCEEDED')
      return
    }
    if (!symbol) {
      reasons.add('UNQUALIFIED_RUNNER_BINDING')
      return
    }
    if (!resolvedConsumers.has(symbol)) resolvedConsumers.set(symbol, local(entry, site.root, 0))
    const chain = resolvedConsumers.get(symbol)
    if (!chain) return
    if (!admitted.has(chain)) {
      const size = Buffer.byteLength(JSON.stringify(chain))
      if (chainBytes + size > TEST_MODIFIER_PROOF_MAX_BYTES) {
        reasons.add('PROOF_BUDGET_EXCEEDED')
        return
      }
      chainBytes += size
      admitted.add(chain)
    }
    observations.push({ chain, modifier: site.modifier, calleeSpan, callSpan: sourceSpan(entry.source, node) })
  })

  const currentReference = new Map<string, boolean>()
  const currentFile = new Map([[origin.path, true]])
  const currentRoot = new Map<string, boolean>()
  const participants = new Map([[origin.path, originIdentity]])
  const chainIndexes = new Map<QualifiedChain, number>()
  const callsites = new Set<string>()
  observations.sort(compareTestModifierObservations)
  for (const { chain, ...observation } of observations) {
    let chainIndex = chainIndexes.get(chain)
    if (chainIndex === undefined) {
      const rootPath = chain.root.binding.path
      if (!currentRoot.has(rootPath)) {
        const current = captureUnshadowedPackageBinding(artifact, selected.get(rootPath)!, PLAYWRIGHT)
        currentRoot.set(rootPath, !!current && JSON.stringify(current) === JSON.stringify(roots.get(rootPath)))
      }
      const paths = new Set([rootPath])
      let fresh = currentRoot.get(rootPath)
      for (const transition of chain.transitions) {
        paths.add(transition.toBinding.path)
        if (!('importTargetProof' in transition)) continue
        const original = transition.importTargetProof
        if (!currentReference.has(original.importFactId)) {
          const current = resolveImportTarget(artifact, original.importFactId)
          currentReference.set(original.importFactId, !!current && JSON.stringify(current) === JSON.stringify(original))
        }
        fresh = currentReference.get(original.importFactId) && fresh
      }
      for (const path of paths) {
        if (!currentFile.has(path)) currentFile.set(path, !!readFile(selected.get(path)!))
        fresh = currentFile.get(path) && fresh
      }
      if (!fresh) {
        reasons.add('REFERENCE_PREMISE_CHANGED')
        continue
      }
      for (const path of paths) {
        const file = selected.get(path)!
        participants.set(path, { path, contentSha256: file.contentSha256!, sizeBytes: file.sizeBytes! })
      }
      chainIndex = proof.chains.length
      chainIndexes.set(chain, chainIndex)
      proof.chains.push({ chainIndex, ...chain })
    }
    const key = chainSpanKey(observation.callSpan)
    if (callsites.has(key)) continue
    callsites.add(key)
    proof.observations.push({ ...observation, chainIndex })
  }
  proof.participatingFiles = [...participants.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  proof.coverage = reasons.size ? 'partial' : 'complete'
  proof.reasonCodes = [...reasons].sort()
  if (Buffer.byteLength(JSON.stringify(proof)) > TEST_MODIFIER_PROOF_MAX_BYTES) {
    return { ...proof, coverage: 'partial', participatingFiles: [originIdentity], chains: [], observations: [],
      reasonCodes: [...new Set<TestModifierChainReason>([...reasons, 'PROOF_BUDGET_EXCEEDED'])].sort() }
  }
  return proof
}

function importedRunner(
  artifact: SourceAuditEvidenceArtifact, origin: SourceAuditFile, sf: ts.SourceFile, entry: NamedImport,
  readWrapper: ReadWrapper, resolveImportTarget: ResolveImportTarget,
): TestModifierRunnerBinding | undefined {
  const span = sourceSpan(sf, entry.statement)
  const facts = origin.facts.filter(fact => fact.kind === 'import' && fact.extractionMethod === 'typescript-ast' &&
    fact.sourceSpecifier === entry.specifier && fact.importedNames?.includes('test') &&
    fact.span.path === span.path && fact.span.startLine === span.startLine && fact.span.startColumn === span.startColumn &&
    fact.span.endLine === span.endLine && fact.span.endColumn === span.endColumn)
  if (facts.length !== 1) return undefined
  const importTargetProof = resolveImportTarget(artifact, facts[0]!.id)
  const reference = importTargetProof.sourceReferenceProof
  const target = reference?.qualifiedReference
  if (!reference?.candidateEnumerationComplete || !target || target.targetPath === origin.path) return undefined
  const wrapper = artifact.files.find(file => file.path === target.targetPath)
  if (!wrapper || wrapper.status !== 'parsed' || !isTestModifierProofSource(wrapper) ||
      wrapper.contentSha256 !== target.targetContentSha256) return undefined
  const wrapperSource = parseSource(wrapper.path, readWrapper(wrapper))
  if (!wrapperSource) return undefined
  const extended = extendedRunner(wrapperSource, namedImports(wrapperSource), moduleDeclarationCounts(wrapperSource),
    createSourceBindingChecker(wrapperSource), true)
  if (!extended) return undefined
  return {
    kind: 'imported-extended-playwright', localName: 'test', bindingSpan: sourceSpan(sf, entry.binding),
    baseLocalName: extended.base.binding.name.text, baseImportSpan: sourceSpan(wrapperSource, extended.base.binding),
    extensionSpan: sourceSpan(wrapperSource, extended.initializer),
    wrapper: {
      path: wrapper.path, contentSha256: target.targetContentSha256,
      exportBindingSpan: sourceSpan(wrapperSource, extended.declaration), importTargetProof,
    },
  }
}
