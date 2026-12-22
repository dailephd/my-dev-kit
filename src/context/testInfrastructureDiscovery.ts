/**
 * v1.10.1 Batch 3: bounded, conservative discovery of existing test infrastructure.
 *
 * Architectural note: this module was written while the indexer
 * (`discoverSourceFiles.ts`) excluded ".test."/".spec." paths from the symbol
 * index and code graph. Since v1.12.4 supported test files beneath a selected
 * source root are core-indexed, but this discovery path is kept as-is for
 * compatibility: it does not depend on test files being indexed. It performs a bounded,
 * read-only directory walk restricted to the index's own `sourceRoots`
 * (reusing `discoverSourceFiles.ts`'s ignored-directory list rather than a
 * second one) to find test-shaped files, then does a lightweight, bounded,
 * regex-based import-specifier scan (never executes/evaluates the file) to
 * resolve which already-indexed production/fixture/mock/factory files each
 * test file references. This is not a second index: nothing is persisted,
 * no symbols are extracted, and only test-shaped files are ever read.
 *
 * KIT-PYTEST-01: Python tests (pytest `test_*.py` / `*_test.py`) are related through the
 * AUTHENTICATED indexed Python import facts (`sourceAudit` import facts extracted by the Python
 * adapter's AST pass, cross-checked against the indexed `fileDeps` import edges) - no second Python
 * parser. The only Python text scan is a literal-only, comment/string-aware lexer for a
 * `AppTest.from_file("<literal>")` application-file reference, performed only for tests whose indexed
 * import bindings show Streamlit's `AppTest`. Nothing is executed or imported.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type ts from 'typescript'
import { discoverLauncherInvocations } from './launcherInvocations.js'
import { toForwardSlash } from '../io/pathUtils.js'
import { resolveRelativeSpecifier } from '../languages/typescript/resolveRelativeSpecifier.js'
import { CompiledSourceResolver, compiledWitnessMetadata, type CompiledSourceWitness } from '../languages/typescript/compiledSourceMap.js'
import { readSourceAuditEvidence, readSourceAuditFileBytes } from '../lookup/readSourceAuditEvidence.js'
import { extractFromSource } from '../symbol-index/symbolExtractor.js'
import { canonicalizeEvidenceIdentityPath } from './rawEvidenceIdentity.js'
import { TypeScriptAdapter } from '../languages/typescript/adapter.js'
import { DEFAULT_IGNORED_DIRECTORY_NAMES, DEFAULT_IGNORED_DIRECTORY_PREFIXES } from '../indexing/discoverSourceFiles.js'
import type { SymbolIndex } from '../symbol-index/types.js'
import type { CodeGraph } from '../graph/codeGraphTypes.js'
import { declarationNodeId, parseDeclarationNodeId } from '../symbol-index/declarationIdentity.js'
import { isFactoryLike, isFixtureLike, isMockLike, isSetupLike, isTestLike } from './evidenceClassification.js'
import type {
  ContextRole,
  EvidenceItemRef,
  PackageScriptEvidenceEntry,
  RequestedEvidenceKind,
  ResponsibilityTestScript,
  TestCommandInvocationStep,
  TestCommandEvidenceEntry,
  TestConfigurationEvidenceEntry,
  UnresolvedEvidenceItem,
} from './types.js'

/** v1.12.6 Batch 2: the pure resolver moved to `languages/typescript/resolveRelativeSpecifier.ts`; re-exported here so existing consumers are unchanged. */
export { resolveRelativeSpecifier }

export interface BoundedList<T> {
  /** Complete bounded discovery inventory used by the downstream shared allocator.
   * This field is internal and is never serialized into a context capsule/audit. */
  candidates: T[]
  items: T[]
  availableCount: number
  limit: number
  truncated: boolean
  droppedCount: number
}

function bound<T>(sorted: T[], limit: number): BoundedList<T> {
  const items = sorted.slice(0, limit)
  return {
    candidates: sorted,
    items,
    availableCount: sorted.length,
    limit,
    truncated: sorted.length > limit,
    droppedCount: Math.max(0, sorted.length - limit),
  }
}

export const DEFAULT_TEST_INFRA_LIMITS = {
  relatedTests: 20,
  fixtures: 20,
  factories: 15,
  mocks: 15,
  setupFiles: 10,
  testConfigurations: 10,
  packageScripts: 12,
  testCommands: 8,
} as const

export type TestInfraLimits = typeof DEFAULT_TEST_INFRA_LIMITS

export interface DiscoverTestInfrastructureOptions {
  codeGraph?: CodeGraph
  role: ContextRole | null
  symbolIndex: SymbolIndex
  /** Production file paths (project-relative, forward-slash) the caller wants related evidence for. */
  filesOfInterest: string[]
  /** Exact production declaration IDs (legacy or B02-qualified). */
  symbolsOfInterest: string[]
  requestedEvidenceKinds: RequestedEvidenceKind[]
  repoRoot: string
  indexDir?: string
  limits?: Partial<TestInfraLimits>
}

export interface DiscoverTestInfrastructureResult {
  relatedTests: BoundedList<EvidenceItemRef>
  fixtures: BoundedList<EvidenceItemRef>
  factories: BoundedList<EvidenceItemRef>
  mocks: BoundedList<EvidenceItemRef>
  setupFiles: BoundedList<EvidenceItemRef>
  testConfigurations: BoundedList<TestConfigurationEvidenceEntry>
  packageScripts: BoundedList<PackageScriptEvidenceEntry>
  testCommands: BoundedList<TestCommandEvidenceEntry>
  unresolved: UnresolvedEvidenceItem[]
  warnings: string[]
}

const MAX_SCANNED_TEST_FILES = 400
const MAX_READ_BYTES = 400_000

function isIgnoredDirName(name: string): boolean {
  if ((DEFAULT_IGNORED_DIRECTORY_NAMES as readonly string[]).includes(name)) return true
  return (DEFAULT_IGNORED_DIRECTORY_PREFIXES as readonly string[]).some((prefix) => name.startsWith(prefix))
}

/** Bounded, read-only directory walk restricted to the index's own `sourceRoots`,
 * reusing the indexer's own ignored-directory list. Only collects paths matching
 * `isTestLike` — never parses, indexes, or persists anything. */
function listTestShapedFiles(repoRoot: string, sourceRoots: string[]): string[] {
  const results = new Set<string>()
  const roots = sourceRoots.length > 0 ? sourceRoots : ['.']

  function walk(dir: string): void {
    if (results.size >= MAX_SCANNED_TEST_FILES) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      if (results.size >= MAX_SCANNED_TEST_FILES) return
      if (entry.isDirectory()) {
        if (isIgnoredDirName(entry.name)) continue
        walk(path.join(dir, entry.name))
      } else if (entry.isFile()) {
        const relPath = toForwardSlash(path.relative(repoRoot, path.join(dir, entry.name)))
        if (isTestLike(relPath) || isPythonTestFile(relPath)) results.add(relPath)
      }
    }
  }

  for (const root of roots) walk(path.resolve(repoRoot, root))
  return [...results].sort()
}

function readBoundedText(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > MAX_READ_BYTES) return null
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

interface ImportClause {
  specifier: string
  names: string[]
}

// Consume comments and quoted text before considering an import declaration.
// Captures are populated only for static import syntax, never dynamic import().
const IMPORT_CLAUSE_PATTERN = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\bimport\s+(?:(?:type\s+)?([^'";]*?)\s*from\s*)?['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)/g

/** Bounded, regex-based import-specifier scan. Never parses/evaluates the file as code. */
function extractImportClauses(text: string): ImportClause[] {
  const results: ImportClause[] = []
  IMPORT_CLAUSE_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = IMPORT_CLAUSE_PATTERN.exec(text))) {
    if (match[2] === undefined && match[3] === undefined) continue
    const clause = (match[1] ?? '').trim()
    const specifier = match[2] ?? match[3]
    const names: string[] = []
    const braceMatch = /\{([^}]*)\}/.exec(clause)
    if (braceMatch) {
      for (const part of braceMatch[1].split(',')) {
        const trimmed = part.trim()
        if (!trimmed) continue
        const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(trimmed)
        names.push(asMatch ? asMatch[1] : (trimmed.split(/\s+/)[0] ?? trimmed))
      }
    }
    // A default import's local spelling is not an exported declaration name.
    results.push({ specifier, names })
  }
  return results
}

interface TestFileAnalysis {
  testPath: string
  resolvedImports: Array<{ path: string; names: string[]; line?: number; viaPackageSubmodule?: boolean; compiled?: CompiledSourceWitness }>
  /** KIT-PYTEST-01: present only for Python tests. */
  python?: {
    /** Literal Streamlit AppTest.from_file application-file references resolved to exactly one indexed file. */
    literalReferences: Array<{ path: string; line: number; base: 'repository-root' | 'caller-directory'; call: string }>
    /** Bounded human-readable notes for imports/literals that could not be resolved uniquely. */
    unresolved: string[]
  }
}

/** pytest default discovery naming: `test_*.py` and `*_test.py`. */
const PYTHON_TEST_FILE_PATTERN = /(^|\/)(test_[^/]+|[^/]+_test)\.py$/

export function isPythonTestFile(filePath: string): boolean {
  return PYTHON_TEST_FILE_PATTERN.test(filePath)
}

type IndexedFile = SymbolIndex['files'][number]

interface IndexedPythonImportFact {
  kind?: string
  extractionMethod?: string
  sourceSpecifier?: string
  importedNames?: string[]
  importResolution?: string
  targetPaths?: string[]
  span?: { startLine?: number }
}

interface IndexedImportBinding {
  localName?: string
  importedName?: string
  sourceSpecifier?: string
}

/** Python lexical token (comments and whitespace are dropped; strings carry their static value). */
interface PythonToken {
  kind: 'ident' | 'string' | 'punct'
  text: string
  line: number
  /** For strings: false when the literal is not a plain static string (f-string, bytes, unterminated). */
  plainString?: boolean
}

/** Minimal comment/string-aware Python tokenizer. Bounded by the caller's file-size limit; never evaluates anything. */
function tokenizePython(text: string): PythonToken[] {
  const tokens: PythonToken[] = []
  let i = 0
  let line = 1
  const n = text.length
  while (i < n) {
    const ch = text[i]
    if (ch === '\n') { line++; i++; continue }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f') { i++; continue }
    if (ch === '#') { while (i < n && text[i] !== '\n') i++; continue }
    const prefix = /^([rRuUbBfF]{1,2})(?=["'])/.exec(text.slice(i, i + 3))
    if (ch === '"' || ch === "'" || prefix) {
      const flags = prefix ? prefix[1].toLowerCase() : ''
      i += flags.length
      const quote = text[i]
      const triple = text.startsWith(quote.repeat(3), i)
      const delimiter = triple ? quote.repeat(3) : quote
      const startLine = line
      i += delimiter.length
      let value = ''
      let terminated = false
      while (i < n) {
        if (text.startsWith(delimiter, i)) { i += delimiter.length; terminated = true; break }
        const c = text[i]
        if (c === '\\' && i + 1 < n) {
          value += c + text[i + 1]
          if (text[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (c === '\n') {
          if (!triple) break
          line++
        }
        value += c
        i++
      }
      const plain = terminated && !/[bf]/.test(flags) && !value.includes('\\')
      tokens.push({ kind: 'string', text: value, line: startLine, plainString: plain })
      continue
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i, i + 128))
    if (ident) { tokens.push({ kind: 'ident', text: ident[0], line }); i += ident[0].length; continue }
    tokens.push({ kind: 'punct', text: ch, line })
    i++
  }
  return tokens
}

/**
 * Finds `<receiver>.from_file(<plain string literal>[, ...])` / `from_file(script_path=<literal>)` calls.
 * A literal is returned only when it is the complete argument (no implicit concatenation, f-string, bytes or
 * expression). Everything else is counted as dynamic and never produces a path.
 */
export function findAppTestFileLiterals(text: string, receivers: ReadonlySet<string>): { literals: Array<{ value: string; line: number; call: string }>; dynamicCalls: number } {
  const tokens = tokenizePython(text)
  const literals: Array<{ value: string; line: number; call: string }> = []
  let dynamicCalls = 0
  for (let k = 0; k + 4 < tokens.length; k++) {
    const t = tokens[k]
    if (t.kind !== 'ident' || !receivers.has(t.text)) continue
    if (tokens[k - 1]?.text === '.') continue
    if (tokens[k + 1].text !== '.' || tokens[k + 2].text !== 'from_file' || tokens[k + 3].text !== '(') continue
    let a = k + 4
    if (tokens[a]?.kind === 'ident' && tokens[a].text === 'script_path' && tokens[a + 1]?.text === '=') a += 2
    const arg = tokens[a]
    const after = tokens[a + 1]
    if (arg?.kind === 'string' && arg.plainString && (after?.text === ',' || after?.text === ')')) {
      literals.push({ value: arg.text, line: t.line, call: `${t.text}.from_file` })
    } else {
      dynamicCalls++
    }
  }
  return { literals, dynamicCalls }
}

/** Resolves a static application-file literal to indexed paths: repository-root and caller-directory bases. */
export function resolveAppFileLiteral(literal: string, testPath: string, knownPaths: ReadonlySet<string>): Array<{ path: string; base: 'repository-root' | 'caller-directory' }> {
  if (!literal || literal.includes('\\') || literal.includes('\0') || literal.startsWith('/') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(literal)) return []
  if (literal.split('/').includes('..')) return []
  const found = new Map<string, 'repository-root' | 'caller-directory'>()
  const rootRelative = path.posix.normalize(literal)
  if (knownPaths.has(rootRelative)) found.set(rootRelative, 'repository-root')
  const callerRelative = path.posix.normalize(path.posix.join(path.posix.dirname(testPath), literal))
  if (knownPaths.has(callerRelative) && !found.has(callerRelative)) found.set(callerRelative, 'caller-directory')
  return [...found.entries()].map(([p, base]) => ({ path: p, base })).sort((a, b) => a.path.localeCompare(b.path))
}

const MAX_PYTHON_UNRESOLVED_NOTES_PER_TEST = 3

/**
 * Relates one Python test to indexed production files using ONLY authenticated indexed evidence:
 * resolved-local Python import facts that are also present as indexed file-dependency edges. Ambiguous or
 * unresolved imports are never guessed; they are reported as unresolved notes.
 */
function analyzePythonTest(options: {
  testPath: string
  repoRoot: string
  entry: IndexedFile | undefined
  filesByPath: ReadonlyMap<string, IndexedFile>
  knownPaths: ReadonlySet<string>
  dependencies: ReadonlySet<string>
}): NonNullable<TestFileAnalysis['python']> & { resolvedImports: TestFileAnalysis['resolvedImports'] } {
  const { testPath, repoRoot, entry, filesByPath, knownPaths, dependencies } = options
  const resolvedImports: TestFileAnalysis['resolvedImports'] = []
  const unresolved: string[] = []
  const literalReferences: NonNullable<TestFileAnalysis['python']>['literalReferences'] = []
  const note = (message: string): void => {
    if (unresolved.length < MAX_PYTHON_UNRESOLVED_NOTES_PER_TEST) unresolved.push(message)
  }
  if (!entry) return { resolvedImports, literalReferences, unresolved }

  const facts = ((entry as unknown as { sourceAudit?: { facts?: unknown[] } }).sourceAudit?.facts ?? []) as IndexedPythonImportFact[]
  for (const fact of facts) {
    if (fact.kind !== 'import' || fact.extractionMethod !== 'python-ast') continue
    const specifier = fact.sourceSpecifier ?? ''
    const line = fact.span?.startLine
    if (fact.importResolution === 'ambiguous') {
      note(`import "${specifier}"${line ? ` (line ${line})` : ''} is ambiguous among indexed files; no relationship was inferred.`)
      continue
    }
    if (fact.importResolution !== 'resolved-local') continue
    const targets = fact.targetPaths ?? []
    if (targets.length !== 1) {
      note(`import "${specifier}"${line ? ` (line ${line})` : ''} resolved to ${targets.length} indexed files; no relationship was inferred.`)
      continue
    }
    const target = targets[0]
    // Authentication: the resolved target must be an indexed file with an indexed import edge from this test.
    if (target === testPath || !knownPaths.has(target) || !dependencies.has(`${testPath}\0${target}`)) continue
    const names = (fact.importedNames ?? []).filter((name) => name !== '*')
    resolvedImports.push({ path: target, names, ...(line !== undefined ? { line } : {}) })
    // `from package import submodule`: the index resolves only the package __init__; an indexed submodule of
    // the same name is the imported module unless the package itself declares that name (attribute wins).
    if (path.posix.basename(target) === '__init__.py') {
      const dir = path.posix.dirname(target)
      const join = (name: string): string => (dir === '.' ? name : `${dir}/${name}`)
      const init = filesByPath.get(target)
      for (const name of names) {
        if (init?.symbols.some((symbol) => !symbol.ownerKey && symbol.name === name)) continue
        const candidates = [join(`${name}.py`), join(`${name}/__init__.py`)].filter((candidate) => knownPaths.has(candidate) && candidate !== testPath)
        if (candidates.length === 1) resolvedImports.push({ path: candidates[0], names: [], ...(line !== undefined ? { line } : {}), viaPackageSubmodule: true })
        else if (candidates.length > 1) note(`from-import of "${name}" from "${specifier}" matches both a module file and a package; no relationship was inferred.`)
      }
    }
  }

  // Literal Streamlit AppTest.from_file(...) references: only when indexed bindings show Streamlit's AppTest.
  const bindings = ((entry as unknown as { importBindings?: IndexedImportBinding[] }).importBindings ?? [])
  const receivers = new Set(
    bindings
      .filter((b) => b.importedName === 'AppTest' && (b.sourceSpecifier ?? '').startsWith('streamlit') && b.localName)
      .map((b) => b.localName as string)
  )
  if (receivers.size > 0) {
    const text = readBoundedText(path.join(repoRoot, testPath))
    if (text !== null) {
      const { literals, dynamicCalls } = findAppTestFileLiterals(text, receivers)
      if (dynamicCalls > 0) note(`${dynamicCalls} AppTest.from_file call(s) do not use a static string literal; no relationship was inferred.`)
      for (const literal of literals) {
        const resolved = resolveAppFileLiteral(literal.value, testPath, knownPaths)
        if (resolved.length === 1) literalReferences.push({ path: resolved[0].path, line: literal.line, base: resolved[0].base, call: literal.call })
        else if (resolved.length > 1) note(`AppTest.from_file literal "${literal.value}" (line ${literal.line}) matches ${resolved.length} indexed files; no relationship was inferred.`)
        else note(`AppTest.from_file literal "${literal.value}" (line ${literal.line}) does not resolve to an indexed file.`)
      }
    }
  }
  return { resolvedImports, literalReferences, unresolved }
}

/** One bounded read+scan pass per test-shaped file, reused by related-test, fixture,
 * factory, mock, and setup-fallback discovery so each file is only read once. */
function analyzeTestShapedFiles(options: { repoRoot: string; sourceRoots: string[]; knownPaths: Set<string>; symbolIndex: SymbolIndex; indexDir?: string }): TestFileAnalysis[] {
  const { repoRoot, sourceRoots, knownPaths } = options
  const testPaths = listTestShapedFiles(repoRoot, sourceRoots)
  const analyses: TestFileAnalysis[] = []
  const configured = new TypeScriptAdapter(repoRoot)
  let audit: ReturnType<typeof readSourceAuditEvidence> | undefined
  let indexed: Map<string, NonNullable<typeof audit>['files'][number]> | undefined
  const compiled = options.indexDir && new CompiledSourceResolver(repoRoot, file => {
    if (!knownPaths.has(file)) return undefined
    if (!audit) {
      audit = readSourceAuditEvidence(options.indexDir!)
      if (canonicalizeEvidenceIdentityPath(audit.source.projectRoot) !== canonicalizeEvidenceIdentityPath(repoRoot))
        throw new Error('compiled source audit root does not match')
      indexed = new Map(audit.files.map(entry => [entry.path, entry]))
    }
    const entry = indexed?.get(file)
    return entry?.contentSha256 ? readSourceAuditFileBytes(audit, entry, MAX_READ_BYTES) : undefined
  })
  const selected = [...knownPaths]
  const dependencies = new Set((options.symbolIndex.graph?.fileDeps ?? []).filter(e => e.kind === 'import').map(e => `${e.from}\0${e.to}`))
  const filesByPath = new Map(options.symbolIndex.files.map((file) => [file.path, file] as const))
  for (const testPath of testPaths) {
    if (isPythonTestFile(testPath) && !isTestLike(testPath)) {
      const python = analyzePythonTest({ testPath, repoRoot, entry: filesByPath.get(testPath), filesByPath, knownPaths, dependencies })
      analyses.push({ testPath, resolvedImports: python.resolvedImports, python: { literalReferences: python.literalReferences, unresolved: python.unresolved } })
      continue
    }
    const text = readBoundedText(path.join(repoRoot, testPath))
    if (text === null) continue
    const resolvedImports: TestFileAnalysis['resolvedImports'] = []
    const clauses = extractImportClauses(text)
    const hasCompiledCandidate = clauses.some(({ specifier }) => /^\.{1,2}\//.test(specifier) &&
      /\.(?:[cm]?js|jsx)$/.test(specifier) && !resolveRelativeSpecifier(testPath, specifier, knownPaths))
    const staticBindings = compiled && hasCompiledCandidate ? extractFromSource(testPath, text).importBindings ?? [] : []
    for (const clause of clauses) {
      if (!clause.specifier.startsWith('.')) {
        const target = configured.resolveImportToFile(clause.specifier, testPath, selected)
        if (target && target !== testPath && dependencies.has(`${testPath}\0${target}`)) resolvedImports.push({ path: target, names: clause.names })
        continue
      }
      const resolved = resolveRelativeSpecifier(testPath, clause.specifier, knownPaths)
      if (resolved && resolved !== testPath) {
        const base = toForwardSlash(path.posix.normalize(path.posix.join(path.posix.dirname(testPath), clause.specifier)))
        // Extensionless resolution must not select one of competing physical sources.
        const extension = path.posix.extname(base)
        const candidatePaths = !extension
          ? ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'].map((suffix) => base + suffix)
          : extension === '.js' && !knownPaths.has(base)
            ? [base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx']
            : [resolved]
        const candidates = candidatePaths.filter((p) => knownPaths.has(p))
        if (candidates.length === 1) resolvedImports.push({ path: resolved, names: clause.names })
      }
    }
    for (const specifier of new Set(staticBindings.map(binding => binding.sourceSpecifier))) {
      if (resolveRelativeSpecifier(testPath, specifier, knownPaths)) continue
      const witness = compiled ? compiled.resolve(testPath, specifier) : undefined
      if (!witness || witness.path === testPath) continue
      const bindings = staticBindings.filter(binding => binding.sourceSpecifier === specifier)
      const demanded = bindings.filter(binding => binding.importedName && binding.importedName !== '*')
      const names = demanded.map(binding => binding.importedName).filter(name => witness.names.includes(name))
      if (demanded.length && !names.length) continue
      resolvedImports.push({ path: witness.path, names, line: bindings[0]?.startLine, compiled: witness })
    }
    analyses.push({ testPath, resolvedImports })
  }
  return analyses
}

interface RelatedTestMatch {
  testPath: string
  relationship: 'references-selected-production-symbol' | 'imports-selected-production-file' | 'references-selected-production-file-literal'
  basis: string[]
  /** KIT-PYTEST-01: 'python' for tests related through indexed Python evidence; absent for the JS/TS import scan. */
  language?: 'python'
  /** Lowest 1-based source line of the evidencing import/literal in the test file, when known. */
  line?: number
  /** Imports derived through a package submodule (from package import module), when any. */
  packageSubmoduleBasis?: string[]
  /** Literal application-file references (`path:line`), when any. */
  literalReferences?: string[]
  compiled?: CompiledSourceWitness
}

/**
 * Rank compact related-test references for bounded selection.
 *
 * Discovery relationships are request-scoped rather than responsibility-specific:
 * `testResponsibilityRefs` is intentionally only a string-ID contract, so assigning
 * a particular test to a particular responsibility would fabricate semantics. The
 * honest coverage signal available here is the set of changed/focus symbols or files
 * each test imports. Greedily retain references that add previously unseen request
 * evidence before redundant references, then prefer direct symbol references and
 * stable paths. This order matters only when the real aggregate bound overflows.
 */
const RELATIONSHIP_RANK: Record<RelatedTestMatch['relationship'], number> = {
  'references-selected-production-symbol': 0,
  'imports-selected-production-file': 1,
  'references-selected-production-file-literal': 2,
}

function rankRelatedTestMatches(matches: RelatedTestMatch[]): RelatedTestMatch[] {
  const remaining = [...matches]
  const selected: RelatedTestMatch[] = []
  const coveredBasis = new Set<string>()

  while (remaining.length > 0) {
    remaining.sort((a, b) => {
      const aNew = a.basis.filter((basis) => !coveredBasis.has(basis)).length
      const bNew = b.basis.filter((basis) => !coveredBasis.has(basis)).length
      return (
        bNew - aNew ||
        (RELATIONSHIP_RANK[a.relationship] - RELATIONSHIP_RANK[b.relationship]) ||
        a.testPath.localeCompare(b.testPath)
      )
    })
    const next = remaining.shift()
    if (!next) break
    selected.push(next)
    for (const basis of next.basis) coveredBasis.add(basis)
  }

  return selected
}

/** Resolve requested identities against unique exported declarations, retaining exact IDs. */
function symbolsOfInterestByPath(symbolsOfInterest: string[], index: SymbolIndex): Map<string, Map<string, string>> {
  const byPath = new Map<string, Map<string, string>>()
  for (const id of symbolsOfInterest) {
    const parsed = parseDeclarationNodeId(id)
    if (!parsed) continue
    const { filePath, symbolName: name } = parsed
    const set = byPath.get(filePath) ?? new Map<string, string>()
    byPath.set(filePath, set)
    // An imported name does not establish a lexical member export. The owner
    // encoded by B02 remains authoritative when display metadata is absent.
    if (parsed.ownerKey && parsed.ownerKey !== 'jsdoc/typedef') continue
    const symbols = index.files.find((f) => f.path === filePath)?.symbols ?? []
    const matches = symbols.filter((s) => s.name === name && s.exported && (!s.qualifiedName || s.qualifiedName === name))
    if (matches.length === 1 && declarationNodeId(filePath, matches[0]) === id) set.set(name, id)
  }
  return byPath
}

/**
 * Discovers related tests via a bounded import-specifier scan only (TST-B3-007/008):
 * a test file either imports a symbol-of-interest by name from a file of interest, or
 * imports a file of interest at all. A file under `tests/`/`__tests__` with neither
 * relationship is never included (TST-B3-009).
 */
function findRelatedTests(options: {
  analyses: TestFileAnalysis[]
  filesOfInterestSet: Set<string>
  symbolsByPath: Map<string, Map<string, string>>
}): RelatedTestMatch[] {
  const { analyses, filesOfInterestSet, symbolsByPath } = options
  const matches: RelatedTestMatch[] = []

  for (const analysis of analyses) {
    const symbolBasis = new Set<string>()
    const fileBasis = new Set<string>()
    const submoduleBasis = new Set<string>()
    const lines: number[] = []
    let compiled: CompiledSourceWitness | undefined
    for (const imp of analysis.resolvedImports) {
      const wantedNames = symbolsByPath.get(imp.path)
      let matched = false
      if (wantedNames) {
        for (const name of imp.names) {
          const id = wantedNames.get(name)
          if (id) { symbolBasis.add(id); matched = true }
        }
      }
      // A file-level match is also evidence in its own right (a symbol-of-interest
      // implies its containing file is of interest too, even when the caller only
      // supplied `focusSymbols`/`changedSymbols` and no `focusFiles`/`changedFiles`).
      if (filesOfInterestSet.has(imp.path) || wantedNames) {
        fileBasis.add(imp.path)
        matched = true
        if (imp.viaPackageSubmodule) submoduleBasis.add(imp.path)
      }
      if (matched && imp.line !== undefined) lines.push(imp.line)
      if (matched && imp.compiled) compiled ??= imp.compiled
    }
    const literalBasis = new Map<string, string>()
    for (const ref of analysis.python?.literalReferences ?? []) {
      if (filesOfInterestSet.has(ref.path) || symbolsByPath.has(ref.path)) {
        literalBasis.set(ref.path, `${ref.path}:${ref.line}`)
        lines.push(ref.line)
      }
    }
    const extra = {
      ...(analysis.python ? { language: 'python' as const } : {}),
      ...(compiled ? { compiled } : {}),
      ...(lines.length > 0 ? { line: Math.min(...lines) } : {}),
      ...(submoduleBasis.size > 0 ? { packageSubmoduleBasis: [...submoduleBasis].sort() } : {}),
      ...(literalBasis.size > 0 ? { literalReferences: [...literalBasis.values()].sort() } : {}),
    }
    if (symbolBasis.size > 0) {
      matches.push({ testPath: analysis.testPath, relationship: 'references-selected-production-symbol', basis: [...symbolBasis].sort(), ...extra })
    } else if (fileBasis.size > 0) {
      matches.push({ testPath: analysis.testPath, relationship: 'imports-selected-production-file', basis: [...fileBasis].sort(), ...extra })
    } else if (literalBasis.size > 0) {
      matches.push({ testPath: analysis.testPath, relationship: 'references-selected-production-file-literal', basis: [...literalBasis.keys()].sort(), ...extra })
    }
  }

  return rankRelatedTestMatches(matches)
}

const MAX_PYTHON_UNRESOLVED_WARNINGS = 5

function relatedTestProvenance(match: RelatedTestMatch): string {
  if (match.compiled) return 'typescript-external-source-map:static-import'
  if (match.relationship === 'references-selected-production-file-literal') return 'python-literal-app-file:AppTest.from_file'
  const prefix = match.language === 'python' ? 'python-indexed-import' : 'import-specifier-scan'
  return match.relationship === 'references-selected-production-symbol' ? `${prefix}:named-import` : `${prefix}:import`
}

function toEvidenceItem(options: {
  path: string
  itemKind: EvidenceItemRef['itemKind']
  relationship: string
  basis: string
  provenance: string
  line?: number
  metadata?: Record<string, string | number | boolean | null>
}): EvidenceItemRef {
  return {
    id: options.path,
    itemKind: options.itemKind,
    path: options.path,
    sourceLocation: options.line !== undefined ? { filePath: options.path, line: options.line } : { filePath: options.path },
    relationship: options.relationship,
    basis: options.basis,
    provenance: options.provenance,
    ...(options.metadata ? { metadata: options.metadata } : {}),
  }
}

/** Files imported (per the bounded import-specifier scan) by any of the given related
 * test paths, matching `predicate`. */
function importedByRelatedTests(options: {
  analyses: TestFileAnalysis[]
  relatedTestPathsSet: Set<string>
  predicate: (p: string) => boolean
}): Map<string, string[]> {
  const { analyses, relatedTestPathsSet, predicate } = options
  const matched = new Map<string, string[]>()
  for (const analysis of analyses) {
    if (!relatedTestPathsSet.has(analysis.testPath)) continue
    for (const imp of analysis.resolvedImports) {
      if (!predicate(imp.path)) continue
      const importedBy = matched.get(imp.path) ?? []
      importedBy.push(analysis.testPath)
      matched.set(imp.path, importedBy)
    }
  }
  return matched
}

const CONFIG_FILENAME_RULES: ReadonlyArray<{ pattern: RegExp; framework: string; supported: boolean }> = [
  { pattern: /^vitest\.config\.(ts|js|mjs|cjs)$/i, framework: 'vitest', supported: true },
  { pattern: /^vite\.config\.(ts|js|mjs|cjs)$/i, framework: 'vitest', supported: true },
  { pattern: /^jest\.config\.(ts|js|cjs|json)$/i, framework: 'jest', supported: false },
  { pattern: /^\.mocharc(\.json|\.ya?ml|\.js|\.cjs)?$/i, framework: 'mocha', supported: false },
  { pattern: /^pytest\.ini$/i, framework: 'pytest', supported: false },
  { pattern: /^tox\.ini$/i, framework: 'tox', supported: false },
]

function extractStringArray(source: string, key: string): string[] {
  const re = new RegExp(`${key}\\s*:\\s*\\[([^\\]]*)\\]`)
  const match = re.exec(source)
  if (!match) return []
  return [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
}

function extractNumber(source: string, key: string): number | undefined {
  const match = new RegExp(`${key}\\s*:\\s*(\\d+)`).exec(source)
  return match ? Number(match[1]) : undefined
}

function extractString(source: string, key: string): string | undefined {
  const match = new RegExp(`${key}\\s*:\\s*['"]([^'"]+)['"]`).exec(source)
  return match?.[1]
}

/** Bounded, regex-based Vitest config field extraction. Never evaluates the config file. */
function parseVitestConfigFields(source: string): TestConfigurationEvidenceEntry['fields'] {
  const fields: TestConfigurationEvidenceEntry['fields'] = {}
  const include = extractStringArray(source, 'include')
  const exclude = extractStringArray(source, 'exclude')
  const setupFiles = extractStringArray(source, 'setupFiles')
  const testTimeout = extractNumber(source, 'testTimeout')
  const hookTimeout = extractNumber(source, 'hookTimeout')
  const maxWorkers = extractNumber(source, 'maxWorkers')
  const environment = extractString(source, 'environment')
  if (include.length > 0) fields.include = include
  if (exclude.length > 0) fields.exclude = exclude
  if (setupFiles.length > 0) fields.setupFiles = setupFiles
  if (testTimeout !== undefined) fields.testTimeout = testTimeout
  if (hookTimeout !== undefined) fields.hookTimeout = hookTimeout
  if (maxWorkers !== undefined) fields.maxWorkers = maxWorkers
  if (environment !== undefined) fields.environment = environment
  return fields
}

function readTextIfExists(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

function discoverTestConfigurations(repoRoot: string): { entries: TestConfigurationEvidenceEntry[]; warnings: string[] } {
  const entries: TestConfigurationEvidenceEntry[] = []
  const warnings: string[] = []
  let dirEntries: string[]
  try {
    dirEntries = fs.readdirSync(repoRoot)
  } catch {
    return { entries, warnings }
  }

  for (const name of [...dirEntries].sort()) {
    const rule = CONFIG_FILENAME_RULES.find((r) => r.pattern.test(name))
    if (!rule) continue
    const fullPath = path.join(repoRoot, name)
    let isFile = false
    try {
      isFile = fs.statSync(fullPath).isFile()
    } catch {
      isFile = false
    }
    if (!isFile) continue

    const text = readTextIfExists(fullPath) ?? ''
    // vite.config.* only counts as a test configuration when it actually has a `test:` block.
    if (/^vite\.config\./i.test(name) && !/\btest\s*:/.test(text)) continue

    if (rule.supported) {
      entries.push({
        path: toForwardSlash(path.relative(repoRoot, fullPath)),
        framework: rule.framework,
        supported: true,
        fields: parseVitestConfigFields(text),
        warnings: [],
      })
    } else {
      const warning = `Detected a possible "${rule.framework}" test configuration at "${toForwardSlash(path.relative(repoRoot, fullPath))}", but this batch only implements Vitest configuration discovery; framework support is unresolved.`
      warnings.push(warning)
      entries.push({
        path: toForwardSlash(path.relative(repoRoot, fullPath)),
        framework: rule.framework,
        supported: false,
        fields: {},
        warnings: [warning],
      })
    }
  }

  entries.sort((a, b) => a.path.localeCompare(b.path))
  if (entries.length > 1) {
    warnings.push(
      `Multiple test-configuration files were detected (${entries.map((e) => e.path).join(', ')}); ambiguity was preserved and no configuration was arbitrarily selected as authoritative.`
    )
  }
  return { entries, warnings }
}

const RELEVANT_SCRIPT_NAME_PATTERN = /^(test|typecheck|build|verify|docs?|documentation|benchmark|security)/i

function discoverPackageScripts(pkg: { scripts?: Record<string, unknown> }, packageJsonPath: string): PackageScriptEvidenceEntry[] {
  const entries: PackageScriptEvidenceEntry[] = []
  for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
    if (typeof command !== 'string') continue
    if (!RELEVANT_SCRIPT_NAME_PATTERN.test(name)) continue
    entries.push({
      name,
      command,
      reason: `Script name "${name}" matches the test/verification-relevant naming convention.`,
      packageJsonPath,
    })
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  return entries
}

function detectFramework(command: string): string | null {
  if (/\bvitest\b/i.test(command)) return 'vitest'
  if (/\bjest\b/i.test(command)) return 'jest'
  if (/\bmocha\b/i.test(command)) return 'mocha'
  if (/\bpytest\b/i.test(command)) return 'pytest'
  return null
}

const VITEST_RUN_COMMAND_PATTERN = /^(npx\s+)?vitest\s+run\b/i

const MAKEFILE_NAMES = ['Makefile', 'makefile', 'GNUmakefile']

/** v1.12.3 Batch 3: bounded, static discovery of an explicit `test` target's recipe
 * command in a repository Makefile — the Makefile equivalent of a package.json
 * "test" script, and the smallest grounded source needed to stop treating Python
 * (and other non-npm) repositories as always command-less. The target's first
 * non-empty tab-indented recipe line is used verbatim; nothing is inferred from
 * `tests/`/`test_*.py` file presence, and no command is fabricated when no `test`
 * target exists. Never executed. */
function discoverMakefileTestCommand(repoRoot: string): { commandText: string; commandSource: string } | null {
  for (const name of MAKEFILE_NAMES) {
    const fullPath = path.join(repoRoot, name)
    const text = readTextIfExists(fullPath)
    if (text === null) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (!/^test\s*:(?!=)/.test(lines[i])) continue
      for (let j = i + 1; j < lines.length; j++) {
        const recipeLine = lines[j]
        if (!recipeLine || !recipeLine.startsWith('\t')) break
        const command = recipeLine.slice(1).trim()
        if (command.length === 0) continue
        return {
          commandText: command,
          commandSource: `Makefile target "test" (${toForwardSlash(path.relative(repoRoot, fullPath) || name)})`,
        }
      }
      return null
    }
  }
  return null
}

function deriveTestCommands(options: {
  role: ContextRole | null
  packageScripts: PackageScriptEvidenceEntry[]
  relatedTestPaths: string[]
  repoRoot: string
}): { commands: TestCommandEvidenceEntry[]; unresolved: UnresolvedEvidenceItem[] } {
  const { role, packageScripts, relatedTestPaths, repoRoot } = options
  const commands: TestCommandEvidenceEntry[] = []
  const unresolved: UnresolvedEvidenceItem[] = []

  const testScript = packageScripts.find((s) => s.name === 'test')
  if (!testScript) {
    const makefileCommand = discoverMakefileTestCommand(repoRoot)
    if (makefileCommand) {
      commands.push({
        commandText: makefileCommand.commandText,
        commandSource: makefileCommand.commandSource,
        testFiles: [],
        framework: detectFramework(makefileCommand.commandText),
        scope: 'full-project',
        basis: 'Verbatim recipe command from Makefile target "test".',
      })
      return { commands, unresolved }
    }
    unresolved.push({
      evidenceKind: 'test-commands',
      role,
      basis: 'package.json scripts, Makefile',
      reason: 'No package.json "test" script and no Makefile "test" target was found; a targeted test command cannot be derived.',
      blocking: false,
    })
    return { commands, unresolved }
  }

  commands.push({
    commandText: testScript.command,
    commandSource: `package.json script "${testScript.name}"`,
    testFiles: [],
    framework: detectFramework(testScript.command),
    scope: 'full-project',
    basis: `Verbatim package.json "${testScript.name}" script.`,
  })

  if (relatedTestPaths.length === 0) {
    unresolved.push({
      evidenceKind: 'test-commands',
      role,
      basis: 'related-test discovery',
      reason: 'No related test file was discovered for the selected/changed production evidence; a targeted (file-scoped) test command cannot be derived.',
      blocking: false,
    })
    return { commands, unresolved }
  }

  if (VITEST_RUN_COMMAND_PATTERN.test(testScript.command)) {
    const files = [...relatedTestPaths].sort()
    commands.push({
      commandText: `${testScript.command} ${files.join(' ')}`,
      commandSource: `package.json script "${testScript.name}" + discovered related test file(s)`,
      testFiles: files,
      framework: 'vitest',
      scope: files.length === 1 ? 'file' : 'suite',
      basis: 'Related test file(s) discovered via graph import/call edges from the selected/changed production evidence.',
    })
  } else {
    unresolved.push({
      evidenceKind: 'test-commands',
      role,
      basis: `package.json script "${testScript.name}": "${testScript.command}"`,
      reason: 'The package.json "test" script does not match a supported runner invocation pattern ("vitest run"); a targeted test command was not invented.',
      blocking: false,
    })
  }

  return { commands, unresolved }
}

interface CommandSource {
  file: string
  text: string
  sha256: string
  syntax?: ts.SourceFile
}

interface ScopedCommandRequest {
  selector: string | ResponsibilityTestScript
  ownerFiles: ReadonlySet<string>
  tests: EvidenceItemRef[]
  read: (file: string, indexed: boolean) => CommandSource | null
}

const simpleScriptName = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/
const simpleRelative = /^(?:[\w.-]+\/)*[\w.-]+$/

function safeCommandPath(value: string): string | undefined {
  const relative = value.replace(/^\.\//, '')
  return !relative.startsWith('-') && !/[\r\n]/.test(relative) && simpleRelative.test(relative) && relative.split('/').every(part =>
    part !== '.' && part !== '..' && !part.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ? relative : undefined
}

function commandTokens(command: string): string[] | null {
  if (/[\r\n]/.test(command)) return null
  const tokens = command.trim().split(/[ \t]+/)
  return tokens.length <= 64 && tokens.every(token => /^[\w./:@=+-]+$/.test(token)) ? tokens : null
}

function npmTarget(tokens: string[], cwd: string): ResponsibilityTestScript | null {
  const args = tokens.slice(1)
  let action: string | undefined = tokens[0]
  if (action === '--prefix') {
    const prefix = args.shift()
    const relative = prefix && safeCommandPath(prefix)
    if (!relative) return null
    cwd = path.posix.join(cwd, relative)
    action = args.shift()
  }
  const script = args.shift()
  if (action !== 'run' || !script || !simpleScriptName.test(script) || (args.length && args.shift() !== '--')) return null
  return { manifest: path.posix.join(cwd, 'package.json'), script, args }
}

function ownedLauncher(launcher: string, cwd: string, read: ScopedCommandRequest['read']): boolean {
  let directory = path.posix.dirname(launcher)
  for (let depth = 0; depth < 16; depth++) {
    if (directory === cwd) return true
    if (directory === '.' || read(path.posix.join(directory, 'package.json'), false)) return false
    directory = path.posix.dirname(directory)
  }
  return false
}

function directRunnerFiles(tokens: string[], tests: EvidenceItemRef[], cwd: string, mediated: boolean): EvidenceItemRef[] {
  const [runner, operation, ...args] = tokens
  const framework = runner === 'vitest' && operation === 'run' ? 'vitest'
    : runner === 'playwright' && operation === 'test' ? '@playwright/test' : null
  if (!framework) return []
  const targets: string[] = []
  for (const arg of args) {
    // Preserve the literal project restriction in the attributed invocation.
    if (mediated && framework === '@playwright/test' && /^--project=[\w-]+$/.test(arg)) continue
    const target = safeCommandPath(arg)
    if (!target || arg.startsWith('-')) return []
    targets.push(target)
  }
  if (mediated && targets.length === 0) return []
  return tests.filter(test => {
    if (!test.path || test.metadata?.runner !== framework) return false
    const relative = path.posix.relative(cwd, test.path)
    if (!safeCommandPath(relative)) return false
    return !targets.length || targets.some(target =>
      target === relative || relative.startsWith(`${target}/`) ||
      (mediated && framework === '@playwright/test' && /\.spec\.[cm]?[jt]sx?$/.test(target) && path.posix.basename(relative) === target))
  })
}

/** The opt-in, exact counterpart to repository-wide command discovery. Manifests
 * and launchers are read through the caller's bounded, authenticated source reader.
 * The reported command always retains the package entrypoint, never guesses file
 * arguments for a launcher and never invokes any command during retrieval. */
export function deriveGroundedTestCommand(options: ScopedCommandRequest): TestCommandEvidenceEntry | null {
  const { selector, ownerFiles, tests, read } = options
  const entry = typeof selector === 'string' ? { manifest: 'package.json', script: selector } : selector
  if (safeCommandPath(entry.manifest) !== entry.manifest) return null

  interface Witness { files: EvidenceItemRef[]; steps: TestCommandInvocationStep[] }
  const visited = new Set<string>()
  let traversalBudget = 64

  function resolve(target: ResponsibilityTestScript, mediated: boolean): Witness | null {
    if (--traversalBudget < 0) throw new Error('Named test command attribution exceeded its bounded delegation budget.')
    const key = `${target.manifest}#${target.script}`
    if (visited.has(key) || visited.size >= 4) return null
    const manifest = read(target.manifest, false)
    if (!manifest) return null
    const packageJson: unknown = JSON.parse(manifest.text)
    const scripts = packageJson && typeof packageJson === 'object' && 'scripts' in packageJson ? packageJson.scripts : null
    const declared = scripts && typeof scripts === 'object' && Object.hasOwn(scripts, target.script)
      ? (scripts as Record<string, unknown>)[target.script] : null
    if (typeof declared !== 'string') return null
    const original = commandTokens(declared)
    if (!original) return null
    const cwd = path.posix.dirname(target.manifest)
    const args = target.args ?? []
    const tokens = [...original, ...args]
    const step: TestCommandInvocationStep = {
      packageJsonPath: manifest.file, script: target.script, declaredCommand: declared,
      workingDirectory: cwd, manifestSha256: manifest.sha256, args,
    }
    const files = directRunnerFiles(tokens, tests, cwd, mediated)
    if (files.length) return { files, steps: [step] }
    visited.add(key)
    try {
      if (tokens[0] === 'npm') {
        const nested = npmTarget(tokens.slice(1), cwd)
        const result = nested && resolve(nested, mediated)
        return result ? { files: result.files, steps: [step, ...result.steps] } : null
      }
      const [runtime, filename, ...launcherArgs] = tokens
      const relative = filename && safeCommandPath(filename)
      if (!relative || !/\.[cm]?[jt]s$/.test(relative) ||
          (runtime !== 'tsx' && !(runtime === 'node' && /\.[cm]?js$/.test(relative)))) return null
      const launcher = path.posix.join(cwd, relative)
      const selfTest = tests.find(test => test.path === launcher && test.metadata?.runner === 'node:test')
      if ((!ownerFiles.has(launcher) && !selfTest) || !ownedLauncher(launcher, cwd, read)) return null
      const source = read(launcher, true)
      if (!source?.syntax) return null
      const launcherStep = { ...step, launcher: { path: launcher, sha256: source.sha256 } }
      if (selfTest && launcherArgs.length === 0 &&
          (runtime === 'tsx' || runtime === 'node')) return { files: [selfTest], steps: [launcherStep] }

      for (const invocation of discoverLauncherInvocations(source.syntax, launcher, cwd, launcherArgs)) {
        const nested = npmTarget(invocation.argv, invocation.cwd)
        const result = nested && resolve(nested, true)
        if (result) return {
          files: result.files, steps: [{ ...launcherStep, launcher: { ...launcherStep.launcher, line: invocation.line } }, ...result.steps],
        }
      }
      return null
    } finally {
      visited.delete(key)
    }
  }

  const witness = resolve(entry, false)
  if (!witness) return null
  const cwd = path.posix.dirname(entry.manifest)
  const args = entry.args ?? []
  const mediated = witness.steps.some(step => step.launcher) || witness.steps.length > 1
  return {
    commandText: `npm${cwd === '.' ? '' : ` --prefix ${cwd}`} run ${entry.script}${args.length ? ` -- ${args.join(' ')}` : ''}`,
    commandSource: `${entry.manifest} script "${entry.script}"`,
    framework: mediated ? null : String(witness.files[0].metadata?.runner ?? ''),
    scope: witness.files.length === 1 ? 'file' : 'suite',
    testFiles: witness.files.map(test => test.path!).sort(),
    basis: mediated ? 'Static package entrypoint and contained launcher or script delegation select a corroborated test.'
      : 'Static package script and corroborated runner scope.',
    invocation: witness.steps,
  }
}

export function discoverTestInfrastructure(options: DiscoverTestInfrastructureOptions): DiscoverTestInfrastructureResult {
  const { role, symbolIndex, filesOfInterest, symbolsOfInterest, repoRoot } = options
  const limits = { ...DEFAULT_TEST_INFRA_LIMITS, ...(options.limits ?? {}) }
  const warnings: string[] = []
  const unresolved: UnresolvedEvidenceItem[] = []

  const filesOfInterestSet = new Set(filesOfInterest)
  const knownPaths = new Set(symbolIndex.files.map((f) => f.path))
  const analyses = analyzeTestShapedFiles({ repoRoot, sourceRoots: symbolIndex.sourceRoots, knownPaths, symbolIndex, indexDir: options.indexDir })

  const relatedMatches = findRelatedTests({ analyses, filesOfInterestSet, symbolsByPath: symbolsOfInterestByPath(symbolsOfInterest, symbolIndex) })
  const relatedTestItems = relatedMatches.map((m) =>
    toEvidenceItem({
      path: m.testPath,
      itemKind: 'test-file',
      relationship: m.relationship,
      basis: m.basis.join(', '),
      provenance: relatedTestProvenance(m),
      ...(m.line !== undefined ? { line: m.line } : {}),
      ...(m.language === 'python'
        ? {
            metadata: {
              language: 'python',
              evidenceType: m.relationship === 'references-selected-production-file-literal' ? 'literal-application-file-reference' : 'python-import',
              ...(m.packageSubmoduleBasis ? { packageSubmoduleBasis: m.packageSubmoduleBasis.join(', ') } : {}),
              ...(m.literalReferences ? { literalReferences: m.literalReferences.join(', ') } : {}),
            },
          }
        : m.compiled ? { metadata: compiledWitnessMetadata(m.compiled) } : {}),
    })
  )
  const pythonNotes = analyses.flatMap((a) => (a.python?.unresolved ?? []).map((note) => `Python test "${a.testPath}": ${note}`))
  warnings.push(...pythonNotes.slice(0, MAX_PYTHON_UNRESOLVED_WARNINGS))
  if (pythonNotes.length > MAX_PYTHON_UNRESOLVED_WARNINGS) warnings.push(`${pythonNotes.length - MAX_PYTHON_UNRESOLVED_WARNINGS} further Python unresolved-reference note(s) omitted.`)
  relatedTestItems.push(...rustRelatedTests(options, warnings))
  const relatedTests = bound(relatedTestItems, limits.relatedTests)
  const relatedTestPaths = relatedMatches.map((m) => m.testPath)
  const relatedTestPathsSet = new Set(relatedTestPaths)

  if (relatedTests.items.length === 0) {
    unresolved.push({
      evidenceKind: 'related-tests',
      role,
      basis: `${filesOfInterest.length} file(s) / ${symbolsOfInterest.length} symbol(s) of interest`,
      reason: 'No existing test file could be linked to the selected/changed production evidence via import or call graph edges.',
      blocking: false,
    })
  }

  const fixtureMatches = importedByRelatedTests({ analyses, relatedTestPathsSet, predicate: isFixtureLike })
  const fixtureItems = [...fixtureMatches.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, importedBy]) =>
      toEvidenceItem({
        path: p,
        itemKind: 'fixture',
        relationship: 'imported-by-related-test',
        basis: `imported by: ${[...importedBy].sort().join(', ')}`,
        provenance: 'graph-edge:imports',
      })
    )
  const fixtures = bound(fixtureItems, limits.fixtures)
  if (fixtures.items.length === 0 && relatedTests.items.length > 0) {
    unresolved.push({
      evidenceKind: 'fixtures',
      role,
      basis: `${relatedTests.items.length} related test file(s)`,
      reason: 'No fixture file imported by a related test was found.',
      blocking: false,
    })
  }

  const factoryMatches = importedByRelatedTests({ analyses, relatedTestPathsSet, predicate: isFactoryLike })
  const factoryItems = [...factoryMatches.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, importedBy]) =>
      toEvidenceItem({
        path: p,
        itemKind: 'factory',
        relationship: 'imported-by-related-test',
        basis: `imported by: ${[...importedBy].sort().join(', ')}`,
        provenance: 'graph-edge:imports',
      })
    )
  const factories = bound(factoryItems, limits.factories)

  const mockMatches = importedByRelatedTests({ analyses, relatedTestPathsSet, predicate: isMockLike })
  const mockItems = [...mockMatches.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, importedBy]) =>
      toEvidenceItem({
        path: p,
        itemKind: 'mock',
        relationship: 'imported-by-related-test',
        basis: `imported by: ${[...importedBy].sort().join(', ')}`,
        provenance: 'graph-edge:imports',
      })
    )
  const mocks = bound(mockItems, limits.mocks)

  const { entries: testConfigurationEntries, warnings: configWarnings } = discoverTestConfigurations(repoRoot)
  warnings.push(...configWarnings)
  const testConfigurations = bound(testConfigurationEntries, limits.testConfigurations)
  for (const entry of testConfigurationEntries) {
    if (!entry.supported) {
      unresolved.push({
        evidenceKind: 'test-configuration',
        role,
        basis: entry.path,
        reason: `"${entry.framework}" configuration was detected but is not a supported discovery framework in this batch.`,
        blocking: false,
      })
    }
  }
  if (testConfigurationEntries.length === 0) {
    unresolved.push({
      evidenceKind: 'test-configuration',
      role,
      basis: toForwardSlash(repoRoot),
      reason: 'No supported test configuration file was found at the project root.',
      blocking: false,
    })
  }

  const supportedConfig = testConfigurationEntries.find((e) => e.supported && Array.isArray(e.fields.setupFiles))
  const setupFilePaths = new Set<string>()
  if (supportedConfig) {
    const configDir = path.dirname(path.join(repoRoot, supportedConfig.path))
    for (const raw of (supportedConfig.fields.setupFiles as string[]) ?? []) {
      const resolved = toForwardSlash(path.relative(repoRoot, path.resolve(configDir, raw)))
      if (symbolIndex.files.some((f) => f.path === resolved)) setupFilePaths.add(resolved)
      else setupFilePaths.add(resolved) // still record; discovery does not require it to already be indexed
    }
  }
  let setupItems = [...setupFilePaths].sort().map((p) =>
    toEvidenceItem({
      path: p,
      itemKind: 'setup-file',
      relationship: 'configured-in-test-configuration',
      basis: supportedConfig ? `setupFiles entry in ${supportedConfig.path}` : 'configured setup file',
      provenance: supportedConfig ? `vitest-config:${supportedConfig.path}` : 'vitest-config',
    })
  )
  // Fallback (section 15: "imports from test files"): when the test configuration does not
  // declare setupFiles explicitly, fall back to setup-shaped files imported by a related test.
  if (setupItems.length === 0) {
    const setupMatches = importedByRelatedTests({ analyses, relatedTestPathsSet, predicate: isSetupLike })
    setupItems = [...setupMatches.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([p, importedBy]) =>
        toEvidenceItem({
          path: p,
          itemKind: 'setup-file',
          relationship: 'imported-by-related-test',
          basis: `imported by: ${[...importedBy].sort().join(', ')}`,
          provenance: 'graph-edge:imports',
        })
      )
  }
  const setupFiles = bound(setupItems, limits.setupFiles)
  if (setupFiles.items.length === 0) {
    unresolved.push({
      evidenceKind: 'setup-files',
      role,
      basis: supportedConfig ? supportedConfig.path : 'test configuration',
      reason: 'No configured setup file was found in the discovered test configuration.',
      blocking: false,
    })
  }

  const packageJsonPath = path.join(repoRoot, 'package.json')
  const packageJsonText = readTextIfExists(packageJsonPath)
  let packageScriptEntries: PackageScriptEvidenceEntry[] = []
  if (packageJsonText === null) {
    unresolved.push({
      evidenceKind: 'package-scripts',
      role,
      basis: toForwardSlash(packageJsonPath),
      reason: 'No package.json was found at the project root; package scripts could not be inspected.',
      blocking: false,
    })
  } else {
    try {
      const pkg = JSON.parse(packageJsonText) as { scripts?: Record<string, unknown> }
      packageScriptEntries = discoverPackageScripts(pkg, toForwardSlash(path.relative(repoRoot, packageJsonPath) || 'package.json'))
    } catch (error) {
      warnings.push(`Failed to parse package.json at "${toForwardSlash(packageJsonPath)}": ${(error as Error).message}`)
    }
  }
  const packageScripts = bound(packageScriptEntries, limits.packageScripts)

  const { commands, unresolved: commandUnresolved } = deriveTestCommands({
    role,
    packageScripts: packageScriptEntries,
    relatedTestPaths,
    repoRoot,
  })
  unresolved.push(...commandUnresolved)
  const testCommands = bound(commands, limits.testCommands)

  return {
    relatedTests,
    fixtures,
    factories,
    mocks,
    setupFiles,
    testConfigurations,
    packageScripts,
    testCommands,
    unresolved,
    warnings,
  }
}

/** Consume indexed Rust declarations and exact persisted relationships, never reparse `use`. */
function rustRelatedTests(options: DiscoverTestInfrastructureOptions, warnings: string[]): EvidenceItemRef[] {
  const result: EvidenceItemRef[] = []
  const files = new Set(options.filesOfInterest)
  const symbols = new Set(options.symbolsOfInterest)
  for (const id of symbols) {
    const parsed = parseDeclarationNodeId(id)
    if (parsed) files.add(parsed.filePath)
  }
  const graph = options.codeGraph
  const nodes = new Map(graph?.nodes.map(n => [n.id, n]) ?? [])
  const testFiles = options.symbolIndex.files.filter(file => file.language === 'rust' && file.symbols.some(symbol => symbol.declarationMetadata?.rust?.attributes.includes('#[test]')))
  if (testFiles.length > MAX_SCANNED_TEST_FILES) warnings.push(`Rust test discovery omitted ${testFiles.length - MAX_SCANNED_TEST_FILES} files beyond the ${MAX_SCANNED_TEST_FILES}-file discovery bound.`)
  for (const file of testFiles.slice(0, MAX_SCANNED_TEST_FILES)) {
    for (const test of file.symbols) {
      const attributes = test.declarationMetadata?.rust?.attributes ?? []
      if (!attributes.some(a => /^#\[test\]$/.test(a))) continue
      const testId = declarationNodeId(file.path, test)
      const lexicalTest = file.symbols.some(s => s.ownerKey !== test.ownerKey && s.declarationMetadata?.rust?.attributes.some(a => /cfg\s*\(\s*test\s*\)/.test(a)) && test.ownerKey && s.name && test.ownerKey.includes(`:${s.name}@`))
      if (lexicalTest && files.has(file.path)) {
        result.push({ id: testId, itemKind: 'test-file', path: file.path,
          sourceLocation: { filePath: file.path, line: test.location.line },
          relationship: 'rust-lexical-test-context', basis: file.path,
          provenance: 'indexed-rust-test:lexical-cfg-test-module',
          metadata: { conditional: true, testDeclarationId: testId, association: 'file-only', endLine: test.location.endLine ?? null } })
      }
      if (!graph) continue
      // Only the module that directly owns this test supplies its observed imports.
      const owners = graph.edges.filter(e => e.kind === 'rust-module-defines-symbol' && e.target === testId).map(e => e.source)
      for (const edge of graph.edges) {
        if (edge.kind !== 'rust-module-uses-module' || !owners.includes(edge.source) || edge.metadata?.glob === true || edge.metadata?.conditional === true || edge.metadata?.resolutionStatus !== 'RESOLVED') continue
        const referenced = typeof edge.metadata?.resolvedTargetSymbolId === 'string' ? edge.metadata.resolvedTargetSymbolId : ''
        const target = nodes.get(referenced || edge.target)
        if (!target || !nodes.has(edge.source) || !nodes.has(edge.target)) continue
        const targetPath = target.rustMetadata?.resolvedFile ?? target.path
        if (!targetPath || !options.symbolIndex.files.some(file => file.path === targetPath)) continue
        const exact = referenced && symbols.has(referenced)
        if (!exact && !files.has(targetPath)) continue
        result.push({ id: `${testId}#${edge.id}`, itemKind: 'test-file', path: file.path,
          sourceLocation: { filePath: file.path, line: test.location.line },
          relationship: exact ? 'references-selected-production-symbol' : 'imports-selected-production-file',
          basis: exact ? referenced : targetPath, provenance: 'indexed-rust-module-use',
          metadata: { edgeId: edge.id, testDeclarationId: testId, cargoTargetId: typeof edge.metadata?.targetId === 'string' ? edge.metadata.targetId : null, conditional: attributes.some(a => a.includes('cfg')), association: exact ? 'symbol-import' : 'file-only' } })
      }
    }
  }
  return result.sort((a, b) => a.id.localeCompare(b.id))
}
