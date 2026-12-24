/**
 * TypeScript/JavaScript symbol extractor.
 *
 * Uses the TypeScript compiler API (ts.createSourceFile) to walk the AST of a
 * source file and extract:
 * - import module specifiers
 * - exported symbol names
 * - named symbol definitions (functions, classes, interfaces, types, enums,
 *   top-level const/variable declarations)
 *
 * Does not perform type-checking. Works on source text alone.
 * Suitable for indexing TypeScript and JavaScript files without a project setup.
 */

import * as ts from 'typescript'
import * as path from 'path'
import { auditCapabilityMap, auditFactId, type SourceAuditExtractionPayload } from './auditObservations.js'
import {
  compareDeclarationRegions, DECLARATION_COMPLETENESS_MAX_ENTRIES,
  type AmbientClassification, type DeclarationCompletenessDimension, type DeclarationCompletenessProof,
  type DeclarationCompletenessReason, type DeclarationRegionObservation, type SourceAuditFact,
} from './auditEvidenceTypes.js'
import { assignDeclarationIdentities, legacyDeclarationId, qualifiedDeclarationId } from './declarationIdentity.js'
import { API_RELATIONSHIP_PRODUCER, API_RELATIONSHIP_METHODS, type ApiSourceObservations, type ApiSourceObservation } from './apiRelationshipEvidenceTypes.js'
import {
  type SymbolDefinition,
  type SymbolKind,
  type SymbolLocation,
  type SourceLanguage,
  type ImportBinding,
  type JSDocMetadata,
  type CommonJsExportFact,
  type FrameworkRouteFact,
} from './types.js'

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Result of extracting symbols from one source file. */
export interface ExtractionResult {
  apiRelationships?: ApiSourceObservations
  rustSyntaxFacts?: import('./types.js').RustSyntaxFact[]
  commonJsExports?: CommonJsExportFact[]
  pythonOrmFacts?: import('./types.js').PythonOrmFact[]
  frameworkRouteFacts?: import('./types.js').FrameworkRouteFact[]
  importBindings?: ImportBinding[]
  /**
   * Language-owned source-audit evidence (v1.15.0 Batch 2). Adapters attach raw
   * facts here; `extractAuditObservations` normalizes them. Optional so older
   * artifacts and third-party adapters remain valid.
   */
  sourceAudit?: import('./auditObservations.js').SourceAuditExtractionPayload
  warnings?: string[]
  language: SourceLanguage
  lineCount: number
  imports: string[]
  exports: string[]
  symbols: SymbolDefinition[]
  /** Raw module specifiers from named re-export declarations (`export { X } from "..."`). */
  reExportSpecifiers: string[]
  /** Raw module specifiers from export-all declarations (`export * from "..."`). */
  exportAllSpecifiers: string[]
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Extracts symbols, imports, and exports from the given source text.
 *
 * @param filePath    Path of the file, used only for computing relative
 *                    SymbolLocation.file values. Must be relative to repo root.
 * @param sourceText  UTF-8 content of the source file.
 */
export function extractFromSource(
  filePath: string,
  sourceText: string
): ExtractionResult {
  const language = languageOf(filePath)
  const scriptKind =
    language === 'typescript'
      ? filePath.endsWith('.tsx')
        ? ts.ScriptKind.TSX
        : ts.ScriptKind.TS
      : filePath.endsWith('.jsx')
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS

  const sourceFile = parseTypeScriptSource(filePath, sourceText, scriptKind)

  const lineCount = sourceText.split('\n').length
  // Parser recovery cannot prove an exact declaration end, so a file with
  // syntax diagnostics receives no generic end-line metadata.
  const endLineLimit = hasParseErrors(sourceFile) ? null : lineCount
  const imports: string[] = []
  const exports: string[] = []
  const symbols: SymbolDefinition[] = []
  const reExportSpecifiers: string[] = []
  const exportAllSpecifiers: string[] = []

  ts.forEachChild(sourceFile, (node) => {
    visitTopLevel(
      node,
      sourceFile,
      filePath,
      imports,
      exports,
      symbols,
      reExportSpecifiers,
      exportAllSpecifiers,
      endLineLimit
    )
  })

  const warnings: string[] = []
  const importBindings: ImportBinding[] = []
  const commonJsExports: CommonJsExportFact[] = []
  extractDocumentation(sourceFile, filePath, symbols, warnings, endLineLimit)
  const auditCollector: TsAuditCollector = { requires: [], commonJsExports: [], unsupportedExportMutation: false, unsupportedRequire: false, unsafeRequireBinding: false }
  extractModuleEvidence(sourceFile, symbols, imports, exports, importBindings, commonJsExports, warnings, auditCollector)
  const frameworkRouteFacts = extractJsFrameworkEvidence(sourceFile, filePath, symbols, importBindings, commonJsExports, endLineLimit)
  const apiRelationships = extractApiObservations(sourceFile, symbols, importBindings, frameworkRouteFacts, endLineLimit !== null)
  const bindings: AuditBinding[] = []
  const sourceAudit = buildTypeScriptAudit(sourceFile, filePath, endLineLimit === null, auditCollector, bindings)
  if (bindings.length) addAuditBindingSymbols(sourceFile, filePath, endLineLimit, symbols, sourceAudit.facts, bindings)
  return {
    apiRelationships,
    sourceAudit,
    importBindings,
    commonJsExports,
    frameworkRouteFacts,
    ...(warnings.length ? { warnings } : {}),
    language,
    lineCount,
    imports: dedup(imports),
    exports: dedup(exports),
    symbols,
    reExportSpecifiers: dedup(reExportSpecifiers),
    exportAllSpecifiers: dedup(exportAllSpecifiers),
  }
}

export function parseTypeScriptSource(filePath: string, sourceText: string, scriptKind = auditScriptKind(filePath)): ts.SourceFile {
  return ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind)
}

/** Inspect lexical bindings in the existing AST without loading, checking, or emitting a project. */
export function createSourceBindingChecker(sf: ts.SourceFile): ts.TypeChecker {
  const options: ts.CompilerOptions = {
    allowJs: true, noResolve: true, noLib: true, types: [], target: ts.ScriptTarget.Latest,
  }
  return ts.createProgram([sf.fileName], options, {
    getSourceFile: name => name === sf.fileName ? sf : undefined,
    getDefaultLibFileName: () => '',
    getCurrentDirectory: () => '',
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: name => name === sf.fileName,
    readFile: name => name === sf.fileName ? sf.text : undefined,
    writeFile: () => { throw new Error('Source binding inspection cannot emit files.') },
  }).getTypeChecker()
}

/** Extracts audit evidence without constructing ordinary symbols or graph inputs. */
export function extractDeclarationFileAudit(filePath: string, sourceText: string): ExtractionResult {
  const sourceFile = parseTypeScriptSource(filePath, sourceText, ts.ScriptKind.TS)
  const collector: TsAuditCollector = {
    requires: [], commonJsExports: [], unsupportedExportMutation: false, unsupportedRequire: false, unsafeRequireBinding: false,
  }
  return {
    language: 'typescript',
    lineCount: sourceText.split('\n').length,
    sourceAudit: buildTypeScriptAudit(sourceFile, filePath, hasParseErrors(sourceFile), collector),
    imports: [], exports: [], symbols: [], reExportSpecifiers: [], exportAllSpecifiers: [],
  }
}

function isBodylessAmbientModule(statement: ts.Statement): statement is ts.ModuleDeclaration & { name: ts.StringLiteral } {
  return ts.isModuleDeclaration(statement) && ts.isStringLiteral(statement.name) &&
    statement.name.text.length > 0 && !statement.body && statement.modifiers?.length === 1 &&
    statement.modifiers[0].kind === ts.SyntaxKind.DeclareKeyword
}

function auditScriptKind(filePath: string): ts.ScriptKind {
  if (/\.tsx$/i.test(filePath)) return ts.ScriptKind.TSX
  if (/\.jsx$/i.test(filePath)) return ts.ScriptKind.JSX
  return /\.[cm]?js$/i.test(filePath) ? ts.ScriptKind.JS : ts.ScriptKind.TS
}

/** Projects the opt-in audit profile from authenticated JS/TS text. */
export function extractVersionedAudit(filePath: string, text: string, legacy: readonly SourceAuditFact[], hash: string) {
  const sf = parseTypeScriptSource(filePath, text)
  const exact = !hasParseErrors(sf)
  const bindings = exact ? singleUseModuleStringBindings(sf) : new Map<string, ts.StringLiteral>()
  const facts: SourceAuditFact[] = []
  const legacyImports = new Map(legacy.filter(fact => fact.kind === 'import').map(fact => [
    `${fact.span.startLine}:${fact.span.startColumn}`, fact,
  ]))
  let complete = exact
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const operand = node.arguments[0]
      if (!operand || operand.getWidth(sf) === 0) {
        complete = false
      } else {
        const span = auditSpanAt(sf, filePath, node.getStart(sf), node.getEnd(), exact)
        const binding = ts.isIdentifier(operand) ? bindings.get(operand.text) : undefined
        const operandForm = ts.isStringLiteral(operand) ? 'string-literal' :
          binding && binding.end <= operand.getStart(sf) ? 'qualified-string-binding' : 'computed'
        const linked = operandForm !== 'computed' ? legacyImports.get(`${span.startLine}:${span.startColumn}`) : undefined
        facts.push({
          id: auditFactId(filePath, 'dynamic-import-expression', span.startLine, span.startColumn, 0),
          kind: 'dynamic-import-expression', extractionMethod: 'typescript-ast', span,
          operandForm, operandSpan: auditSpanAt(sf, filePath, operand.getStart(sf), operand.getEnd(), exact),
          ...(linked ? { literalImportFactId: linked.id } : {}),
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  const statements = sf.statements.filter(statement => !ts.isEmptyStatement(statement))
  const witnesses = legacy.filter(fact => fact.kind === 'declaration' && fact.declarationKind === 'ambient-module')
  const ambientCandidate = /\.d\.ts$/i.test(filePath) ||
    statements.some(statement => ts.isModuleDeclaration(statement) && ts.isStringLiteral(statement.name))
  let ambientClassification: AmbientClassification | undefined
  if (ambientCandidate && auditScriptKind(filePath) === ts.ScriptKind.TS) {
    const proven = exact && !ts.isExternalModule(sf) && statements.length > 0 && statements.every(isBodylessAmbientModule)
    if (proven) {
      for (const statement of statements) {
        if (!isBodylessAmbientModule(statement)) continue
        const span = auditSpanAt(sf, filePath, statement.getStart(sf), statement.end, true)
        if (witnesses.some(fact => fact.span.startLine === span.startLine && fact.span.startColumn === span.startColumn)) continue
        const fact: SourceAuditFact = {
          id: auditFactId(filePath, 'declaration', span.startLine, span.startColumn, 0),
          kind: 'declaration', declarationKind: 'ambient-module',
          extractionMethod: 'typescript-ast', name: statement.name.text, span,
        }
        witnesses.push(fact)
        facts.push(fact)
      }
    }
    const executable = statements.some(statement => ts.isExpressionStatement(statement) ||
      ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => declaration.initializer !== undefined))
    ambientClassification = {
      profile: 'typescript-ambient-stub-v1', scope: 'entire-file', contentSha256: hash,
      outcome: proven ? 'proven-ambient-only' : exact && executable ? 'not-ambient-only' : 'undetermined',
      reasonCode: proven ? null : !exact ? 'PARSE_UNCERTAINTY' : executable ? 'EXECUTABLE_SYNTAX_PRESENT' : 'UNSUPPORTED_AMBIENT_PROFILE',
      witnessFactIds: proven ? witnesses.map(witness => witness.id) : [],
    }
  }
  return { facts, complete, ambientClassification }
}

/** Reuses this analyzer's parsed AST. No source IO, runtime execution or type checker. */
function extractApiObservations(sf: ts.SourceFile, symbols: SymbolDefinition[], bindings: ImportBinding[], routes: FrameworkRouteFact[], parsed: boolean): ApiSourceObservations {
  if (!parsed) return { revision: API_RELATIONSHIP_PRODUCER, crossLayerRevision: 'cross-layer-v1', status: 'failed', observations: [] }
  const observations: ApiSourceObservation[] = []
  const declarations = new Map<string, number>()
  const unsafe = new Set<string>()
  const declare = (name: string) => declarations.set(name, (declarations.get(name) ?? 0) + 1)
  const scan = (n: ts.Node): void => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) declare(n.name.text)
    if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) && n.name) declare(n.name.text)
    if (ts.isTypeParameterDeclaration(n)) declare(n.name.text)
    if (ts.isImportSpecifier(n) || ts.isNamespaceImport(n) || ts.isImportClause(n) && n.name) declare(n.name!.text)
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(n.left)) unsafe.add(n.left.text)
    const globalFetch = (node: ts.Node): boolean => ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && ['globalThis', 'window', 'global', 'self'].includes(node.expression.text) && node.name.text === 'fetch' || ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && ['globalThis', 'window', 'global', 'self'].includes(node.expression.text) && !!node.argumentExpression && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === 'fetch'
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && globalFetch(n.left) || ts.isDeleteExpression(n) && globalFetch(n.expression)) unsafe.add('fetch')
    ts.forEachChild(n, scan)
  }
  scan(sf)
  const literal = (n: ts.Node | undefined): string | null => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.length <= 1024 ? n.text : null
  const owner = (n: ts.Node): SymbolDefinition | undefined => {
    let current: ts.Node | undefined = n.parent
    while (current && current !== sf) {
      const named = (ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current) || ts.isVariableDeclaration(current)) && current.name && ts.isIdentifier(current.name) ? current.name.text : null
      if (named) {
        const line = sf.getLineAndCharacterOfPosition(current.getStart(sf)).line + 1
        const found = symbols.filter(s => s.name === named && s.location.line === line)
        if (found.length === 1) return found[0]
      }
      current = current.parent
    }
    return undefined
  }
  const add = (n: ts.Node, partial: Pick<ApiSourceObservation, 'kind' | 'name' | 'method' | 'path' | 'reason'>) => {
    const pos = sf.getLineAndCharacterOfPosition(n.getStart(sf))
    const containing = owner(n)
    observations.push({ ...partial, line: pos.line + 1, column: pos.character, endLine: sf.getLineAndCharacterOfPosition(n.end - 1).line + 1, ownerName: containing?.name ?? null, ownerLine: containing?.location.line ?? null })
  }
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n) && ['onClick', 'onSubmit'].includes(n.name.getText(sf))) {
      const expression = n.initializer && ts.isJsxExpression(n.initializer) ? n.initializer.expression : undefined
      const name = expression && ts.isIdentifier(expression) ? expression.text : null
      add(n, { kind: 'ui-event', name, method: null, path: n.name.getText(sf), reason: name && declarations.get(name) === 1 && !unsafe.has(name) ? null : 'unresolved-ui-handler' })
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)) {
      const name = n.expression.expression.text
      if (bindings.some(b => b.localName === name && b.sourceSpecifier === 'next/server') && declarations.get(name) === 1 && !unsafe.has(name)) add(n, { kind: 'framework-reference', name, method: null, path: null, reason: null })
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text
      if (name === 'fetch') {
        let reason: string | null = declarations.has('fetch') || unsafe.has('fetch') ? 'shadowed-or-mutated-fetch' : null
        let method: ApiSourceObservation['method'] = 'GET'
        const url = literal(n.arguments[0])
        const options = n.arguments[1]
        if (n.arguments.length > 2) reason = 'unsupported-fetch-arguments'
        if (options) {
          if (!ts.isObjectLiteralExpression(options) || options.properties.some(p => !ts.isPropertyAssignment(p) || p.name && !ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name))) { method = null; reason = 'dynamic-fetch-options' }
          else {
            const methods = options.properties.filter(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'method')
            if (methods.length > 1) { method = null; reason = 'duplicate-fetch-method' }
            else if (methods.length === 1 && ts.isPropertyAssignment(methods[0])) {
              const raw = literal(methods[0].initializer)?.toUpperCase()
              method = API_RELATIONSHIP_METHODS.find(m => m === raw) ?? null
              if (!method) reason = 'dynamic-or-unsupported-method'
            }
          }
        }
        add(n, { kind: 'request', name, method, path: url, reason: reason ?? (url === null ? 'dynamic-url' : null) })
      } else if (bindings.some(b => b.localName === name) || symbols.some(s => s.name === name)) {
        add(n, { kind: 'call', name, method: null, path: null, reason: declarations.get(name) === 1 && !unsafe.has(name) ? null : 'ambiguous-or-mutated-binding' })
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['get', 'post', 'put', 'patch', 'delete'].includes(n.expression.name.text)) {
      const p = sf.getLineAndCharacterOfPosition(n.getStart(sf))
      const receiver = ts.isIdentifier(n.expression.expression) ? n.expression.expression.text : null
      const authenticated = receiver !== null && routes.some(r => r.framework === 'express' && r.kind === 'router' && r.status === 'static' && r.name === receiver)
      if (authenticated && !routes.some(r => r.kind === 'route' && r.framework === 'express' && r.line === p.line + 1 && r.column === p.character)) add(n, { kind: 'unsupported-route', name: n.expression.name.text, method: null, path: literal(n.arguments[0]), reason: 'unsupported-express-registration-syntax' })
      if (!authenticated && n.arguments.length >= 2 && literal(n.arguments[0])?.startsWith('/')) add(n, { kind: 'unsupported-route', name: n.expression.name.text, method: null, path: literal(n.arguments[0]), reason: 'unsupported-router-profile' })
    }
    if (ts.isTypeReferenceNode(n)) {
      const name = ts.isIdentifier(n.typeName) ? n.typeName.text : null
      add(n, { kind: 'type-reference', name, method: null, path: null, reason: name && declarations.get(name) === 1 ? null : 'missing-or-unsupported-declaration-identity' })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { revision: API_RELATIONSHIP_PRODUCER, crossLayerRevision: 'cross-layer-v1', status: 'complete', observations }
}

// ---------------------------------------------------------------------------
// AST visitors
// ---------------------------------------------------------------------------

function visitTopLevel(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  filePath: string,
  imports: string[],
  exports: string[],
  symbols: SymbolDefinition[],
  reExportSpecifiers: string[],
  exportAllSpecifiers: string[],
  endLineLimit: number | null
): void {
  // Import declarations
  if (ts.isImportDeclaration(node)) {
    const specifier = (node.moduleSpecifier as ts.StringLiteral).text
    imports.push(specifier)
    return
  }

  // Export declarations:
  //   export { Foo } from './foo'    → named re-export
  //   export * from './foo'          → export-all
  //   export { Foo }                 → local re-export (no specifier — not a dep edge)
  if (ts.isExportDeclaration(node)) {
    const specifier = node.moduleSpecifier
      ? (node.moduleSpecifier as ts.StringLiteral).text
      : null

    if (node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) {
        exports.push(el.name.text)
      }
      if (specifier) reExportSpecifiers.push(specifier)
    } else if (!node.exportClause && specifier) {
      // export * from '...'
      exportAllSpecifiers.push(specifier)
    }
    return
  }

  // Function declarations
  if (ts.isFunctionDeclaration(node) && node.name) {
    const name = node.name.text
    const exp = hasExportKeyword(node)
    if (exp) exports.push(name)
    symbols.push({
      name,
      kind: 'function',
      location: locationOf(node, sourceFile, filePath, endLineLimit),
      exported: exp,
      signature: briefSignature(node, sourceFile),
    })
    return
  }

  // Class declarations
  if (ts.isClassDeclaration(node) && node.name) {
    const name = node.name.text
    const exp = hasExportKeyword(node)
    if (exp) exports.push(name)
    symbols.push({
      name,
      kind: 'class',
      location: locationOf(node, sourceFile, filePath, endLineLimit),
      exported: exp,
      signature: briefSignature(node, sourceFile),
    })
    return
  }

  // Interface declarations
  if (ts.isInterfaceDeclaration(node)) {
    const name = node.name.text
    const exp = hasExportKeyword(node)
    if (exp) exports.push(name)
    symbols.push({
      name,
      kind: 'interface',
      location: locationOf(node, sourceFile, filePath, endLineLimit),
      exported: exp,
      signature: briefSignature(node, sourceFile),
    })
    return
  }

  // Type alias declarations
  if (ts.isTypeAliasDeclaration(node)) {
    const name = node.name.text
    const exp = hasExportKeyword(node)
    if (exp) exports.push(name)
    symbols.push({
      name,
      kind: 'type',
      location: locationOf(node, sourceFile, filePath, endLineLimit),
      exported: exp,
      signature: briefSignature(node, sourceFile),
    })
    return
  }

  // Enum declarations
  if (ts.isEnumDeclaration(node)) {
    const name = node.name.text
    const exp = hasExportKeyword(node)
    if (exp) exports.push(name)
    symbols.push({
      name,
      kind: 'enum',
      location: locationOf(node, sourceFile, filePath, endLineLimit),
      exported: exp,
      signature: briefSignature(node, sourceFile),
    })
    return
  }

  // Variable statements: const foo = ..., let bar = ..., var baz = ...
  if (ts.isVariableStatement(node)) {
    const exp = hasExportKeyword(node)
    const isConst = !!(node.declarationList.flags & ts.NodeFlags.Const)
    const kind: SymbolKind = isConst ? 'const' : 'variable'

    for (const decl of node.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) {
        const name = decl.name.text
        if (exp) exports.push(name)
        symbols.push({
          name,
          kind,
          location: locationOf(decl, sourceFile, filePath, endLineLimit),
          exported: exp,
          signature: briefSignature(node, sourceFile),
        })
      }
    }
    return
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Returns true if the node has an `export` keyword in its modifiers.
 * Works for TypeScript 4.8+ and 5.x by directly inspecting the modifiers array.
 */
function hasExportKeyword(node: ts.Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false
}

/**
 * Returns a SymbolLocation for the given node.
 * Line is 1-based; file is the provided filePath.
 *
 * `endLine` is the 1-based inclusive line of the node's last character, taken
 * from the parser's declaration end offset (exclusive, so `end - 1` is the last
 * character). It is omitted when `endLineLimit` is null (the file has parse
 * diagnostics) or the range is not a valid span within `endLineLimit` lines.
 */
function locationOf(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  filePath: string,
  endLineLimit: number | null
): SymbolLocation {
  const start = node.getStart(sourceFile)
  const { line } = sourceFile.getLineAndCharacterOfPosition(start)
  const location: SymbolLocation = { file: filePath, line: line + 1 }

  const end = node.getEnd()
  if (endLineLimit !== null && end > start) {
    const { line: lastLine } = sourceFile.getLineAndCharacterOfPosition(end - 1)
    const endLine = lastLine + 1
    if (
      Number.isInteger(endLine) &&
      endLine >= location.line &&
      endLine <= endLineLimit
    ) {
      location.endLine = endLine
    }
  }
  return location
}

/**
 * True when the parser reported syntax diagnostics for the file.
 * `parseDiagnostics` is not part of the public `ts.SourceFile` typings, so it
 * is read defensively; an unreadable value counts as untrusted.
 */
export function hasParseErrors(sourceFile: ts.SourceFile): boolean {
  const diagnostics = (sourceFile as { parseDiagnostics?: readonly unknown[] })
    .parseDiagnostics
  return !Array.isArray(diagnostics) || diagnostics.length > 0
}

/**
 * Returns the first line of the node's source text, trimmed and capped at 120
 * characters. Intended as a compact, human-readable signature for the index.
 */
function briefSignature(node: ts.Node, sourceFile: ts.SourceFile): string {
  const text = node.getText(sourceFile)
  const firstLine = text.split('\n')[0].trim()
  return firstLine.length > 120 ? firstLine.slice(0, 117) + '...' : firstLine
}

/**
 * Determines the source language from the file extension.
 */
function languageOf(filePath: string): SourceLanguage {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') return 'typescript'
  return 'javascript'
}

/**
 * Deduplicates a string array, preserving first-occurrence order.
 */
function dedup(arr: string[]): string[] {
  return [...new Set(arr)]
}

function extractDocumentation(sf: ts.SourceFile, file: string, symbols: SymbolDefinition[], warnings: string[], endLimit: number | null): void {
  const supported = new Set(['param', 'returns', 'return', 'type', 'typedef', 'property', 'template', 'deprecated'])
  const seen = new Set<ts.JSDocTag>()
  function metadata(tags: readonly ts.JSDocTag[]): JSDocMetadata[] {
    const entries: JSDocMetadata[] = []
    function add(tag: ts.JSDocTag): void {
      if (seen.has(tag)) return
      seen.add(tag)
      const name = tag.tagName.text
      const typed = tag as ts.JSDocTag & { name?: ts.Node; typeExpression?: ts.Node; typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> }
      let status: JSDocMetadata['status'] = supported.has(name) ? 'syntax-only' : 'unsupported'
      const cap = (s: string | undefined, limit: number) => {
        if (s && s.length > limit) { status = 'partial'; return s.slice(0, limit) }
        return s
      }
      const typeNode = typed.typeExpression
      let type = typeNode && ts.isJSDocTypeExpression(typeNode) ? typeNode.type.getText(sf) : undefined
      if (typeNode && ts.isJSDocTypeLiteral(typeNode) && typed.name) {
        // The compiler replaces an Object typedef's type expression with a
        // JSDocTypeLiteral containing properties. Reparse only its AST-proven
        // header to retain the original documented spelling and array form.
        const header = '/** ' + sf.text.slice(tag.getStart(sf), typed.name.end) + ' */'
        const isolated = ts.createSourceFile('documentation.js', header, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
        const original = ts.getJSDocTags(isolated.endOfFileToken)[0] as ts.JSDocTypedefTag | undefined
        if (original?.typeExpression && ts.isJSDocTypeExpression(original.typeExpression)) type = original.typeExpression.type.getText(isolated)
      }
      if (typeNode && !type?.trim()) status = 'unsupported'
      if (endLimit === null) status = 'partial'
      const comment = typeof tag.comment === 'string' ? tag.comment : tag.comment?.map(p => p.text).join('')
      const parameterName = cap(typed.name?.getText(sf) ?? typed.typeParameters?.map(p => p.name.text).join(', '), 128)
      const typeExpression = cap(type, 512)
      const textSummary = cap(comment?.trim(), 160)
      if (['param', 'property', 'typedef'].includes(name) && !parameterName) status = 'unsupported'
      const entry: JSDocMetadata = {
        tagName: cap(name, 128)!,
        ...(parameterName ? { parameterName } : {}),
        ...(typeExpression ? { typeExpression } : {}),
        ...(textSummary ? { textSummary } : {}),
        startLine: sf.getLineAndCharacterOfPosition(tag.getStart(sf)).line + 1,
        endLine: sf.getLineAndCharacterOfPosition(Math.max(tag.pos, tag.end - 1)).line + 1,
        status,
      }
      entries.push(entry)
      if (typeNode && ts.isJSDocTypeLiteral(typeNode)) {
        for (const property of typeNode.jsDocPropertyTags ?? []) add(property)
      }
    }
    tags.forEach(add)
    if (entries.length > 24) {
      entries.length = 24
      entries[23].status = 'partial'
      warnings.push('JSDoc entry limit (24) reached; documentation is partial.')
    }
    for (const e of entries) if (e.status !== 'syntax-only') warnings.push(`JSDoc @${e.tagName} at line ${e.startLine}: ${e.status}.`)
    return entries
  }
  for (const statement of [...sf.statements, sf.endOfFileToken]) {
    const tags = ts.getJSDocTags(statement)
    if (!tags.length) continue
    const docs = metadata(tags)
    const line = sf.getLineAndCharacterOfPosition(statement.getStart(sf)).line + 1
    const targets = ts.isVariableStatement(statement)
      ? symbols.filter(s => statement.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === s.name && s.location.line === sf.getLineAndCharacterOfPosition(d.getStart(sf)).line + 1))
      : symbols.filter(s => s.location.line === line)
    for (const target of targets) target.declarationMetadata = { ...target.declarationMetadata, jsdoc: docs }
    for (const tag of tags) {
      if (!ts.isJSDocTypedefTag(tag) || !tag.fullName || !ts.isIdentifier(tag.fullName)) continue
      // The AST name and span establish a documentation declaration, not a runtime binding.
      const name = tag.fullName.text
      if (name.length > 128 || endLimit === null) { warnings.push('Unsupported or truncated JSDoc typedef declaration.'); continue }
      symbols.push({ name, kind: 'type', exported: false,
        // Documentation declarations occupy a distinct identity scope so a
        // same-named value keeps its pre-existing legacy or qualified identity.
        ownerKey: 'jsdoc/typedef',
        location: locationOf(tag, sf, file, endLimit), signature: tag.getText(sf).slice(0, 120),
        declarationMetadata: { jsdoc: docs },
      })
    }
  }
}

/** Conservative file-wide rejection of shadowed or reassigned Node globals. */
/** Compiler syntax only. File-wide rejection deliberately favors missing evidence over false ownership. */
function extractJsFrameworkEvidence(sf: ts.SourceFile, file: string, symbols: SymbolDefinition[], bindings: ImportBinding[], commonJsExports: CommonJsExportFact[], endLimit: number | null): FrameworkRouteFact[] {
  const facts: FrameworkRouteFact[] = []
  if (endLimit === null) return facts
  const declarations = new Map<string, number>()
  const unsafe = new Set<string>()
  const aliases: Array<[string, string]> = []
  const root = (n: ts.Node): string | undefined => ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) ? root(n.expression) : undefined
  const names = (n: ts.BindingName): string[] => ts.isIdentifier(n) ? [n.text] : n.elements.flatMap(e => ts.isOmittedExpression(e) ? [] : names(e.name))
  const declare = (name: string) => declarations.set(name, (declarations.get(name) ?? 0) + 1)
  const scan = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && ['Object', 'Reflect'].includes(n.expression.expression.text) && ['assign', 'defineProperty', 'defineProperties', 'set', 'deleteProperty', 'setPrototypeOf'].includes(n.expression.name.text) && n.arguments[0]) {
      const name = root(n.arguments[0]); if (name) unsafe.add(name)
    }
    if (ts.isVariableDeclaration(n) || ts.isParameter(n)) names(n.name).forEach(declare)
    if ((ts.isClassDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name) declare(n.name.text)
    if (ts.isImportClause(n) && n.name) declare(n.name.text)
    if (ts.isImportSpecifier(n) || ts.isNamespaceImport(n)) declare(n.name.text)
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && ts.isIdentifier(n.initializer)) aliases.push([n.name.text, n.initializer.text])
    if (ts.isVariableDeclaration(n) && !(ts.isVariableDeclarationList(n.parent) && n.parent.flags & ts.NodeFlags.Const)) names(n.name).forEach(x => unsafe.add(x))
    let written: ts.Node | undefined
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      written = n.left
      if (ts.isIdentifier(n.left) && ts.isIdentifier(n.right)) aliases.push([n.left.text, n.right.text])
    }
    if ((ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) written = n.operand
    if (ts.isDeleteExpression(n)) written = n.expression
    if (written) {
      const name = root(written)
      if (name) unsafe.add(name)
      else {
        const invalidate = (node: ts.Node): void => { if (ts.isIdentifier(node)) unsafe.add(node.text); ts.forEachChild(node, invalidate) }
        invalidate(written)
      }
    }
    ts.forEachChild(n, scan)
  }
  scan(sf)
  for (const [name, count] of declarations) if (count !== 1) unsafe.add(name)
  // A write through an alias invalidates both ends of the observed alias chain.
  for (let i = 0; i <= aliases.length; i++) for (const [a, b] of aliases) if (unsafe.has(a) || unsafe.has(b)) { unsafe.add(a); unsafe.add(b) }
  const safe = (name: string) => !unsafe.has(name) && declarations.get(name) === 1
  const callable = new Map<string, number>()
  for (const n of sf.statements) {
    if (ts.isFunctionDeclaration(n) && n.name && n.body && safe(n.name.text)) callable.set(n.name.text, sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)
    if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name) && safe(d.name.text) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) callable.set(d.name.text, sf.getLineAndCharacterOfPosition(d.getStart(sf)).line + 1)
  }
  const literal = (n: ts.Node | undefined): string | undefined => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.length <= 1024 ? n.text : undefined
  const position = (n: ts.Node) => { const p = sf.getLineAndCharacterOfPosition(n.getStart(sf)); return { line: p.line + 1, column: p.character, endLine: sf.getLineAndCharacterOfPosition(n.end - 1).line + 1 } }
  const typedImports = new Set<string>()
  for (const n of sf.statements) if (ts.isImportDeclaration(n)) {
    const c = n.importClause
    if (c?.isTypeOnly) { if (c.name) typedImports.add(c.name.text); if (c.namedBindings && ts.isNamedImports(c.namedBindings)) c.namedBindings.elements.forEach(e => typedImports.add(e.name.text)) }
    if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) c.namedBindings.elements.filter(e => e.isTypeOnly).forEach(e => typedImports.add(e.name.text))
  }
  const origins = new Map<string, string>()
  const nest = new Map<string, string>()
  const recognizedNest = new Set(['Controller', 'Get', 'Post', 'Put', 'Patch', 'Delete', 'Options', 'Head', 'All', 'UseGuards', 'UseInterceptors', 'UsePipes', 'UseFilters', 'Inject', 'Injectable', 'SetMetadata', 'HttpCode', 'Header', 'Redirect', 'Version'])
  for (const b of bindings) {
    if (!safe(b.localName) || typedImports.has(b.localName) || b.resolutionStatus === 'unresolved') continue
    if (b.sourceSpecifier === 'express') {
      if (b.importedName === 'default' && b.syntaxKind === 'esm' || b.importedName === '*' && b.syntaxKind === 'commonjs') origins.set(b.localName, 'express')
      if (b.importedName === 'Router') origins.set(b.localName, 'Router')
    }
    if (b.sourceSpecifier === '@nestjs/common' && b.syntaxKind === 'esm' && recognizedNest.has(b.importedName)) nest.set(b.localName, b.importedName)
  }
  for (const statement of sf.statements) if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) for (const d of statement.declarationList.declarations) {
    if (!ts.isIdentifier(d.name) || !d.initializer || !safe(d.name.text)) continue
    const init = d.initializer
    if (ts.isIdentifier(init) && safe(init.text) && origins.has(init.text)) origins.set(d.name.text, origins.get(init.text)!)
    if (ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression) && origins.get(init.expression.text) === 'express' && init.name.text === 'Router') origins.set(d.name.text, 'Router')
    if (ts.isCallExpression(init) && init.arguments.length === 0) {
      const callee = init.expression
      const origin = ts.isIdentifier(callee) ? origins.get(callee.text) : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && origins.get(callee.expression.text) === 'express' && callee.name.text === 'Router' ? 'Router' : undefined
      if (origin === 'express' || origin === 'Router') {
        origins.set(d.name.text, 'receiver')
        facts.push({ framework: 'express', kind: 'router', name: d.name.text, ...position(d), status: 'static', prefix: '', provenance: 'express' })
      }
    }
    if (ts.isIdentifier(init) && origins.get(init.text) === 'receiver') facts.push({ framework: 'express', kind: 'router', name: d.name.text, target: init.text, ...position(d), status: 'static', prefix: '', provenance: 'express' })
  }
  const exportFact = (name: string, target: string, n: ts.Node) => {
    if (safe(target)) facts.push({ kind: 'export', name, target, ...position(n), status: 'static', ...(callable.has(target) ? { handlerLine: callable.get(target) } : {}), provenance: 'esm' })
  }
  for (const fact of commonJsExports) if (fact.resolutionStatus === 'resolved-local' && fact.bindingName && safe(fact.bindingName)) facts.push({ kind: 'export', name: fact.exportedName ?? '*', target: fact.bindingName, line: fact.startLine, column: 0, status: 'static', ...(callable.has(fact.bindingName) ? { handlerLine: callable.get(fact.bindingName) } : {}), provenance: 'commonjs' })
  for (const n of sf.statements) {
    if (ts.isExportDeclaration(n) && !n.isTypeOnly && !n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause)) for (const e of n.exportClause.elements) if (!e.isTypeOnly) exportFact(e.name.text, e.propertyName?.text ?? e.name.text, e)
    if (ts.isExportAssignment(n) && !n.isExportEquals && ts.isIdentifier(n.expression)) exportFact('default', n.expression.text, n)
    if (hasExportKeyword(n)) {
      const isDefault = ts.canHaveModifiers(n) && ts.getModifiers(n)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)
      if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) exportFact(isDefault ? 'default' : n.name.text, n.name.text, n)
      if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) exportFact(d.name.text, d.name.text, d)
    }
  }
  const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all'])
  const syntax = (args: readonly ts.Expression[]): string[] => args.slice(0, 16).map(a => a.getText(sf).slice(0, 160))
  for (const statement of sf.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue
    const call = statement.expression
    if (!ts.isPropertyAccessExpression(call.expression) || !ts.isIdentifier(call.expression.expression)) continue
    const receiver = call.expression.expression.text
    if (!safe(receiver) || origins.get(receiver) !== 'receiver') continue
    const method = call.expression.name.text
    if (methods.has(method) && call.arguments.length >= 2) {
      const path = literal(call.arguments[0])
      const handler = call.arguments.at(-1)
      const name = handler && ts.isIdentifier(handler) && safe(handler.text) ? handler.text : undefined
      const local = name && callable.has(name) ? symbols.filter(s => s.name === name && !s.ownerKey && s.location.line === callable.get(name)) : []
      const imported = name ? bindings.filter(b => b.localName === name && !typedImports.has(name) && b.resolutionStatus !== 'unresolved') : []
      facts.push({ framework: 'express', kind: 'route', name: receiver, ...position(call), status: path === undefined ? 'unresolved' : 'static', ...(path !== undefined ? { path } : {}), method: method.toUpperCase(), ...(name && (local.length === 1 || imported.length === 1) ? { handlerName: name, ...(local.length === 1 ? { handlerLine: local[0].location.line } : {}) } : {}), syntax: syntax(call.arguments.slice(1)), provenance: 'express', warnings: path === undefined ? ['Dynamic or unsupported route path.'] : [] })
    } else if (method === 'use') {
      const prefix = literal(call.arguments[0])
      const target = call.arguments[1]
      const name = call.arguments.length === 2 && target && ts.isIdentifier(target) && safe(target.text) ? target.text : undefined
      facts.push({ framework: 'express', kind: 'mount', name: receiver, ...position(call), status: prefix !== undefined && name !== undefined ? 'static' : 'unresolved', ...(prefix !== undefined ? { prefix } : {}), ...(name ? { target: name } : {}), provenance: 'express', warnings: prefix === undefined || !name ? ['Dynamic or unsupported mount.'] : [] })
    }
  }
  const decorators = (n: ts.Node) => ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []
  const decoratorInfo = (d: ts.Decorator) => {
    const call = ts.isCallExpression(d.expression) ? d.expression : undefined
    const expr = call?.expression ?? d.expression
    const name = ts.isIdentifier(expr) ? nest.get(expr.text) : undefined
    return { name, call, path: call && call.arguments.length === 0 ? '' : call && call.arguments.length === 1 ? literal(call.arguments[0]) : undefined }
  }
  const metadata = (n: ts.Node): import('./types.js').DecoratorMetadata[] => decorators(n).slice(0, 24).map(d => {
    const info = decoratorInfo(d)
    return { path: info.name ? `@nestjs/common.${info.name}` : d.expression.getText(sf).slice(0, 128), expressionKind: info.call ? 'call' : 'name', startLine: position(d).line, endLine: position(d).endLine, argumentShape: !info.call || info.call.arguments.length === 0 ? 'none' : info.path !== undefined ? 'literal' : 'dynamic', ...(info.path !== undefined && info.call?.arguments.length ? { literalArguments: [{ positionalIndex: 0, value: info.path }] } : {}) }
  })
  for (const cls of sf.statements) {
    if (!ts.isClassDeclaration(cls) || !cls.name || !safe(cls.name.text)) continue
    const controllers = decorators(cls).filter(d => decoratorInfo(d).name === 'Controller')
    if (controllers.length !== 1) continue
    const controller = decoratorInfo(controllers[0])
    const prefix = controller.path
    const classSymbol = symbols.find(s => s.kind === 'class' && s.name === cls.name!.text && s.location.line === position(cls).line)
    if (!classSymbol) continue
    classSymbol.declarationMetadata = { ...classSymbol.declarationMetadata, decorators: metadata(cls) }
    const classPosition = position(cls)
    const ownerKey = `class:${cls.name.text}@${classPosition.line}:${classPosition.column}`
    facts.push({ framework: 'nestjs', kind: 'controller', name: cls.name.text, ...classPosition, status: prefix !== undefined ? 'static' : 'unresolved', ...(prefix !== undefined ? { prefix } : {}), provenance: '@nestjs/common', syntax: decorators(cls).slice(0, 16).map(d => d.getText(sf).slice(0, 160)) })
    for (const member of cls.members) {
      if (!ts.isMethodDeclaration(member) || !member.body || !ts.isIdentifier(member.name)) continue
      const implementations = cls.members.filter(m => ts.isMethodDeclaration(m) && m.body && ts.isIdentifier(m.name) && m.name.text === member.name.getText(sf))
      if (implementations.length !== 1) continue
      const supported = decorators(member).filter(d => methods.has((decoratorInfo(d).name ?? '').toLowerCase()))
      if (!supported.length) continue
      const location = locationOf(member, sf, file, endLimit)
      const headerStart = ts.getModifiers(member)?.[0]?.getStart(sf) ?? member.name.getStart(sf)
      const signature = sf.text.slice(headerStart, member.body.getStart(sf)).trim().replace(/\s+/g, ' ').slice(0, 120)
      symbols.push({ name: member.name.text, kind: 'method', ownerKey, qualifiedName: `${cls.name.text}.${member.name.text}`, location, exported: false, signature, declarationMetadata: { decorators: metadata(member) } })
      for (const d of supported) {
        const info = decoratorInfo(d)
        facts.push({ framework: 'nestjs', kind: 'route', name: cls.name.text, ownerKey, ...position(d), status: prefix !== undefined && info.path !== undefined ? 'static' : 'unresolved', ...(prefix !== undefined ? { prefix } : {}), ...(info.path !== undefined ? { path: info.path } : {}), method: info.name!.toUpperCase(), handlerName: member.name.text, handlerLine: location.line, provenance: '@nestjs/common', syntax: [...decorators(cls), ...decorators(member)].slice(0, 16).map(dec => dec.getText(sf).slice(0, 160)), warnings: prefix === undefined || info.path === undefined ? ['Dynamic controller prefix or method path.'] : [] })
      }
    }
  }
  return facts
}

function commonJsReceiverOwner(identifier: ts.Identifier, checker: ts.TypeChecker, sf: ts.SourceFile): 'local' | 'receiver' | 'ambiguous' {
  for (let node: ts.Node = identifier; node !== sf; node = node.parent) {
    if (ts.isWithStatement(node.parent) && node.parent.statement === node) return 'ambiguous'
  }
  // Resolve the lexical name, not the synthetic JS property symbol the checker
  // may expose for identifiers used in CommonJS or expando property assignments.
  const symbol = checker.resolveName(identifier.text, identifier, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false)
  if (!symbol) return 'receiver'
  const declaration = symbol.declarations?.[0]
  if (!declaration || symbol.declarations?.length !== 1) return 'ambiguous'
  if (declaration === sf || ts.isIdentifier(declaration)) return 'receiver'
  if (declaration.getSourceFile() !== sf || ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient ||
      ts.isTypeOnlyImportDeclaration(declaration)) return 'ambiguous'
  // A script's wrapper-level var or function may share/rebind the injected
  // CommonJS parameter. A lexical block or an inner function has its own owner.
  if (!ts.isExternalModule(sf) && (symbol.flags & ts.SymbolFlags.FunctionScopedVariable || ts.isFunctionDeclaration(declaration)) &&
      !ts.isParameter(declaration)) {
    let scope = declaration.parent
    while (scope !== sf && !ts.isFunctionLike(scope) && !ts.isModuleBlock(scope) && !ts.isClassStaticBlockDeclaration(scope)) scope = scope.parent
    if (scope === sf) return 'ambiguous'
  }
  return 'local'
}

function extractModuleEvidence(sf: ts.SourceFile, symbols: SymbolDefinition[], imports: string[], exports: string[], bindings: ImportBinding[], facts: CommonJsExportFact[], warnings: string[], audit?: TsAuditCollector): void {
  const shadowed = new Set<string>()
  const mutated = new Set<string>()
  let unsupportedExportMutation = false
  let wholeModuleAssignments = 0
  let checker: ts.TypeChecker | undefined
  const receiverName = (node: ts.Node, name: 'exports' | 'module'): boolean => {
    if (!ts.isIdentifier(node) || node.text !== name) return false
    const owner = commonJsReceiverOwner(node, checker ??= createSourceBindingChecker(sf), sf)
    if (owner === 'ambiguous') unsupportedExportMutation = true
    return owner !== 'local'
  }
  const isModule = (n: ts.Node): boolean => ts.isPropertyAccessExpression(n) && n.name.text === 'exports' && receiverName(n.expression, 'module')
  const exportReceiver = (n: ts.Node): boolean => receiverName(n, 'exports') || isModule(n)
  const exportRoot = (n: ts.Node): boolean => exportReceiver(n) || (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && exportRoot(n.expression)
  const moduleMarker = (node: ts.CallExpression): boolean => {
    const callee = node.expression
    const [target, name, descriptor] = node.arguments
    const first = sf.statements[0]
    const markerIndex = first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) &&
      first.expression.text === 'use strict' ? 1 : 0
    if (sf.statements[markerIndex] !== node.parent) return false
    if (!ts.isExpressionStatement(node.parent) || !ts.isSourceFile(node.parent.parent) ||
        !ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) ||
        callee.expression.text !== 'Object' || callee.name.text !== 'defineProperty' ||
        node.arguments.length !== 3 || !receiverName(target, 'exports') ||
        !ts.isStringLiteral(name) || name.text !== '__esModule' ||
        !ts.isObjectLiteralExpression(descriptor) || descriptor.properties.length !== 1) return false
    const value = descriptor.properties[0]
    return ts.isPropertyAssignment(value) && ts.isIdentifier(value.name) && value.name.text === 'value' &&
      value.initializer.kind === ts.SyntaxKind.TrueKeyword &&
      !(checker ??= createSourceBindingChecker(sf)).resolveName('Object', callee.expression, ts.SymbolFlags.Value, false)
  }
  const bindNames = (n: ts.BindingName): string[] => ts.isIdentifier(n) ? [n.text] : n.elements.flatMap(e => ts.isOmittedExpression(e) ? [] : bindNames(e.name))
  function scan(n: ts.Node): void {
    if (ts.isElementAccessExpression(n) && exportRoot(n.expression)) unsupportedExportMutation = true
    if (ts.isDeleteExpression(n) && exportRoot(n.expression)) unsupportedExportMutation = true
    if (ts.isVariableDeclaration(n) && n.initializer && exportReceiver(n.initializer)) unsupportedExportMutation = true
    if (ts.isCallExpression(n) && n.arguments.some(exportReceiver) && !moduleMarker(n)) unsupportedExportMutation = true
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && exportReceiver(n.right)) unsupportedExportMutation = true
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && n.operatorToken.kind !== ts.SyntaxKind.EqualsToken && exportRoot(n.left)) unsupportedExportMutation = true
    if ((ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) && exportRoot(n.operand)) unsupportedExportMutation = true
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) bindNames(n.name).forEach(x => shadowed.add(x))
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) shadowed.add(n.name.text)
    if (ts.isImportClause(n) && n.name) shadowed.add(n.name.text)
    if (ts.isImportSpecifier(n) || ts.isNamespaceImport(n)) shadowed.add(n.name.text)
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(n.left)) {
      mutated.add(n.left.text)
      if (receiverName(n.left, 'exports') || receiverName(n.left, 'module')) unsupportedExportMutation = true
    }
    if ((ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) && ts.isIdentifier(n.operand)) {
      mutated.add(n.operand.text)
      if (receiverName(n.operand, 'module')) unsupportedExportMutation = true
    }
    ts.forEachChild(n, scan)
  }
  scan(sf)
  if (audit) audit.unsafeRequireBinding = shadowed.has('require') || mutated.has('require')
  const span = (n: ts.Node) => ({ startLine: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, endLine: sf.getLineAndCharacterOfPosition(n.end - 1).line + 1 })
  const binding = (n: ts.Node, localName: string, importedName: string, sourceSpecifier: string, syntaxKind: 'esm' | 'commonjs', wholeModule = false) => {
    bindings.push({ localName, importedName, sourceSpecifier, syntaxKind, ...(wholeModule ? { wildcard: true } : {}), ...span(n), resolutionStatus: mutated.has(localName) ? 'unresolved' : 'observed' })
  }
  const literalRequire = (n: ts.Node | undefined): string | undefined => {
    if (!n || !ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.expression.text !== 'require') return
    if (shadowed.has('require') || mutated.has('require') || n.arguments.length !== 1 || !ts.isStringLiteral(n.arguments[0])) {
      if (audit) audit.unsupportedRequire = true
      warnings.push(`Unsupported require at line ${span(n).startLine}.`); return
    }
    return n.arguments[0].text
  }
  for (const n of sf.statements) {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text
      const clause = n.importClause
      if (!clause) binding(n, '', '', spec, 'esm')
      if (clause?.name) binding(n, clause.name.text, 'default', spec, 'esm')
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named)) binding(n, named.name.text, '*', spec, 'esm', true)
      if (named && ts.isNamedImports(named)) for (const el of named.elements) binding(n, el.name.text, el.propertyName?.text ?? el.name.text, spec, 'esm')
    }
    if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) {
      const spec = literalRequire(d.initializer)
      if (spec === undefined) continue
      imports.push(spec)
      const auditNames: string[] = []
      if (ts.isIdentifier(d.name)) { binding(d, d.name.text, '*', spec, 'commonjs', true); auditNames.push('*') }
      else if (ts.isObjectBindingPattern(d.name)) for (const el of d.name.elements) {
        if (!el.dotDotDotToken && !el.initializer && ts.isIdentifier(el.name) && (!el.propertyName || ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName))) {
          const imported = el.propertyName?.getText(sf).replace(/^['"]|['"]$/g, '') ?? el.name.text
          binding(el, el.name.text, imported, spec, 'commonjs')
          auditNames.push(imported)
        } else if (audit) audit.unsupportedRequire = true
      }
      else if (audit) audit.unsupportedRequire = true
      audit?.requires.push({ node: d, specifier: spec, names: auditNames })
    }
    if (ts.isExpressionStatement(n)) {
      const spec = literalRequire(n.expression)
      if (spec !== undefined) { imports.push(spec); binding(n, '', '', spec, 'commonjs'); audit?.requires.push({ node: n, specifier: spec, names: [] }) }
    }
  }
  function visit(n: ts.Node): void {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = n.left
      let kind: CommonJsExportFact['assignmentKind'] | undefined
      let name: string | null = null
      if (isModule(left)) kind = 'module-exports'
      else if (ts.isPropertyAccessExpression(left)) {
        if (receiverName(left.expression, 'exports')) { kind = 'exports-member'; name = left.name.text }
        else if (isModule(left.expression)) { kind = 'module-exports-member'; name = left.name.text }
      }
      if (kind) {
        if (kind === 'module-exports') wholeModuleAssignments++
        const unconditional = ts.isExpressionStatement(n.parent) && ts.isSourceFile(n.parent.parent)
        const safe = unconditional
        const add = (exportedName: string | null, rhs: ts.Node) => {
          facts.push({ exportedName, ...(ts.isIdentifier(rhs) ? { bindingName: rhs.text } : {}), assignmentKind: kind!, ...span(n), resolutionStatus: safe ? 'observed' : 'unresolved', ...(!safe ? { reason: 'Conditional or shadowed CommonJS assignment.' } : {}) })
          audit?.commonJsExports.push({ node: n, fact: facts[facts.length - 1]! })
        }
        if (name === null && ts.isObjectLiteralExpression(n.right)) {
          for (const p of n.right.properties) {
            if (ts.isShorthandPropertyAssignment(p)) add(p.name.text, p.name)
            else if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) add(p.name.text, p.initializer)
            else { unsupportedExportMutation = true; warnings.push(`Unsupported CommonJS export member at line ${span(p).startLine}.`) }
          }
        } else add(name, n.right)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (audit) audit.unsupportedExportMutation = unsupportedExportMutation
  for (const fact of facts) {
    if (unsupportedExportMutation) { fact.resolutionStatus = 'unresolved'; fact.reason = 'Unsupported CommonJS mutation or alias.'; continue }
    if (wholeModuleAssignments > 1 || wholeModuleAssignments && facts.some(f => f.assignmentKind === 'exports-member')) {
      fact.resolutionStatus = 'ambiguous'; fact.reason = 'Competing whole-module assignments or stale exports alias.'; continue
    }
    const competing = facts.filter(f => f.exportedName === fact.exportedName || f.exportedName === null || fact.exportedName === null)
    if (competing.length > 1) { fact.resolutionStatus = 'ambiguous'; fact.reason = 'Competing CommonJS assignments.'; continue }
    if (fact.resolutionStatus !== 'observed' || !fact.bindingName) continue
    const matches = symbols.filter(s => s.name === fact.bindingName && s.kind !== 'type' && !s.ownerKey)
    if (matches.length === 1 && !mutated.has(fact.bindingName)) {
      fact.resolutionStatus = 'resolved-local'
      matches[0].exported = true
      exports.push(fact.exportedName ?? fact.bindingName)
    } else { fact.resolutionStatus = matches.length > 1 ? 'ambiguous' : 'unresolved'; fact.reason = 'No unique immutable local declaration.' }
  }
}

// ---------------------------------------------------------------------------
// v1.15.0 Batch 2: source-audit facts from the already-parsed TypeScript AST
// ---------------------------------------------------------------------------

interface TsAuditCollector {
  requires: Array<{ node: ts.Node; specifier: string; names: string[] }>
  commonJsExports: Array<{ node: ts.Node; fact: CommonJsExportFact }>
  unsupportedExportMutation: boolean
  unsupportedRequire: boolean
  unsafeRequireBinding: boolean
}

/**
 * Builds raw audit facts from the AST that `extractFromSource` already created;
 * no second parse happens. Capabilities are `complete` only within the declared
 * syntactic profile: top-level named declarations, static ES imports/exports,
 * top-level literal `require` and top-level CommonJS export assignments.
 */
export function singleUseModuleStringBindings(sf: ts.SourceFile): Map<string, ts.StringLiteral> {
  const literals = new Map<string, ts.StringLiteral>()
  if (sf.isDeclarationFile || !ts.isExternalModule(sf)) return literals
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement) ||
        (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
        ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) continue
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && initializer && ts.isStringLiteral(initializer)) literals.set(name.text, initializer)
    }
  }
  if (!literals.size) return literals

  // Require exactly the declaration and the operand. Any other same-spelled
  // identifier could be a shadowing declaration or a write. A file-wide
  // census deliberately declines those cases without doing name resolution.
  const uses = new Map<string, number>()
  let hasWith = false
  const visit = (node: ts.Node): void => {
    if (ts.isWithStatement(node)) hasWith = true
    if (ts.isIdentifier(node) && literals.has(node.text)) {
      uses.set(node.text, (uses.get(node.text) ?? 0) + 1)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (hasWith) literals.clear()
  for (const name of literals.keys()) {
    if (uses.get(name) !== 2) literals.delete(name)
  }
  return literals
}

interface AuditBinding {
  identifier: ts.Identifier
  kind: 'const' | 'variable'
  explicit: boolean
  facts: SourceAuditFact[]
}

function visitBindingIdentifiers(name: ts.BindingName, visit: (identifier: ts.Identifier) => void): void {
  if (ts.isIdentifier(name)) visit(name)
  else for (const element of name.elements) if (!ts.isOmittedExpression(element)) visitBindingIdentifiers(element.name, visit)
}

function addAuditBindingSymbols(
  sf: ts.SourceFile, filePath: string, endLineLimit: number | null, symbols: SymbolDefinition[],
  facts: SourceAuditFact[], bindings: AuditBinding[],
): void {
  const ordinary = assignDeclarationIdentities(filePath, symbols)
  const counts = new Map<string, number>()
  const bindingLines = new Map<string, Set<number>>()
  for (const symbol of ordinary) {
    if (!symbol.ownerKey) counts.set(symbol.name, (counts.get(symbol.name) ?? 0) + 1)
  }
  for (const { identifier, kind, explicit, facts: bindingFacts } of bindings) {
    const name = identifier.text
    const ordinal = counts.get(name) ?? 0
    const nodeId = ordinal === 0 ? legacyDeclarationId(filePath, name) : qualifiedDeclarationId(filePath, '', name, ordinal)
    counts.set(name, ordinal + 1)
    const location = locationOf(identifier, sf, filePath, endLineLimit)
    const lines = bindingLines.get(name) ?? new Set<number>()
    lines.add(location.line)
    bindingLines.set(name, lines)
    symbols.push({ name, kind, location, exported: explicit, nodeId })
    for (const fact of bindingFacts) fact.symbolId = nodeId
  }
  // Preserve a previously unique ordinary symbol match if a new same-line
  // binding would make the normalizer's line-based lookup ambiguous.
  for (const fact of facts) {
    if ((fact.kind !== 'declaration' && fact.kind !== 'export') || fact.symbolId ||
        !fact.name || !bindingLines.get(fact.name)?.has(fact.span.startLine)) continue
    const matches = ordinary.filter(symbol => symbol.name === fact.name &&
      symbol.location.line === fact.span.startLine && (!fact.declarationKind || symbol.kind === fact.declarationKind))
    if (matches.length === 1) {
      fact.symbolId = matches[0]!.nodeId
      if (fact.kind === 'declaration') fact.ownerKey = matches[0]!.ownerKey ?? null
    }
  }
  // Keep ordinary IDs fixed even when a newly enumerated binding precedes them.
  for (const [index, symbol] of ordinary.entries()) symbols[index]!.nodeId = symbol.nodeId
}

function hasDeclareModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)
}

function declarationKind(node: ts.Statement) {
  if (ts.isFunctionDeclaration(node)) return 'function'
  if (ts.isClassDeclaration(node)) return 'class'
  if (ts.isInterfaceDeclaration(node)) return 'interface'
  if (ts.isTypeAliasDeclaration(node)) return 'type'
  if (ts.isEnumDeclaration(node)) return 'enum'
  return null
}

/** Admit declaration-only contents of an ambient region, with no nested namespace profile. */
function isAmbientDeclarationForm(node: ts.Statement): boolean {
  const noDecorators = (part: ts.Node) => !ts.canHaveDecorators(part) || !ts.getDecorators(part)?.length
  const parameters = (part: ts.SignatureDeclaration) => part.parameters.every(parameter => !parameter.initializer && noDecorators(parameter))
  if (!noDecorators(node)) return false
  if (ts.isEmptyStatement(node) || ts.isTypeAliasDeclaration(node)) return true
  if (ts.isInterfaceDeclaration(node)) {
    return (node.heritageClauses ?? []).every(clause => clause.types.every(type => isQualifiedAccess(type.expression))) &&
      node.members.every(member => (!member.name || !ts.isComputedPropertyName(member.name)) &&
        (!ts.isMethodSignature(member) && !ts.isCallSignatureDeclaration(member) &&
          !ts.isConstructSignatureDeclaration(member) && !ts.isIndexSignatureDeclaration(member) || parameters(member)))
  }
  if (ts.isFunctionDeclaration(node)) return !!node.name && !node.body && parameters(node) && !node.asteriskToken &&
    !ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)
  if (ts.isVariableStatement(node)) {
    return !(node.declarationList.flags & ts.NodeFlags.Using) &&
      node.declarationList.declarations.every(declaration => ts.isIdentifier(declaration.name) && !declaration.initializer)
  }
  if (ts.isClassDeclaration(node)) {
    return !!node.name && (node.heritageClauses ?? []).every(clause => clause.types.every(type => isQualifiedAccess(type.expression))) &&
      node.members.every(member => {
        if (!noDecorators(member) || member.name && ts.isComputedPropertyName(member.name)) return false
        if (ts.isPropertyDeclaration(member)) return !member.initializer
        if (ts.isIndexSignatureDeclaration(member)) return parameters(member)
        return (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member) ||
          ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) && !member.body && parameters(member)
      })
  }
  if (ts.isEnumDeclaration(node)) return node.members.every(member => !ts.isComputedPropertyName(member.name) &&
    (!member.initializer || ts.isStringLiteral(member.initializer) || ts.isNumericLiteral(member.initializer)))
  return false
}

function isSupportedDeclarationBinding(name: ts.BindingName): boolean {
  if (ts.isIdentifier(name)) return true
  return name.elements.every((element, index) => {
    if (ts.isOmittedExpression(element)) return true
    if (element.dotDotDotToken && (index !== name.elements.length - 1 || element.initializer ||
        element.propertyName || ts.isObjectBindingPattern(name) && !ts.isIdentifier(element.name))) return false
    return isSupportedDeclarationBinding(element.name)
  })
}

function isQualifiedAccess(expression: ts.Expression): boolean {
  while (ts.isPropertyAccessExpression(expression) && !expression.questionDotToken) expression = expression.expression
  return ts.isIdentifier(expression)
}

type DeclarationAssessment = Pick<DeclarationCompletenessProof,
  'executableDeclarations' | 'exportedNamedDeclarations' | 'regionObservations' | 'reasonCodes'>

function declarationAssessment(
  executableDeclarations: DeclarationCompletenessDimension,
  exportedNamedDeclarations: DeclarationCompletenessDimension,
  regionObservations: DeclarationRegionObservation[] = [],
): DeclarationAssessment {
  return {
    executableDeclarations, exportedNamedDeclarations, regionObservations,
    reasonCodes: [...new Set([...executableDeclarations.reasonCodes, ...exportedNamedDeclarations.reasonCodes])].sort(),
  }
}

export function unsupportedDeclarationAssessment(reason: DeclarationCompletenessReason): DeclarationAssessment {
  const unsupported = (): DeclarationCompletenessDimension => ({ coverage: 'unsupported', witnessFactIds: [], reasonCodes: [reason] })
  return declarationAssessment(unsupported(), unsupported())
}

/** Reconcile AST regions with the existing normalized facts without emitting new declarations. */
export function assessDeclarationCompleteness(
  filePath: string, sourceText: string, facts: readonly SourceAuditFact[],
): DeclarationAssessment {
  const sf = parseTypeScriptSource(filePath, sourceText)
  const dims = {
    executable: { witnesses: new Set<string>(), reasons: new Set<DeclarationCompletenessReason>() },
    exported: { witnesses: new Set<string>(), reasons: new Set<DeclarationCompletenessReason>() },
  }
  type Dimension = keyof typeof dims
  const regions: DeclarationRegionObservation[] = []
  const recognizedRegions = new Set<ts.Node>()
  let overBudget = false
  const span = (node: ts.Node) => auditSpanAt(sf, filePath, node.getStart(sf), node.getEnd(), true)
  const record = (region: DeclarationRegionObservation) => {
    if (regions.length === DECLARATION_COMPLETENESS_MAX_ENTRIES) overBudget = true
    else regions.push(region)
  }
  const uncertain = (reason: DeclarationCompletenessReason, affected: Dimension[], node?: ts.Node) => {
    for (const dimension of affected) dims[dimension].reasons.add(reason)
    if (node && node.getEnd() > node.getStart(sf)) record({ span: span(node), classification: 'unsupported', reasonCode: reason })
  }
  const recognized = (node: ts.Node, classification: 'ambient' | 'type-only') => {
    recognizedRegions.add(node)
    record({ span: span(node), classification, reasonCode: null })
  }
  const both: Dimension[] = ['executable', 'exported']
  const exportOnly: Dimension[] = ['exported']
  const execOnly: Dimension[] = ['executable']

  if (hasParseErrors(sf)) {
    // Parser recovery cannot authenticate declaration spans or a positive classification.
    uncertain('PARSE_UNCERTAINTY', both)
    const diagnostics = (sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? []
    for (const diagnostic of diagnostics) {
      const { start, length } = diagnostic
      if (start !== undefined && length && start >= 0 && start + length <= sourceText.length) {
        record({ span: auditSpanAt(sf, filePath, start, start + length, true), classification: 'unsupported', reasonCode: 'PARSE_UNCERTAINTY' })
      }
      if (overBudget) break
    }
  } else {
    const checker = createSourceBindingChecker(sf)
    const bySpan = new Map<string, SourceAuditFact[]>()
    const bySymbol = new Map<string, number>()
    for (const fact of facts) {
      if (fact.kind !== 'declaration') continue
      const key = JSON.stringify([fact.name, fact.declarationKind, fact.span.startLine, fact.span.startColumn, fact.span.endLine, fact.span.endColumn])
      const sameSpan = bySpan.get(key) ?? []
      sameSpan.push(fact)
      bySpan.set(key, sameSpan)
      if (fact.symbolId) bySymbol.set(fact.symbolId, (bySymbol.get(fact.symbolId) ?? 0) + 1)
    }

    const isJs = /\.(?:[cm]?js|jsx)$/i.test(filePath)
    const locals = new Set<ts.Declaration>()
    const exportClauses: Array<{ element: ts.ExportSpecifier; reExport: boolean }> = []
    const exportedNames = new Map<string, number>()
    const localExportBindings = new Map<string, Set<ts.Node>>()
    const explicitExportNames = new Set<string>()
    for (const statement of sf.statements) {
      if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue
      for (const element of statement.exportClause.elements) {
        exportClauses.push({ element, reExport: !!statement.moduleSpecifier })
        exportedNames.set(element.name.text, (exportedNames.get(element.name.text) ?? 0) + 1)
        if (!statement.moduleSpecifier) localExportBindings.set((element.propertyName ?? element.name).text, new Set())
      }
    }
    const addLocalBinding = (name: ts.Identifier, declaration: ts.Node) => localExportBindings.get(name.text)?.add(declaration)
    if (exportClauses.length) for (const statement of sf.statements) {
      const explicit = hasExportKeyword(statement)
      if (hasDefaultKeyword(statement) || ts.isExportAssignment(statement) && !statement.isExportEquals) {
        explicitExportNames.add('default')
      }
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          visitBindingIdentifiers(declaration.name, name => {
            addLocalBinding(name, declaration.name === name ? declaration : name.parent)
            if (explicit) explicitExportNames.add(name.text)
          })
        }
      } else if (ts.isImportDeclaration(statement) && statement.importClause) {
        const { name, namedBindings } = statement.importClause
        if (name) addLocalBinding(name, statement.importClause)
        if (namedBindings && ts.isNamespaceImport(namedBindings)) addLocalBinding(namedBindings.name, namedBindings)
        if (namedBindings && ts.isNamedImports(namedBindings)) {
          for (const element of namedBindings.elements) addLocalBinding(element.name, element)
        }
      } else if (ts.isDeclarationStatement(statement) && statement.name && ts.isIdentifier(statement.name)) {
        addLocalBinding(statement.name, statement)
        if (explicit && !hasDefaultKeyword(statement)) explicitExportNames.add(statement.name.text)
      }
    }
    const declarationStatement = (declaration: ts.Declaration): ts.Node => {
      let node: ts.Node = declaration
      while (ts.isBindingElement(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node) ||
          ts.isVariableDeclaration(node) || ts.isVariableDeclarationList(node)) node = node.parent
      return node
    }
    const localBinding = (symbol: ts.Symbol | undefined, lexicalOnly = false): readonly ts.Declaration[] | undefined => {
      // The checker can attach a conflicting export alias to the local symbol.
      // The alias is a separate export premise and introduces no local binding.
      const declarations = lexicalOnly ? symbol?.declarations?.filter(declaration => !ts.isExportSpecifier(declaration)) : symbol?.declarations
      if (!declarations?.length || declarations.some(declaration => declaration.getSourceFile() !== sf)) return
      if (declarations.length === 1) return declarations
      const types = declarations.filter(declaration => ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration))
      const values = declarations.filter(declaration => !ts.isInterfaceDeclaration(declaration) && !ts.isTypeAliasDeclaration(declaration))
      const typeFamily = types.length <= 1 || types.every(ts.isInterfaceDeclaration)
      const valueFamily = values.length <= 1 || values.every(ts.isFunctionDeclaration) &&
        values.filter(declaration => !!declaration.body).length === 1
      const distinctNamespaces = !types.length || !values.length ||
        values.every(declaration => ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration) || ts.isFunctionDeclaration(declaration)) ||
        values.length === 1 && ts.isClassDeclaration(values[0]) && types.every(ts.isInterfaceDeclaration)
      const first = declarationStatement(declarations[0])
      if (typeFamily && valueFamily && distinctNamespaces && declarations.every(declaration => {
        const owner = declarationStatement(declaration)
        return hasExportKeyword(owner) === hasExportKeyword(first) &&
          hasDefaultKeyword(owner) === hasDefaultKeyword(first) && !hasDeclareModifier(owner)
      })) return declarations
    }
    for (const { element, reExport } of exportClauses) {
      if (exportedNames.get(element.name.text)! > 1 || explicitExportNames.has(element.name.text)) {
        uncertain('UNQUALIFIED_EXPORT_ATTRIBUTION', exportOnly, element)
        continue
      }
      if (reExport) continue
      const name = (element.propertyName ?? element.name).text
      const declarations = localBinding(checker.getExportSpecifierLocalTargetSymbol(element))
      const candidates = localExportBindings.get(name)!
      if (!declarations || declarations.some(ts.isModuleDeclaration) ||
          declarations.length !== candidates.size || declarations.some(declaration => !candidates.has(declaration))) {
        uncertain('UNQUALIFIED_EXPORT_ATTRIBUTION', exportOnly, element)
      } else {
        for (const declaration of declarations) locals.add(declaration)
      }
    }

    let moduleExports: Map<string, ts.Symbol> | undefined
    const resolveExplicitExport = (exportedName: string) => {
      if (!moduleExports) {
        const symbol = checker.getSymbolAtLocation(sf)
        moduleExports = new Map(symbol ? checker.getExportsOfModule(symbol).map(entry => [entry.name, entry]) : [])
      }
      return localBinding(moduleExports.get(exportedName))
    }
    const reconcile = (node: ts.Node, binding: ts.Declaration, name: ts.Identifier, kind: string, runtime: boolean, explicit: boolean) => {
      const exported = explicit || locals.has(binding)
      const affected: Dimension[] = runtime ? exported ? both : execOnly : exported ? exportOnly : []
      if (!affected.length) return
      const declarations = localBinding(checker.getSymbolAtLocation(name), true)
      const scoped = localBinding(checker.resolveName(name.text, name, ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Alias, false), true)
      if (!declarations?.includes(binding) || !scoped?.includes(binding)) {
        uncertain('UNQUALIFIED_DECLARATION_BINDING', affected, node)
        return
      }
      const at = span(node)
      const key = JSON.stringify([name.text, kind, at.startLine, at.startColumn, at.endLine, at.endColumn])
      const matches = bySpan.get(key)
      if (!matches || matches.length !== 1) {
        uncertain(matches ? 'UNQUALIFIED_DECLARATION_BINDING' : 'MISSING_DECLARATION_FACT', affected, node)
        return
      }
      const [fact] = matches
      // The existing symbol owner assigns ordinary identities before adding
      // destructured bindings. Reconcile ordinals within this admitted binding family.
      const ordinal = declarations.filter(declaration => declaration !== binding &&
        (Number(ts.isBindingElement(declaration)) < Number(ts.isBindingElement(binding)) ||
          ts.isBindingElement(declaration) === ts.isBindingElement(binding) && declaration.getStart(sf) < binding.getStart(sf))).length
      const symbolId = ordinal === 0 ? legacyDeclarationId(filePath, name.text) : qualifiedDeclarationId(filePath, '', name.text, ordinal)
      if (fact.symbolId !== symbolId || fact.ownerKey || fact.span.path !== filePath || fact.extractionMethod !== 'typescript-ast' ||
          bySymbol.get(symbolId) !== 1) {
        uncertain('UNQUALIFIED_DECLARATION_BINDING', affected, node)
        return
      }
      if (runtime) dims.executable.witnesses.add(fact.id)
      const exportName = hasDefaultKeyword(node) ? 'default' : name.text
      const explicitQualified = !explicit || !exportedNames.has(exportName) && resolveExplicitExport(exportName)?.includes(binding)
      if (exported && explicitQualified && fact.exported === true && fact.exportOrigin === 'declared-export') {
        dims.exported.witnesses.add(fact.id)
      } else if (exported || fact.exported) {
        uncertain('UNQUALIFIED_EXPORT_ATTRIBUTION', exportOnly, node)
      }
      if (dims.executable.witnesses.size > DECLARATION_COMPLETENESS_MAX_ENTRIES ||
          dims.exported.witnesses.size > DECLARATION_COMPLETENESS_MAX_ENTRIES) overBudget = true
    }

    for (const statement of sf.statements) {
      if (overBudget) break
      if (ts.isEmptyStatement(statement)) continue
      if (ts.isModuleDeclaration(statement)) {
        const global = !!(statement.flags & ts.NodeFlags.GlobalAugmentation)
        const namedAmbient = ts.isStringLiteral(statement.name) && statement.name.text.length > 0
        const markedAmbient = hasDeclareModifier(statement) || sf.isDeclarationFile
        if (!isJs && markedAmbient && (global ? ts.isExternalModule(sf) && !!statement.body : namedAmbient) &&
            !hasExportKeyword(statement) && (statement.body ?
              ts.isModuleBlock(statement.body) && statement.body.statements.every(isAmbientDeclarationForm) :
              isBodylessAmbientModule(statement) && !ts.isExternalModule(sf))) {
          recognized(statement, 'ambient')
        } else {
          if (markedAmbient || global || namedAmbient) uncertain('UNQUALIFIED_AMBIENT_REGION', both, statement)
          else if (hasExportKeyword(statement)) uncertain('UNSUPPORTED_DECLARATION_REGION', both, statement)
          else uncertain('UNSUPPORTED_EXECUTABLE_DECLARATION_REGION', execOnly, statement)
        }
        continue
      }
      if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
        const typeOnly = ts.isImportDeclaration(statement)
          ? statement.importClause?.isTypeOnly ||
            (statement.importClause && !statement.importClause.name && statement.importClause.namedBindings &&
              ts.isNamedImports(statement.importClause.namedBindings) && statement.importClause.namedBindings.elements.length > 0 &&
              statement.importClause.namedBindings.elements.every(element => element.isTypeOnly))
          : statement.isTypeOnly || (statement.exportClause && ts.isNamedExports(statement.exportClause) &&
              statement.exportClause.elements.length > 0 && statement.exportClause.elements.every(element => element.isTypeOnly))
        if (statement.moduleSpecifier && !ts.isStringLiteral(statement.moduleSpecifier)) uncertain('UNQUALIFIED_EXPORT_ATTRIBUTION', exportOnly, statement)
        else if (typeOnly && isJs) uncertain('UNSUPPORTED_DECLARATION_REGION', both, statement)
        else if (typeOnly) recognized(statement, 'type-only')
        continue
      }
      if (hasDeclareModifier(statement) || sf.isDeclarationFile) {
        if (!isJs && isAmbientDeclarationForm(statement)) recognized(statement, 'ambient')
        else uncertain('UNQUALIFIED_AMBIENT_REGION', both, statement)
        continue
      }
      if (ts.isImportEqualsDeclaration(statement) && !hasExportKeyword(statement)) continue
      if (ts.isExportAssignment(statement) || ts.isImportEqualsDeclaration(statement) || ts.isNamespaceExportDeclaration(statement)) {
        uncertain('UNQUALIFIED_EXPORT_ATTRIBUTION', exportOnly, statement)
        continue
      }
      if (ts.isVariableStatement(statement)) {
        const explicit = hasExportKeyword(statement)
        if (statement.declarationList.flags & ts.NodeFlags.Using) {
          uncertain('UNSUPPORTED_DECLARATION_REGION', both, statement)
          continue
        }
        const kind = statement.declarationList.flags & ts.NodeFlags.Const ? 'const' : 'variable'
        for (const declaration of statement.declarationList.declarations) {
          if ((!declaration.initializer && (kind === 'const' || !ts.isIdentifier(declaration.name))) ||
              !isSupportedDeclarationBinding(declaration.name)) {
            let exported = explicit
            visitBindingIdentifiers(declaration.name, name => {
              if (locals.has(name === declaration.name ? declaration : name.parent as ts.BindingElement)) exported = true
            })
            uncertain('UNQUALIFIED_DECLARATION_BINDING', exported ? both : execOnly, declaration)
          } else if (ts.isIdentifier(declaration.name)) {
            reconcile(declaration, declaration, declaration.name, kind, true, explicit)
          } else {
            visitBindingIdentifiers(declaration.name, identifier =>
              reconcile(identifier, identifier.parent as ts.BindingElement, identifier, kind, true, explicit))
          }
        }
        continue
      }
      if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
        const kind = declarationKind(statement)!
        const typeOnly = kind === 'interface' || kind === 'type'
        if (isJs && (typeOnly || kind === 'enum' || ts.isFunctionDeclaration(statement) && !statement.body)) {
          uncertain('UNSUPPORTED_DECLARATION_REGION', both, statement)
          continue
        }
        const constEnum = ts.isEnumDeclaration(statement) && !!ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ConstKeyword)
        if (typeOnly) {
          if (isAmbientDeclarationForm(statement)) recognized(statement, 'type-only')
          else {
            uncertain('UNSUPPORTED_DECLARATION_REGION', both, statement)
            continue
          }
        }
        if (constEnum) uncertain('UNESTABLISHED_CONST_ENUM_RUNTIME', execOnly, statement)
        if (ts.isFunctionDeclaration(statement) && !statement.body && statement.name) {
          const declarations = localBinding(checker.getSymbolAtLocation(statement.name), true)
          if (isAmbientDeclarationForm(statement) && declarations?.some(declaration => ts.isFunctionDeclaration(declaration) && declaration.body)) recognized(statement, 'type-only')
          else {
            uncertain('UNQUALIFIED_DECLARATION_BINDING', both, statement)
            continue
          }
        }
        if (statement.name) reconcile(statement, statement, statement.name, kind,
          !typeOnly && !constEnum && (!ts.isFunctionDeclaration(statement) || !!statement.body), hasExportKeyword(statement))
        continue
      }
      if (ts.isDeclarationStatement(statement) || hasExportKeyword(statement)) uncertain('UNSUPPORTED_DECLARATION_REGION', both, statement)
    }

    // Bound the scan to the authenticated tree. Function/class scopes cannot
    // own top-level bindings, but may contain CommonJS writes or escapes.
    function inspect(node: ts.Node, topLevel: boolean): void {
      if (overBudget || recognizedRegions.has(node)) return
      if (ts.isIdentifier(node) && (node.text === 'module' || node.text === 'exports')) {
        const parent = node.parent
        const propertyName = ts.isPropertyAccessExpression(parent) && parent.name === node ||
          ts.isPropertyAssignment(parent) && parent.name === node || ts.isBindingElement(parent) && parent.propertyName === node
        const receiver = node.text === 'exports' || !(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text !== 'exports')
        if (!propertyName && receiver && !ts.isPartOfTypeNode(node) &&
            !ts.isExportSpecifier(parent) && !ts.isImportSpecifier(parent) && !ts.isModuleDeclaration(parent) &&
            commonJsReceiverOwner(node, checker, sf) !== 'local') {
          uncertain('UNQUALIFIED_EXPORT_ATTRIBUTION', exportOnly, node)
        }
      }
      const hoistedVariable = ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped) &&
        (!ts.isVariableStatement(node.parent) || !ts.isSourceFile(node.parent.parent))
      const nestedDeclaration = (ts.isFunctionDeclaration(node) || ts.isModuleDeclaration(node)) && !ts.isSourceFile(node.parent)
      if (topLevel && (hoistedVariable || nestedDeclaration)) {
        uncertain('UNSUPPORTED_EXECUTABLE_DECLARATION_REGION', execOnly, node)
      }
      const childTopLevel = topLevel && !ts.isFunctionLike(node) && !ts.isClassLike(node) && !ts.isModuleDeclaration(node)
      ts.forEachChild(node, child => inspect(child, childTopLevel))
    }
    inspect(sf, true)
  }
  if (overBudget) return unsupportedDeclarationAssessment('PROOF_BUDGET_EXCEEDED')
  const dimension = (key: Dimension): DeclarationCompletenessDimension => {
    const { witnesses, reasons } = dims[key]
    return { coverage: reasons.size ? 'partial' : 'complete', witnessFactIds: [...witnesses].sort(), reasonCodes: [...reasons].sort() }
  }
  regions.sort(compareDeclarationRegions)
  return declarationAssessment(dimension('executable'), dimension('exported'),
    regions.filter((region, index) => index === 0 || compareDeclarationRegions(regions[index - 1], region) !== 0))
}

function buildTypeScriptAudit(sf: ts.SourceFile, filePath: string, parseErrors: boolean, collector: TsAuditCollector, bindings?: AuditBinding[]): SourceAuditExtractionPayload {
  const facts: SourceAuditFact[] = []
  const capabilities = auditCapabilityMap('unsupported')
  capabilities.declarations = 'complete'
  capabilities.imports = 'complete'
  capabilities.exports = 'complete'
  capabilities['source-ranges'] = parseErrors ? 'partial' : 'complete'
  const diagnostics: SourceAuditExtractionPayload['diagnostics'] = []
  const note = (code: string, message: string, node?: ts.Node): void => {
    const position = node ? sf.getLineAndCharacterOfPosition(node.getStart(sf)) : undefined
    diagnostics.push({ code, message, span: position ? { path: filePath, startLine: position.line + 1, startColumn: position.character, endLine: null, endColumn: null } : null })
  }
  const partial = (capability: 'declarations' | 'imports' | 'exports', code: string, message: string, node?: ts.Node): void => {
    capabilities[capability] = 'partial'
    note(code, message, node)
  }
  if (parseErrors) {
    const first = (sf as unknown as { parseDiagnostics?: ReadonlyArray<{ start?: number }> }).parseDiagnostics?.[0]
    for (const capability of ['declarations', 'imports', 'exports'] as const) capabilities[capability] = 'partial'
    diagnostics.push({
      code: 'syntax-errors',
      message: 'The parser reported syntax diagnostics; end positions are omitted and enumeration is partial.',
      span: first?.start !== undefined ? auditSpanAt(sf, filePath, first.start, first.start, false) : null,
    })
  }
  const exact = !parseErrors
  const span = (node: ts.Node) => auditSpanAt(sf, filePath, node.getStart(sf), node.getEnd(), exact)
  const base = { id: '', extractionMethod: 'typescript-ast' as const }

  // Local export clauses make a same-named declaration explicitly exported.
  const locallyExported = new Set<string>()
  for (const statement of sf.statements) {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) locallyExported.add((element.propertyName ?? element.name).text)
    }
  }
  const declare = (node: ts.Node, name: string, kind: string, explicit: boolean, isDefault: boolean): void => {
    const exported = explicit || locallyExported.has(name)
    facts.push({
      ...base, kind: 'declaration', span: span(node), name, symbolId: '', declarationKind: kind,
      visibility: exported ? 'public' : 'module', exported, exportOrigin: exported ? 'declared-export' : 'none',
    })
    if (explicit) {
      facts.push({ ...base, kind: 'export', span: span(node), name: isDefault ? 'default' : name, exportOrigin: 'declared-export', visibility: 'public', exported: true, symbolId: '' })
    }
  }

  for (const statement of sf.statements) {
    if (!bindings) {
      if (ts.isEmptyStatement(statement)) continue
      if (exact && !ts.isExternalModule(sf) && isBodylessAmbientModule(statement)) {
        facts.push({ ...base, kind: 'declaration', span: span(statement), name: statement.name.text, declarationKind: 'ambient-module' })
        continue
      }
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
        partial('declarations', 'declaration-file-syntax-unsupported', 'Declaration-file statement is outside the bounded ambient stub profile.', statement)
        // The unsupported subtree may contain explicit module references or exports.
        capabilities.imports = 'partial'
        capabilities.exports = 'partial'
        continue
      }
    }
    if (ts.isImportDeclaration(statement)) {
      if (!ts.isStringLiteral(statement.moduleSpecifier)) { partial('imports', 'unsupported-import-specifier', 'Import specifier is not a string literal.', statement); continue }
      const clause = statement.importClause
      const names: string[] = []
      if (clause?.name) names.push('default')
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named)) names.push('*')
      if (named && ts.isNamedImports(named)) for (const element of named.elements) names.push((element.propertyName ?? element.name).text)
      facts.push({ ...base, kind: 'import', span: span(statement), sourceSpecifier: statement.moduleSpecifier.text, importedNames: names, importResolution: 'observed' })
    } else if (ts.isImportEqualsDeclaration(statement)) {
      if (ts.isExternalModuleReference(statement.moduleReference) && ts.isStringLiteral(statement.moduleReference.expression)) {
        facts.push({ ...base, kind: 'import', span: span(statement), sourceSpecifier: statement.moduleReference.expression.text, importedNames: ['*'], importResolution: 'observed' })
      }
    } else if (ts.isExportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined
      if (statement.moduleSpecifier && specifier === undefined) { partial('exports', 'unsupported-export-specifier', 'Re-export specifier is not a string literal.', statement); continue }
      const clause = statement.exportClause
      if (!clause) {
        if (specifier !== undefined) facts.push({ ...base, kind: 'export', span: span(statement), name: '*', exportOrigin: 're-export', sourceSpecifier: specifier, exported: true })
      } else if (ts.isNamespaceExport(clause)) {
        facts.push({ ...base, kind: 'export', span: span(statement), name: clause.name.text, exportOrigin: 're-export', ...(specifier !== undefined ? { sourceSpecifier: specifier } : {}), exported: true })
      } else {
        for (const element of clause.elements) {
          facts.push({
            ...base, kind: 'export', span: span(element), name: element.name.text, exported: true,
            exportOrigin: specifier !== undefined ? 're-export' : 'declared-export',
            ...(specifier !== undefined ? { sourceSpecifier: specifier } : {}),
          })
        }
      }
    } else if (ts.isExportAssignment(statement)) {
      facts.push({ ...base, kind: 'export', span: span(statement), name: statement.isExportEquals ? 'export=' : 'default', exportOrigin: 'declared-export', exported: true })
    } else if (ts.isFunctionDeclaration(statement)) {
      const explicit = hasExportKeyword(statement)
      if (statement.name) declare(statement, statement.name.text, 'function', explicit, hasDefaultKeyword(statement))
      else if (explicit) facts.push({ ...base, kind: 'export', span: span(statement), name: 'default', exportOrigin: 'declared-export', exported: true })
    } else if (ts.isClassDeclaration(statement)) {
      const explicit = hasExportKeyword(statement)
      if (statement.name) declare(statement, statement.name.text, 'class', explicit, hasDefaultKeyword(statement))
      else if (explicit) facts.push({ ...base, kind: 'export', span: span(statement), name: 'default', exportOrigin: 'declared-export', exported: true })
    } else if (ts.isInterfaceDeclaration(statement)) {
      declare(statement, statement.name.text, 'interface', hasExportKeyword(statement), hasDefaultKeyword(statement))
    } else if (ts.isTypeAliasDeclaration(statement)) {
      declare(statement, statement.name.text, 'type', hasExportKeyword(statement), false)
    } else if (ts.isEnumDeclaration(statement)) {
      declare(statement, statement.name.text, 'enum', hasExportKeyword(statement), false)
    } else if (ts.isVariableStatement(statement)) {
      const explicit = hasExportKeyword(statement)
      const kind = statement.declarationList.flags & ts.NodeFlags.Const ? 'const' : 'variable'
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) declare(declaration, declaration.name.text, kind, explicit, false)
        else if (exact && bindings && !ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) {
          visitBindingIdentifiers(declaration.name, (identifier) => {
            const start = facts.length
            declare(identifier, identifier.text, kind, explicit, false)
            bindings.push({ identifier, kind, explicit, facts: facts.slice(start) })
          })
        } else {
          partial('declarations', 'destructured-declaration-unsupported', 'A destructured top-level declaration is not enumerated.', declaration)
          if (explicit) partial('exports', 'destructured-export-unsupported', 'A destructured exported declaration is not enumerated.', declaration)
        }
      }
    } else if (ts.isModuleDeclaration(statement)) {
      partial('declarations', 'module-declaration-unsupported', 'Namespace and module declarations are outside the extraction profile.', statement)
      if (hasExportKeyword(statement)) partial('exports', 'module-export-unsupported', 'An exported namespace or module declaration is not enumerated.', statement)
    }
  }

  // Audit-only files use the bounded statement profile above. Unsupported
  // subtrees are not scanned as executable code.
  if (!bindings) return { facts, capabilities, diagnostics }

  // CommonJS imports and exports observed by the existing module-evidence pass.
  for (const entry of collector.requires) {
    facts.push({ ...base, kind: 'import', span: span(entry.node), sourceSpecifier: entry.specifier, importedNames: entry.names, importResolution: 'observed' })
  }
  let uncertainCommonJs = collector.unsupportedExportMutation
  for (const entry of collector.commonJsExports) {
    if (entry.fact.resolutionStatus === 'unresolved' || entry.fact.resolutionStatus === 'ambiguous') uncertainCommonJs = true
    facts.push({ ...base, kind: 'export', span: span(entry.node), name: entry.fact.exportedName ?? 'module.exports', exportOrigin: 'commonjs', exported: true })
  }
  if (uncertainCommonJs) partial('exports', 'commonjs-export-uncertain', 'CommonJS exports include conditional, mutated, aliased or competing assignments.')

  // Reuse the parsed tree for literal calls outside the top-level binding
  // profile. Keep those existing facts/spans unchanged and never duplicate them.
  const recordedRequires = new Set(collector.requires.map(({ node }) => {
    const call = ts.isVariableDeclaration(node) ? node.initializer : ts.isExpressionStatement(node) ? node.expression : node
    return call?.getStart(sf)
  }))
  let moduleStrings: Map<string, ts.StringLiteral> | undefined
  const scan = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const requireCall = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (dynamicImport || requireCall && !recordedRequires.has(node.getStart(sf))) {
        if (requireCall && collector.unsafeRequireBinding) {
          partial('imports', 'unsupported-require', 'A shadowed or assigned require binding cannot establish a module import.', node)
        } else {
          const operand = node.arguments.length === 1 ? node.arguments[0] : undefined
          let specifier = operand && ts.isStringLiteral(operand) ? operand.text : undefined
          if (dynamicImport && exact && operand && ts.isIdentifier(operand)) {
            const initializer = (moduleStrings ??= singleUseModuleStringBindings(sf)).get(operand.text)
            if (initializer && initializer.end <= operand.getStart(sf)) specifier = initializer.text
          }
          if (specifier === undefined) {
            partial('imports', dynamicImport ? 'unsupported-dynamic-import' : 'unsupported-require',
              'The import target is outside the bounded single-string call profile.', node)
          } else {
            facts.push({ ...base, kind: 'import', span: span(node), sourceSpecifier: specifier,
              importedNames: ts.isExpressionStatement(node.parent) ? [] : ['*'], importResolution: 'observed' })
          }
        }
      }
    }
    ts.forEachChild(node, scan)
  }
  scan(sf)
  if (collector.unsupportedRequire) partial('imports', 'unsupported-require', 'A require call or binding form is outside the static profile.')
  collectTsObservations(sf, filePath, exact, facts, capabilities, diagnostics)
  return { facts, capabilities, diagnostics }
}

function hasDefaultKeyword(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) ?? false
}

export function auditSpanAt(sf: ts.SourceFile, filePath: string, start: number, end: number, exact: true): {
  path: string; startLine: number; startColumn: number; endLine: number; endColumn: number
}
export function auditSpanAt(sf: ts.SourceFile, filePath: string, start: number, end: number, exact: boolean): {
  path: string; startLine: number; startColumn: number; endLine: number | null; endColumn: number | null
}
export function auditSpanAt(sf: ts.SourceFile, filePath: string, start: number, end: number, exact: boolean) {
  const from = sf.getLineAndCharacterOfPosition(start)
  const to = sf.getLineAndCharacterOfPosition(end)
  return {
    path: filePath,
    startLine: from.line + 1,
    startColumn: from.character,
    endLine: exact ? to.line + 1 : null,
    endColumn: exact ? to.character : null,
  }
}

// ---------------------------------------------------------------------------
// v1.15.0 Batch 3: bounded literal observations from the same TypeScript AST
// ---------------------------------------------------------------------------

export const TEST_FUNCTIONS: ReadonlySet<string> = new Set(['describe', 'it', 'test'])
export const DIRECT_TEST_IMPORT_MODULES: ReadonlySet<string> = new Set(['vitest', '@jest/globals', 'node:test'])
const LEGACY_TEST_ALIASES = new Set(['xit', 'xdescribe', 'xtest', 'fit', 'fdescribe', 'ftest'])
const PROCESS_FUNCTIONS = new Set(['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork'])
const CHILD_PROCESS_MODULES = new Set(['child_process', 'node:child_process'])
const FIXTURE_SEGMENT = /(^|[\\/])(?:__fixtures__|fixtures?)(?:[\\/]|$)/i
const FIXTURE_PATH_CALLS = new Set(['join', 'resolve', 'readFileSync', 'readFile', 'existsSync', 'statSync', 'readdirSync', 'copyFileSync', 'cpSync', 'createReadStream', 'accessSync'])
const PATH_COMPOSERS = new Set(['join', 'resolve'])
const IDENTIFIER_KEY = /^(?:id|ID)$|[a-z0-9]Id$|_ID$|_id$/
const REGISTRY_NAME = /(?:registry|detectors?|rules)$/i
const NPM_RUN = /\bnpm run ([A-Za-z0-9][A-Za-z0-9:_.-]*)/g
const TEST_PATH = /(^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/

type StaticString = { kind: 'literal' | 'binding'; text: string; bound?: string } | { kind: 'ignored' } | { kind: 'dynamic' }

export function collectAuditDeclarationCounts(
  sf: ts.SourceFile, includeNamespaces = false, include = (_identifier: ts.Identifier) => true,
): Map<string, number> {
  const declared = new Map<string, number>()
  const add = (identifier: ts.Identifier): void => {
    if (!include(identifier)) return
    declared.set(identifier.text, (declared.get(identifier.text) ?? 0) + 1)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) visitBindingIdentifiers(node.name, add)
    else if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node) || ts.isEnumDeclaration(node)) && node.name) add(node.name)
    else if (ts.isImportClause(node) && node.name) add(node.name)
    else if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isImportEqualsDeclaration(node)) add(node.name)
    else if (includeNamespaces && ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)) add(node.name)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return declared
}

/** Shared bounded direct-modifier syntax. Binding qualification belongs to the caller. */
export function inspectDirectTestModifierCall(call: Pick<ts.CallExpression, 'expression' | 'questionDotToken'>): {
  root: ts.Identifier; modifier: 'skip' | 'only' | null
} | undefined {
  const raw = call.expression
  let current = unwrapExpression(raw)
  let relevant = false
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current) || ts.isCallExpression(current)) {
    if (ts.isElementAccessExpression(current) || (ts.isPropertyAccessExpression(current) &&
        (current.name.text === 'skip' || current.name.text === 'only'))) relevant = true
    current = unwrapExpression(current.expression)
  }
  if (!relevant || !ts.isIdentifier(current)) return undefined
  const modifier = ts.isPropertyAccessExpression(raw) && raw.expression === current &&
    !raw.questionDotToken && !call.questionDotToken && (raw.name.text === 'skip' || raw.name.text === 'only')
    ? raw.name.text : null
  return { root: current, modifier }
}

/**
 * Collects identifier, test, fixture and process observations while walking the already-built AST.
 * Syntax profile (anything outside it makes the affected family partial, never an invented fact):
 * - identifier-literals: string values of `id`-like object keys and top-level `*_ID` constants, exact one-hop
 *   bindings to a uniquely declared top-level string const, (identifier-property and literal-constant observations; no registry membership is inferred).
 * - test-observations: direct describe/it/test calls (+ .skip/.only) not shadowed by a local declaration, literal titles,
 *   and literal `npm run <script>` text in test files or inside test calls.
 * - fixture-references: relative import/require specifiers and join/resolve/fs-call string arguments with a fixtures segment.
 * - process-observations: child_process exec/spawn-family calls bound through a top-level import/require, literal
 *   `shell: true`, and `.split("\n")` / `.split("\\")` literals.
 */
function collectTsObservations(
  sf: ts.SourceFile,
  filePath: string,
  exact: boolean,
  facts: SourceAuditFact[],
  capabilities: SourceAuditExtractionPayload['capabilities'],
  diagnostics: SourceAuditExtractionPayload['diagnostics'],
): void {
  const families = ['identifier-literals', 'test-observations', 'fixture-references', 'process-observations'] as const
  for (const family of families) capabilities[family] = exact ? 'complete' : 'partial'
  const base = { id: '', extractionMethod: 'typescript-ast' as const }
  const span = (node: ts.Node) => auditSpanAt(sf, filePath, node.getStart(sf), node.getEnd(), exact)
  const uncertain = (family: (typeof families)[number], code: string, message: string, node: ts.Node): void => {
    capabilities[family] = 'partial'
    if (diagnostics.length < 200) {
      const at = sf.getLineAndCharacterOfPosition(node.getStart(sf))
      diagnostics.push({ code, message, span: { path: filePath, startLine: at.line + 1, startColumn: at.character, endLine: null, endColumn: null } })
    }
  }
  const isTestFile = TEST_PATH.test(filePath)
  capabilities['direct-test-modifiers'] = exact ? 'complete' : 'partial'

  // Declaration census: a name declared more than once (or non-uniquely) is shadowed/ambiguous for ownership checks.
  const declared = collectAuditDeclarationCounts(sf)
  const uniquelyDeclared = (name: string): boolean => declared.get(name) === 1

  // Unaliased imports of the test names count as the runner; every other local declaration shadows it.
  const importedTestNames = new Set<string>()
  const qualifiedTestImports = new Set<string>()
  // child_process bindings from top-level imports / requires.
  const processNamed = new Map<string, string>()
  const processNamespaces = new Set<string>()
  const topLevelStrings = new Map<string, string>()
  let cpRecognized = 0
  const isCp = (e: ts.Expression | undefined): e is ts.StringLiteral => !!e && ts.isStringLiteral(e) && CHILD_PROCESS_MODULES.has(e.text)
  const requireOf = (e: ts.Expression | undefined): ts.StringLiteral | undefined =>
    e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'require' && !declared.has('require') && e.arguments.length === 1 && ts.isStringLiteral(e.arguments[0]!) ? (e.arguments[0] as ts.StringLiteral) : undefined
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause
      const named = clause?.namedBindings
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) {
          if (element.propertyName || !TEST_FUNCTIONS.has(element.name.text)) continue
          importedTestNames.add(element.name.text)
          if (!clause?.isTypeOnly && !element.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier) &&
              DIRECT_TEST_IMPORT_MODULES.has(statement.moduleSpecifier.text)) qualifiedTestImports.add(element.name.text)
        }
      }
      if (ts.isStringLiteral(statement.moduleSpecifier) && CHILD_PROCESS_MODULES.has(statement.moduleSpecifier.text)) {
        cpRecognized++
        if (clause?.name) processNamespaces.add(clause.name.text)
        if (named && ts.isNamespaceImport(named)) processNamespaces.add(named.name.text)
        if (named && ts.isNamedImports(named)) {
          for (const element of named.elements) {
            const imported = (element.propertyName ?? element.name).text
            if (PROCESS_FUNCTIONS.has(imported)) processNamed.set(element.name.text, imported)
          }
        }
      }
    } else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference) && isCp(statement.moduleReference.expression)) {
      cpRecognized++
      processNamespaces.add(statement.name.text)
    } else if (ts.isVariableStatement(statement)) {
      const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const declaration of statement.declarationList.declarations) {
        const literal = declaration.initializer ? staticLiteralText(declaration.initializer) : undefined
        if (isConst && ts.isIdentifier(declaration.name) && literal !== undefined) topLevelStrings.set(declaration.name.text, literal)
        if (isCp(requireOf(declaration.initializer))) {
          cpRecognized++
          if (ts.isIdentifier(declaration.name)) processNamespaces.add(declaration.name.text)
          else if (ts.isObjectBindingPattern(declaration.name)) {
            for (const element of declaration.name.elements) {
              const imported = (element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName : ts.isIdentifier(element.name) ? element.name : undefined)?.text
              if (imported && PROCESS_FUNCTIONS.has(imported) && ts.isIdentifier(element.name)) processNamed.set(element.name.text, imported)
            }
          }
        }
      }
    }
  }

  const resolveString = (expression: ts.Expression): StaticString => {
    const unwrapped = unwrapExpression(expression)
    const literal = staticLiteralText(unwrapped)
    if (literal !== undefined) return { kind: 'literal', text: literal }
    if (ts.isIdentifier(unwrapped)) {
      const bound = topLevelStrings.get(unwrapped.text)
      if (bound !== undefined && uniquelyDeclared(unwrapped.text)) return { kind: 'binding', text: bound, bound: unwrapped.text }
      return { kind: 'dynamic' }
    }
    if (ts.isNumericLiteral(unwrapped) || ts.isBigIntLiteral(unwrapped) || unwrapped.kind === ts.SyntaxKind.TrueKeyword || unwrapped.kind === ts.SyntaxKind.FalseKeyword || unwrapped.kind === ts.SyntaxKind.NullKeyword) return { kind: 'ignored' }
    return { kind: 'dynamic' }
  }
  const pushLiteral = (kind: SourceAuditFact['kind'], observationKind: NonNullable<SourceAuditFact['observationKind']>, node: ts.Node, name: string, value?: string): void => {
    facts.push({ ...base, kind, span: span(node), observationKind, name, ...(value !== undefined ? { value } : {}) })
  }

  let testDepth = 0
  const attributedShell = new Set<ts.Node>()
  let cpLiterals = 0
  const registryValue = (key: string, init: ts.Expression, keyNode: ts.Node): void => {
    const resolved = resolveString(init)
    if (resolved.kind === 'literal') pushLiteral('identifier-literal', 'registry-id', init, key, resolved.text)
    else if (resolved.kind === 'binding') pushLiteral('identifier-literal', 'registry-id', init, `${key}<-${resolved.bound}`, resolved.text)
    else if (resolved.kind === 'dynamic') uncertain('identifier-literals', 'dynamic-identifier-value', `The value of identifier key "${key}" is not a static string.`, keyNode)
  }

  function isModuleSpecifier(node: ts.Node): boolean {
    const parent = node.parent
    return (!!parent && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) && parent.moduleSpecifier === node) ||
      (!!parent && ts.isExternalModuleReference(parent))
  }
  function isConcatenationOperand(node: ts.Node): boolean {
    const parent = node.parent
    return !!parent && ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken
  }
  function fixtureSpecifier(literal: ts.StringLiteral): void {
    if (!literal.text.startsWith('.') || !FIXTURE_SEGMENT.test(literal.text)) return
    pushLiteral('fixture-reference', 'fixture-basename', literal, literal.text, literal.text.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? literal.text)
  }
  function visitFixturePathCall(call: ts.CallExpression, callee: ts.Expression): void {
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined
    if (!name || !FIXTURE_PATH_CALLS.has(name)) return
    const args = call.arguments
    const composing = PATH_COMPOSERS.has(name)
    const limit = composing ? args.length : Math.min(1, args.length)
    for (let i = 0; i < limit; i++) {
      const arg = args[i]!
      if (ts.isTemplateExpression(arg)) {
        if (FIXTURE_SEGMENT.test([arg.head.text, ...arg.templateSpans.map((s) => s.literal.text)].join('/'))) uncertain('fixture-references', 'dynamic-fixture-path', 'A fixture path template contains substitutions.', arg)
        continue
      }
      const text = staticLiteralText(arg)
      if (text === undefined || !FIXTURE_SEGMENT.test(text)) continue
      const parts = [text]
      let last: ts.Expression = arg
      let allStatic = true
      if (composing) {
        for (let j = i + 1; j < args.length; j++) {
          const next = staticLiteralText(args[j]!)
          if (next === undefined) { allStatic = false; break }
          parts.push(next)
          last = args[j]!
        }
      }
      if (!allStatic) { uncertain('fixture-references', 'dynamic-fixture-path', 'A fixture path continues with a non-literal segment.', arg); break }
      const joined = parts.join('/').replace(/\\/g, '/')
      facts.push({
        ...base, kind: 'fixture-reference', observationKind: 'fixture-basename', name: joined,
        span: auditSpanAt(sf, filePath, arg.getStart(sf), last.getEnd(), exact), value: joined.replace(/\/+$/, '').split('/').pop() ?? joined,
      })
      break
    }
  }
  // Classify only direct dot-call skip/only syntax. A computed key or a
  // modifier chain rooted in a runner may hide a relevant call. Bare aliases,
  // other dot calls, titles and embedded commands belong to the wider family.
  function checkModifierDomain(call: ts.CallExpression): void {
    const site = inspectDirectTestModifierCall(call)
    if (!site || !TEST_FUNCTIONS.has(site.root.text)) return
    const owner = declared.get(site.root.text)
    if (!site.modifier || (owner !== undefined && !(owner === 1 && qualifiedTestImports.has(site.root.text)))) {
      capabilities['direct-test-modifiers'] = 'partial'
    }
  }
  function visitTestCall(call: ts.CallExpression, callee: ts.Expression): boolean {
    let testName: string | undefined
    let modifier: 'skip' | 'only' | undefined
    if (ts.isIdentifier(callee)) {
      if (LEGACY_TEST_ALIASES.has(callee.text) && declared.get(callee.text) === undefined) {
        uncertain('test-observations', 'unsupported-test-alias', `The call ${callee.text}(...) is a test alias outside the supported profile.`, call)
        return false
      }
      if (TEST_FUNCTIONS.has(callee.text)) testName = callee.text
    } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && TEST_FUNCTIONS.has(callee.expression.text)) {
      testName = callee.expression.text
      if (callee.name.text === 'skip' || callee.name.text === 'only') modifier = callee.name.text
      else {
        // describe.each, it.concurrent, test.describe, ... are outside the supported profile.
        if (declared.get(testName) === undefined || importedTestNames.has(testName)) {
          uncertain('test-observations', 'unsupported-test-modifier', `${testName}.${callee.name.text}(...) is outside the supported test profile.`, call)
        }
        return false
      }
    }
    if (!testName) return false
    const owner = declared.get(testName)
    if (owner !== undefined && !(owner === 1 && importedTestNames.has(testName))) {
      uncertain('test-observations', 'test-call-shadowed', `${testName} is declared locally, so the call is not attributed to a test runner.`, call)
      return false
    }
    const title = call.arguments[0]
    if (modifier) pushLiteral('test-observation', modifier === 'skip' ? 'test-modifier-skip' : 'test-modifier-only', callee, testName)
    if (!title) return true
    const literal = staticLiteralText(title)
    if (literal !== undefined) pushLiteral('test-observation', 'test-title', title, testName, literal)
    else uncertain('test-observations', 'dynamic-test-title', `The title of ${testName}(...) is not a static string.`, title)
    return true
  }
  function visitProcessCall(call: ts.CallExpression, callee: ts.Expression): void {
    let fn: string | undefined
    if (ts.isIdentifier(callee) && uniquelyDeclared(callee.text)) fn = processNamed.get(callee.text)
    else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && processNamespaces.has(callee.expression.text) && uniquelyDeclared(callee.expression.text)) {
      if (PROCESS_FUNCTIONS.has(callee.name.text)) fn = callee.name.text
    } else if (ts.isElementAccessExpression(callee) && ts.isIdentifier(callee.expression) && processNamespaces.has(callee.expression.text)) {
      uncertain('process-observations', 'dynamic-process-target', 'A child_process member is invoked through a computed key.', call)
      return
    }
    if (!fn) return
    const target = call.arguments[0]
    const resolved = target ? resolveString(target) : ({ kind: 'dynamic' } as StaticString)
    if (resolved.kind === 'literal' || resolved.kind === 'binding') pushLiteral('process-observation', 'process-invocation', call, fn, resolved.text)
    else {
      pushLiteral('process-observation', 'process-invocation', call, fn)
      uncertain('process-observations', 'dynamic-process-target', `The command argument of ${fn}(...) is not a static string.`, target ?? call)
    }
    call.arguments.forEach((arg, index) => {
      const value = unwrapExpression(arg)
      if (ts.isObjectLiteralExpression(value)) {
        for (const property of value.properties) {
          if (ts.isSpreadAssignment(property)) uncertain('process-observations', 'unsupported-process-options', 'Spread options cannot be enumerated.', property)
          else if ((ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === 'shell') {
            const initializer = ts.isPropertyAssignment(property) ? unwrapExpression(property.initializer) : undefined
            if (initializer?.kind === ts.SyntaxKind.TrueKeyword) { attributedShell.add(property); pushLiteral('process-observation', 'process-option', property, 'shell', 'true') }
            else if (initializer?.kind !== ts.SyntaxKind.FalseKeyword) uncertain('process-observations', 'dynamic-process-option', 'The shell option is not a literal boolean.', property)
          }
        }
      } else if (index >= 1 && !ts.isArrayLiteralExpression(value) && !ts.isArrowFunction(value) && !ts.isFunctionExpression(value) && staticLiteralText(value) === undefined) {
        uncertain('process-observations', 'unresolved-process-options', 'A non-literal argument may carry process options.', arg)
      }
    })
  }

  const visit = (node: ts.Node): void => {
    // Identifier constants and registry objects (top-level declarations only).
    if (ts.isVariableStatement(node) && node.parent === sf) {
      const isConst = (node.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue
        const name = declaration.name.text
        if (isConst && IDENTIFIER_KEY.test(name)) registryValue(name, declaration.initializer, declaration.name)
        const init = unwrapExpression(declaration.initializer)
        // Registry membership cannot be established from a name alone: report the gap instead of inventing registry-id facts.
        if (isConst && REGISTRY_NAME.test(name) && ts.isObjectLiteralExpression(init) && init.properties.length > 0) {
          uncertain('identifier-literals', 'registry-membership-unsupported', `Keys of "${name}" are not observed as identifiers: registry membership is not established from a name.`, declaration.name)
        }
      }
    }
    // A literal shell: true outside a recognised child_process call is not attributed to a process call.
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === 'shell' && unwrapExpression(node.initializer).kind === ts.SyntaxKind.TrueKeyword && !attributedShell.has(node)) {
      uncertain('process-observations', 'unattributed-shell-option', 'A shell: true option appears outside a recognised child_process call.', node)
    }
    // Identifier-like object keys anywhere.
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && IDENTIFIER_KEY.test(node.name.text)) {
      registryValue(node.name.text, node.initializer, node)
    } else if (ts.isShorthandPropertyAssignment(node) && IDENTIFIER_KEY.test(node.name.text)) {
      registryValue(node.name.text, node.name, node)
    }

    // Module specifiers: fixture references and child_process literal accounting.
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      fixtureSpecifier(node.moduleSpecifier)
      if (CHILD_PROCESS_MODULES.has(node.moduleSpecifier.text)) cpLiterals++
      return
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      fixtureSpecifier(node.moduleReference.expression)
      if (isCp(node.moduleReference.expression)) cpLiterals++
      return
    }

    let enteredTest = false
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const required = requireOf(node)
      if (required) {
        fixtureSpecifier(required)
        if (CHILD_PROCESS_MODULES.has(required.text)) cpLiterals++
      }
      checkModifierDomain(node)
      enteredTest = visitTestCall(node, callee)
      visitProcessCall(node, callee)
      visitFixturePathCall(node, callee)
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'split' && node.arguments.length >= 1) {
        const literal = staticLiteralText(node.arguments[0]!)
        if (literal === '\n') pushLiteral('process-observation', 'newline-split', node, 'split', literal)
        else if (literal === '\\') pushLiteral('process-observation', 'path-separator-split', node, 'split', literal)
      }
    }
    // Embedded npm run commands inside string-like nodes.
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if ((testDepth > 0 || isTestFile) && !isModuleSpecifier(node)) {
        const matches = [...node.text.matchAll(NPM_RUN)]
        if (matches.length > 0) {
          if (isConcatenationOperand(node)) uncertain('test-observations', 'dynamic-test-command', 'A literal containing "npm run" is part of a concatenated command.', node)
          else for (const match of matches) pushLiteral('test-observation', 'embedded-test-command', node, `npm run ${match[1]}`, node.text)
        }
      }
      if (ts.isStringLiteral(node) && CHILD_PROCESS_MODULES.has(node.text) && !isModuleSpecifier(node) && !(ts.isCallExpression(node.parent) && requireOf(node.parent))) cpLiterals++
    } else if (ts.isTemplateExpression(node) && (testDepth > 0 || isTestFile)) {
      const staticText = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('')
      if (/\bnpm run\b/.test(staticText)) uncertain('test-observations', 'dynamic-test-command', 'A template with substitutions contains "npm run"; the command is not exact.', node)
    }

    if (enteredTest) testDepth++
    ts.forEachChild(node, visit)
    if (enteredTest) testDepth--
  }

  visit(sf)
  if (isTestFile && capabilities['fixture-references'] === 'complete') {
    // Parser-backed path literals cannot prove the absence of an arbitrary basename occurrence in raw test content.
    capabilities['fixture-references'] = 'partial'
    diagnostics.push({ code: 'fixture-text-occurrence-unavailable', message: 'Fixture references are parser-backed path literals only; raw basename text occurrences are not enumerated.', span: null })
  }
  if (cpLiterals > cpRecognized) uncertain('process-observations', 'unsupported-process-import', 'child_process is referenced in a form outside the top-level import/require profile.', sf)
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) current = current.expression
  return current
}

/** Exact text of a string literal or substitution-free template, otherwise undefined. */
function staticLiteralText(expression: ts.Expression): string | undefined {
  const value = unwrapExpression(expression)
  return ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value) ? value.text : undefined
}
