import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ts from 'typescript'
import { auditSpanAt, parseTypeScriptSource } from '../symbol-index/symbolExtractor.js'
import type { DestinationAlternative, DestinationDomainProof, DestinationOperandPremise, ExactAuditSpan,
  SourceAuditEvidenceArtifact, SourceAuditFact, SourceAuditFile, SourceReferencePremise } from '../symbol-index/auditEvidenceTypes.js'
import { DESTINATION_DOMAIN_PROFILE } from '../symbol-index/auditEvidenceTypes.js'
import { validateDestinationDomainProof } from '../symbol-index/validateAuditEvidence.js'
import { readAuthenticatedAuditBytes } from '../source/readAuthenticatedAuditBytes.js'
import { readSourceAuditEvidence, SourceAuditEvidenceError } from './readSourceAuditEvidence.js'
import {
  captureDefaultExactReferencePremises, isQualifiedDefaultEsmSelectedReference, resolveAuditImportTarget,
  resolveAuditImportTargetFromArtifact, resolveAuditTargetCandidates, captureDomainModelPremises, domainFileUrlPath,
  qualifyExpressionDestination, recheckExpressionDestination, type ExpressionReferenceContext,
} from './resolveAuditImportTarget.js'

type Gap = 'UNSUPPORTED_EXPRESSION' | 'UNKNOWN_RUNTIME_VALUE' | 'UNQUALIFIED_BINDING' |
  'UNSUPPORTED_PATH_OPERATION' | 'PATH_IDENTITY_UNCERTAIN' | 'INCOMPLETE_REFERENCE_PROFILE' |
  'DOMAIN_LIMIT_EXCEEDED' | 'QUERY_BUDGET_EXCEEDED'
class DomainGap extends Error {
  constructor(readonly reason: Gap) { super(reason) }
}
type Role = DestinationOperandPremise['role']
type Premise = DestinationOperandPremise
type OperandValue = { value: string; form: 'string' | 'path' | 'url'; modeled: boolean; pathPremises?: SourceReferencePremise[] }
const stringValue = (value: string, modeled = false, pathPremises?: SourceReferencePremise[]): OperandValue =>
  ({ value, form: 'string', modeled, pathPremises })
function pathPremisesFor(...values: OperandValue[]): SourceReferencePremise[] {
  const premises = new Map<string, SourceReferencePremise>()
  for (const value of values) for (const premise of value.pathPremises ?? []) {
    const key = premise.role + '\0' + premise.path
    const previous = premises.get(key)
    if (previous && (previous.state !== premise.state || previous.contentSha256 !== premise.contentSha256)) {
      throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
    }
    premises.set(key, premise)
    if (premises.size > 1024) throw new DomainGap('QUERY_BUDGET_EXCEEDED')
  }
  return [...premises.values()]
}
interface ExpressionReferenceProof {
  schemaVersion: '1.0.0'
  profile: 'js-ts-computed-exact-source-reference-v1'
  expressionFactId: string
  alternativeIndex: 0
  specifier: string
  targetPath: string
  targetContentSha256: string
  premiseIndexes: number[]
  resolutionPremiseRefs: NonNullable<ReturnType<typeof captureDefaultExactReferencePremises>>
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const MAX_RESPONSE_BYTES = 1024 * 1024

/** An independently qualified parent remains usable when its supplement exceeds the wire budget. */
export function appendComputedReferenceWithinBudget<Parent extends object>(
  parent: Parent, expressionReferenceProof: ExpressionReferenceProof,
): Parent & { expressionReferenceProof?: ExpressionReferenceProof } {
  const extended = { ...parent, expressionReferenceProof }
  return Buffer.byteLength(JSON.stringify(extended), 'utf8') <= MAX_RESPONSE_BYTES ? extended : parent
}

/** Evaluate only syntactic forms grounded in the authenticated origin. */
function evaluateOperand(sf: ts.SourceFile, root: ts.Expression, add: (node: ts.Node, role: Role) => void,
  model?: { artifact: SourceAuditEvidenceArtifact; file: SourceAuditFile; gaps: Set<Gap> },
): OperandValue[] {
  const bindings = new Map<string, ts.VariableDeclaration>()
  const identifiers = new Map<string, ts.Identifier[]>()
  const imported = new Map<string, { module: 'path' | 'url'; name: ts.Identifier; member: string | null; statement: ts.ImportDeclaration }>()
  let references = 0
  let hasDynamicScope = false
  const census = (node: ts.Node): void => {
    if (ts.isWithStatement(node) || ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) && node.expression.text === 'eval') hasDynamicScope = true
    if (ts.isIdentifier(node)) {
      const list = identifiers.get(node.text) ?? []
      list.push(node)
      identifiers.set(node.text, list)
    }
    ts.forEachChild(node, census)
  }
  census(sf)
  if (hasDynamicScope) throw new DomainGap('UNQUALIFIED_BINDING')
  for (const statement of sf.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) bindings.set(declaration.name.text, declaration)
      }
    }
    if (model && ts.isImportDeclaration(statement) && !statement.attributes && ts.isStringLiteral(statement.moduleSpecifier)) {
      const module = statement.moduleSpecifier.text.replace(/^node:/, '')
      const clause = statement.importClause
      if ((module !== 'path' && module !== 'url') || !clause || clause.isTypeOnly || !clause.namedBindings) continue
      const named = clause.namedBindings
      if (ts.isNamespaceImport(named)) imported.set(named.name.text, { module, name: named.name, member: null, statement })
      else for (const element of named.elements) {
        if (!element.isTypeOnly) imported.set(element.name.text, {
          module, name: element.name, member: element.propertyName?.text ?? element.name.text, statement,
        })
      }
    }
  }
  const bounded = (values: Iterable<OperandValue>): OperandValue[] => {
    const unique = new Map<string, OperandValue>()
    for (const entry of values) {
      if (Buffer.byteLength(entry.value, 'utf8') > 4096) throw new DomainGap('DOMAIN_LIMIT_EXCEEDED')
      const key = entry.form + '\0' + entry.value
      const previous = unique.get(key)
      unique.set(key, previous && (previous.modeled || entry.modeled) ?
        { ...entry, modeled: true, pathPremises: pathPremisesFor(previous, entry) } : entry)
      if (unique.size > 64) throw new DomainGap('DOMAIN_LIMIT_EXCEEDED')
    }
    return [...unique.values()]
  }
  function combine(left: OperandValue[], right: OperandValue[], suffix = ''): OperandValue[] {
    function* products() {
      for (const a of left) for (const b of right) {
        if (a.form === 'url' || b.form === 'url') throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
        yield stringValue(a.value + b.value + suffix, a.modeled || b.modeled, model ? pathPremisesFor(a, b) : undefined)
      }
    }
    return bounded(products())
  }
  function builtin(node: ts.Expression, record: boolean) {
    const receiver = ts.isPropertyAccessExpression(node) && !node.questionDotToken ? node.expression : node
    if (!ts.isIdentifier(receiver)) return undefined
    const binding = imported.get(receiver.text)
    if (!binding) return undefined
    const invokes = (target: ts.Expression, member: string) => member === 'URL'
      ? ts.isNewExpression(target.parent) && target.parent.expression === target
      : ts.isCallExpression(target.parent) && target.parent.expression === target && !target.parent.questionDotToken
    const operation = (use: ts.Identifier) => {
      if (binding.member !== null) {
        return invokes(use, binding.member) ? binding.member : undefined
      }
      const access = use.parent
      return ts.isPropertyAccessExpression(access) && access.expression === use && !access.questionDotToken &&
        invokes(access, access.name.text)
        ? access.name.text : undefined
    }
    const allowed = binding.module === 'path' ? ['join', 'resolve'] : ['pathToFileURL', 'fileURLToPath', 'URL']
    const member = operation(receiver)
    if (!member || !allowed.includes(member) || (identifiers.get(receiver.text) ?? []).some(use =>
      use !== binding.name && !isPropertyName(use) && !allowed.includes(operation(use) ?? ''))) return undefined
    if (record) {
      if (++references > 16) throw new DomainGap('DOMAIN_LIMIT_EXCEEDED')
      add(binding.statement, 'binding')
    }
    return member
  }
  function isPropertyName(use: ts.Identifier): boolean {
    return ts.isPropertyAccessExpression(use.parent) && use.parent.name === use
  }
  function writesThroughPattern(use: ts.Identifier): boolean {
    let target: ts.Node = use
    for (;;) {
      const parent = target.parent
      if (ts.isBinaryExpression(parent) && parent.left === target ||
          (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === target) {
        return !ts.isBinaryExpression(parent) || parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      }
      if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) ||
          ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || ts.isShorthandPropertyAssignment(parent) ||
          ts.isPropertyAssignment(parent) && parent.initializer === target) target = parent
      else return false
    }
  }
  function staticPath(node: ts.Expression, depth: number, context: NonNullable<typeof model>): OperandValue[] | undefined {
    const { artifact, file } = context
    const capture = (value: string, directoryBase = false) => {
      const premises = captureDomainModelPremises(artifact, value, directoryBase)
      if (!premises) throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
      return premises
    }
    const physical = (value: string, entry: OperandValue): OperandValue => {
      if (value.includes('\0') || !path.isAbsolute(value) &&
          (value === '..' || value.startsWith('..' + path.sep) || /^[A-Za-z]:/.test(value))) {
        throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
      }
      return { value, form: 'path', modeled: true,
        pathPremises: [...pathPremisesFor(entry), ...(path.isAbsolute(value) ? capture(value) : [])] }
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'href' && !node.questionDotToken) {
      add(node, 'operation')
      return visit(node.expression, depth + 1).map(value => {
        if (value.form !== 'url') throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
        return stringValue(value.value, true, value.pathPremises)
      })
    }
    if (ts.isNewExpression(node)) {
      const nodeUrl = builtin(node.expression, true) === 'URL'
      const globalUrl = ts.isIdentifier(node.expression) && node.expression.text === 'URL' &&
        !identifiers.get('URL')?.some(use => !ts.isNewExpression(use.parent) || use.parent.expression !== use)
      if (!nodeUrl && !globalUrl) throw new DomainGap('UNQUALIFIED_BINDING')
      const [relative, base] = node.arguments ?? []
      if (node.arguments?.length !== 2 || !relative || !base ||
          !ts.isPropertyAccessExpression(base) || base.name.text !== 'url' ||
          !ts.isMetaProperty(base.expression) || base.expression.keywordToken !== ts.SyntaxKind.ImportKeyword ||
          base.expression.name.text !== 'meta') throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
      const origin = path.join(realpathSync.native(artifact.source.projectRoot), file.path)
      const originPremises = capture(origin)
      if (originPremises[0]?.path !== file.path || originPremises[0]?.contentSha256 !== file.contentSha256) {
        throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
      }
      add(node, 'operation')
      return bounded(visit(relative, depth + 1).map(relativeValue => {
        if (relativeValue.form === 'url' || !relativeValue.value || /^(?:[\\/]|[A-Za-z][\w+.-]*:)|[\\?#\x00-\x20]/.test(relativeValue.value)) {
          throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
        }
        const value = new URL(relativeValue.value, pathToFileURL(origin)).href
        const entry = domainFileUrlPath(artifact, file.path, value)
        if (!entry) throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
        return { value, modeled: true, form: 'url',
          pathPremises: [...pathPremisesFor(relativeValue), ...originPremises, ...capture(fileURLToPath(value))] }
      }))
    }
    if (!ts.isCallExpression(node) || node.questionDotToken) return undefined
    const operation = builtin(node.expression, true)
    if (!operation) return undefined
    add(node, 'operation')
    if (node.arguments.length === 0 || node.arguments.length > 16) throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
    const [first, ...rest] = node.arguments
    const initial = visit(first!, depth + 1)
    if (operation === 'join' || operation === 'resolve') {
      const absolute = (value: string) => path.isAbsolute(value) &&
        (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(value))
      if (initial.some(value => value.form === 'url' || operation === 'resolve' &&
          !absolute(value.value))) {
        throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
      }
      // Encode argument products without normalizing intermediate paths. This
      // preserves Node's treatment of empty segments and rooted arguments.
      let products = operation === 'resolve' ? initial.map(entry => ({
        ...entry, pathPremises: [...pathPremisesFor(entry), ...capture(entry.value, true)],
      })) : initial
      for (const argument of rest) {
        const values = visit(argument, depth + 1)
        if (values.some(value => value.form === 'url' || value.value.includes('\0') ||
            operation === 'resolve' && process.platform === 'win32' &&
              /^(?:[A-Za-z]:(?![\\/])|[\\/])/.test(value.value))) {
          throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
        }
        products = bounded(products.flatMap(a => values.map(b => stringValue(
          a.value + '\0' + b.value, true, pathPremisesFor(a, b),
        ))))
      }
      if (initial.some(value => value.value.includes('\0'))) throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
      return bounded(products.map(entry => physical(path[operation](...entry.value.split('\0')), entry)))
    }
    if (rest.length) throw new DomainGap('UNSUPPORTED_PATH_OPERATION')
    return bounded(initial.map(entry => {
      if (operation === 'pathToFileURL') {
        if (entry.form === 'url') throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
        const premises = capture(entry.value)
        return { value: pathToFileURL(entry.value).href, form: 'url', modeled: true,
          pathPremises: [...pathPremisesFor(entry), ...premises] }
      }
      if (!domainFileUrlPath(artifact, file.path, entry.value)) throw new DomainGap('PATH_IDENTITY_UNCERTAIN')
      return physical(fileURLToPath(entry.value), entry)
    }))
  }
  function visit(node: ts.Expression, depth: number): OperandValue[] {
    if (depth > 32) throw new DomainGap('DOMAIN_LIMIT_EXCEEDED')
    if (ts.isParenthesizedExpression(node)) return visit(node.expression, depth + 1)
    if (ts.isStringLiteralLike(node)) return bounded([stringValue(node.text)])
    if (ts.isIdentifier(node)) {
      if (++references > 16) throw new DomainGap('DOMAIN_LIMIT_EXCEEDED')
      const declaration = bindings.get(node.text)
      if (!declaration?.initializer || declaration.end >= node.getStart(sf)) throw new DomainGap('UNQUALIFIED_BINDING')
      if ((identifiers.get(node.text) ?? []).some(use => {
        if (use === declaration.name) return false
        const parent = use.parent
        return ts.isVariableDeclaration(parent) && parent.name === use ||
          ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isImportClause(parent) ||
          ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent) || ts.isImportEqualsDeclaration(parent) ||
          (ts.isEnumDeclaration(parent) || ts.isModuleDeclaration(parent)) && parent.name === use ||
          (ts.isFunctionLike(parent) || ts.isClassLike(parent)) && parent.name === use ||
          ts.isBinaryExpression(parent) && parent.left === use && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment ||
          ts.isPrefixUnaryExpression(parent) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator) ||
          ts.isPostfixUnaryExpression(parent) || !!model && writesThroughPattern(use)
      })) throw new DomainGap('UNQUALIFIED_BINDING')
      add(declaration, 'binding')
      const values = visit(declaration.initializer, depth + 1)
      if (values.some(value => value.form === 'url') && (identifiers.get(node.text) ?? []).some(use => {
        if (use === declaration.name || isPropertyName(use)) return false
        const parent = use.parent
        return !(ts.isPropertyAccessExpression(parent) && parent.expression === use && parent.name.text === 'href' &&
          !(ts.isBinaryExpression(parent.parent) && parent.parent.left === parent) &&
          !ts.isDeleteExpression(parent.parent) && !ts.isPostfixUnaryExpression(parent.parent) && !ts.isPrefixUnaryExpression(parent.parent)) &&
          !(ts.isCallExpression(parent) && parent.arguments[0] === use && builtin(parent.expression, false) === 'fileURLToPath')
      })) throw new DomainGap('UNQUALIFIED_BINDING')
      return values
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return combine(visit(node.left, depth + 1), visit(node.right, depth + 1))
    }
    if (ts.isTemplateExpression(node)) {
      let values = bounded([stringValue(node.head.text)])
      for (const span of node.templateSpans) values = combine(values, visit(span.expression, depth + 1), span.literal.text)
      return values
    }
    if (ts.isConditionalExpression(node)) {
      add(node.condition, 'guard')
      if (node.condition.kind === ts.SyntaxKind.TrueKeyword) return visit(node.whenTrue, depth + 1)
      if (node.condition.kind === ts.SyntaxKind.FalseKeyword) return visit(node.whenFalse, depth + 1)
      const branch = (expression: ts.Expression) => {
        try {
          return visit(expression, depth + 1)
        } catch (error) {
          if (!model || !(error instanceof DomainGap) || error.reason === 'DOMAIN_LIMIT_EXCEEDED' ||
              error.reason === 'QUERY_BUDGET_EXCEEDED') throw error
          model.gaps.add(error.reason)
          return []
        }
      }
      return bounded([...branch(node.whenTrue), ...branch(node.whenFalse)])
    }
    const modeled = model && staticPath(node, depth, model)
    if (modeled) return modeled
    // Imported Node built-in functions can change through shared exports or
    // named-export synchronization. Source authentication cannot qualify a
    // runtime call or a property read on its result under this static profile.
    if (ts.isCallExpression(node) ||
        ts.isPropertyAccessExpression(node) && node.name.text === 'href' && ts.isCallExpression(node.expression)) {
      throw new DomainGap('INCOMPLETE_REFERENCE_PROFILE')
    }
    throw new DomainGap('UNSUPPORTED_EXPRESSION')
  }
  return visit(root, 0)
}

export function resolveAuditImportDomain(indexDir: string, id: string, destinationDomainProof?: true) {
  return resolveAuditImportDomainFromArtifact(readSourceAuditEvidence(indexDir), id,
    factId => resolveAuditImportTarget(indexDir, factId), destinationDomainProof)
}

export function resolveAuditImportDomainFromArtifact(artifact: SourceAuditEvidenceArtifact, id: string,
  readTarget = (factId: string) => resolveAuditImportTargetFromArtifact(artifact, factId),
  destinationDomainProof?: true,
): ReturnType<typeof resolveLegacyDomain> & { destinationDomainProof?: DestinationDomainProof } {
  if (destinationDomainProof !== undefined && destinationDomainProof !== true) {
    throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', 'Destination-domain negotiation must be true.')
  }
  if (artifact.schemaVersion !== '1.2.0') throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', 'Import-domain proof requires audit schema 1.2.0.')
  const file = artifact.files.find(entry => entry.facts.some(fact => fact.id === id))
  const fact = file?.facts.find(entry => entry.id === id)
  if (!file || !fact) throw new SourceAuditEvidenceError('AUDIT_FACT_NOT_FOUND', 'Expression fact is absent from the selected snapshot.')
  if (fact.kind !== 'dynamic-import-expression' || !fact.operandSpan || !file.contentSha256) {
    throw new SourceAuditEvidenceError('AUDIT_FACT_NOT_IMPORT', 'Expected an authenticated dynamic import expression fact.')
  }
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readAuthenticatedAuditBytes(artifact, file))
  const digest = hash(JSON.stringify(artifact.files.map(entry => entry.path).sort()))
  const base = {
    schemaVersion: '1.0.0', mode: 'audit-import-domain', snapshotId: artifact.source.snapshotId,
    selectionFingerprint: artifact.source.selectionFingerprint, originFile: file.path, originContentSha256: file.contentSha256,
    importExpressionFactId: id, resolverProfile: 'js-ts-dynamic-import-v1', pathIdentityProfile: 'selected-source-path-v1',
    resolutionPlatform: process.platform === 'win32' ? 'win32' : 'posix', selectedDomainDigest: digest,
  } as const
  const incomplete = (reasonCode: Gap) => ({
    ...base, outcome: 'indeterminate', operandAlternatives: [], domainComplete: false, premiseRefs: [],
    qualifiedPositiveWitnesses: [], disjointProof: null, reasonCode,
  })
  const extractionComplete = file.capabilities['dynamic-import-expressions'] === 'complete'
  if (!extractionComplete && !destinationDomainProof) return incomplete('INCOMPLETE_REFERENCE_PROFILE')
  const sf = parseTypeScriptSource(file.path, text)
  let operand: ts.Expression | undefined
  const find = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        JSON.stringify(auditSpanAt(sf, file.path, node.getStart(sf), node.end, true)) === JSON.stringify(fact.span)) operand = node.arguments[0]
    if (!operand) ts.forEachChild(node, find)
  }
  find(sf)
  if (!operand || JSON.stringify(auditSpanAt(sf, file.path, operand.getStart(sf), operand.end, true)) !== JSON.stringify(fact.operandSpan)) {
    throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', 'Recorded call and operand do not match authenticated source.')
  }
  let linkedTarget: ReturnType<typeof readTarget> | undefined
  const authenticatedOperand = operand
  const readLinkedTarget = (factId: string) => {
    linkedTarget = readTarget(factId)
    return linkedTarget
  }
  const legacy = () => extractionComplete
    ? resolveLegacyDomain(artifact, file, fact, sf, authenticatedOperand, base, incomplete, readLinkedTarget)
    : incomplete('INCOMPLETE_REFERENCE_PROFILE')
  if (!destinationDomainProof) return legacy()
  let parent: ReturnType<typeof legacy>
  try {
    parent = legacy()
  } catch (error) {
    readAuthenticatedAuditBytes(artifact, file)
    if (!(error instanceof SourceAuditEvidenceError) ||
        error.code !== 'STALE_SOURCE_EVIDENCE' && error.code !== 'INVALID_AUDIT_PATH') throw error
    parent = incomplete('INCOMPLETE_REFERENCE_PROFILE')
  }
  const proof = buildDestinationDomainProof(artifact, file, fact, sf, operand, base, linkedTarget)
  const extended = { ...parent, destinationDomainProof: proof }
  if (Buffer.byteLength(JSON.stringify(extended), 'utf8') > MAX_RESPONSE_BYTES) return parent
  validateDestinationDomainProof(proof, artifact, file, fact)
  return extended
}

function operandPremises(sf: ts.SourceFile, file: SourceAuditFile) {
  const premiseRefs: Premise[] = []
  const add = (node: ts.Node, role: Role) => {
    const span = auditSpanAt(sf, file.path, node.getStart(sf), node.end, true)
    if (premiseRefs.some(ref => ref.span.startLine === span.startLine && ref.span.startColumn === span.startColumn && ref.role === role)) return
    if (premiseRefs.length === 256) throw new DomainGap('QUERY_BUDGET_EXCEEDED')
    premiseRefs.push({ type: 'source-span', filePath: file.path, contentSha256: file.contentSha256!, span, role })
  }
  return { premiseRefs, add }
}

type DomainIdentity = Pick<DestinationDomainProof, 'schemaVersion' | 'snapshotId' | 'selectionFingerprint' |
  'originFile' | 'originContentSha256' | 'importExpressionFactId' | 'pathIdentityProfile' | 'resolutionPlatform' | 'selectedDomainDigest'>
type LegacyIdentity = DomainIdentity & { mode: 'audit-import-domain'; resolverProfile: 'js-ts-dynamic-import-v1' }
type IncompleteLegacy = LegacyIdentity & {
  outcome: string; operandAlternatives: never[]; domainComplete: boolean; premiseRefs: never[];
  qualifiedPositiveWitnesses: never[]; disjointProof: null; reasonCode: Gap
}

function resolveLegacyDomain(artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
  sf: ts.SourceFile, operand: ts.Expression, base: LegacyIdentity, incomplete: (reason: Gap) => IncompleteLegacy,
  readTarget: (factId: string) => ReturnType<typeof resolveAuditImportTargetFromArtifact>,
) {
  const { premiseRefs, add } = operandPremises(sf, file)
  try {
    add(operand, 'operand')
    const values = evaluateOperand(sf, operand, add).map(entry => entry.value)
    const premiseIndexes = premiseRefs.map((_, i) => i)
    const selectionComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
    const operandAlternatives = values.map((specifier, alternativeIndex) => {
      const { candidateDomain, ...resolved } = resolveAuditTargetCandidates(artifact, file, specifier, [], true)
      const resolution = { ...resolved, candidatePaths: candidateDomain ?? resolved.candidatePaths, selectionComplete }
      return { alternativeIndex, specifier, premiseIndexes, resolution }
    })
    const paths = operandAlternatives.flatMap(item => item.resolution.candidatePaths)
    if (paths.length > 256) return incomplete('QUERY_BUDGET_EXCEEDED')
    // Only the shared resolver may certify an exhaustive absent candidate set.
    const disjoint = paths.length > 0 && operandAlternatives.every(({ resolution }) =>
      resolution.status === 'proven-missing' && resolution.candidateEnumerationComplete)
    const qualifiedPositiveWitnesses = []
    if (fact.literalImportFactId) {
      const linked = file.facts.find(entry => entry.id === fact.literalImportFactId)
      if (values.length !== 1 || linked?.sourceSpecifier !== values[0]) {
        throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', 'Linked literal import contradicts its authenticated operand.')
      }
      const targetProof = readTarget(fact.literalImportFactId)
      if (targetProof.snapshotId !== base.snapshotId) throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', 'Target proof snapshot changed.')
      if (operandAlternatives[0].resolution.candidateEnumerationComplete &&
        targetProof.status === 'present' &&
        targetProof.candidatePaths.length === 1 &&
        isQualifiedDefaultEsmSelectedReference(
          artifact, file, values[0]!, targetProof.candidatePaths[0]!,
        )) {
        const target = artifact.files.find(entry => entry.path === targetProof.candidatePaths[0])
        if (target?.contentSha256) qualifiedPositiveWitnesses.push({
          importFactId: fact.literalImportFactId, targetPath: target.path, targetContentSha256: target.contentSha256, targetProof,
        })
      }
    }
    const parent = {
      ...base, outcome: disjoint ? 'disjoint-selected-domain' : 'finite', operandAlternatives, domainComplete: true,
      premiseRefs, qualifiedPositiveWitnesses,
      disjointProof: disjoint ? { rule: 'fixed-normalized-path-v1', values: [...new Set(paths)].sort(), premiseIndexes } : null,
      reasonCode: null,
    }
    const result: typeof parent & { expressionReferenceProof?: ExpressionReferenceProof } = parent
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_RESPONSE_BYTES) return incomplete('QUERY_BUDGET_EXCEEDED')
    if (disjoint || fact.literalImportFactId || fact.operandForm !== 'computed' || ts.isStringLiteral(operand) ||
        fact.extractionMethod !== 'typescript-ast' || file.status !== 'parsed' ||
        !selectionComplete || operandAlternatives.length !== 1) return result

    const { specifier, resolution, premiseIndexes: indexes } = operandAlternatives[0]!
    if (resolution.status !== 'present' || !resolution.candidateEnumerationComplete) return result
    const candidates = new Set(resolution.candidatePaths)
    const selected = artifact.files.filter(entry => candidates.has(entry.path))
    if (selected.length !== 1) return result
    const target = selected[0]!
    const resolutionPremiseRefs = captureDefaultExactReferencePremises(artifact, file, specifier, target, resolution.candidatePaths)
    if (!resolutionPremiseRefs) return result
    const expressionReferenceProof: ExpressionReferenceProof = {
      schemaVersion: '1.0.0', profile: 'js-ts-computed-exact-source-reference-v1', expressionFactId: fact.id,
      alternativeIndex: 0, specifier, targetPath: target.path, targetContentSha256: target.contentSha256!,
      premiseIndexes: indexes, resolutionPremiseRefs,
    }
    return appendComputedReferenceWithinBudget(result, expressionReferenceProof)
  } catch (error) {
    if (error instanceof DomainGap) return incomplete(error.reason)
    throw error
  }
}

function buildDestinationDomainProof(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact, sf: ts.SourceFile, operand: ts.Expression,
  { mode: _mode, resolverProfile: _resolverProfile, ...identity }: LegacyIdentity,
  linkedTarget: ReturnType<typeof resolveAuditImportTargetFromArtifact> | undefined,
): DestinationDomainProof {
  const originSpan = fact.span as ExactAuditSpan
  const operandSpan = fact.operandSpan as ExactAuditSpan
  const base = { ...identity, profile: DESTINATION_DOMAIN_PROFILE, originSpan, operandSpan } as const
  const incomplete = (reason: Gap): DestinationDomainProof => ({
    ...base, evaluationProfile: 'unknown', operandCompleteness: 'incomplete', operandPremiseRefs: [],
    alternatives: [], selectedTargetUpperBound: null, reasonCodes: [reason],
  })
  const { premiseRefs, add } = operandPremises(sf, file)
  const linkedFact = fact.literalImportFactId ? file.facts.find(entry => entry.id === fact.literalImportFactId) : undefined
  try {
    if (file.status !== 'parsed' || file.capabilities['dynamic-import-expressions'] !== 'complete' ||
        fact.extractionMethod !== 'typescript-ast' ||
        !((operand.parent as ts.CallExpression).arguments.length === 1)) return incomplete('INCOMPLETE_REFERENCE_PROFILE')
    add(operand, 'operand')
    const gaps = new Set<Gap>()
    const evaluated = evaluateOperand(sf, operand, add, { artifact, file, gaps })
    if (!evaluated.length) return { ...incomplete('UNSUPPORTED_EXPRESSION'), reasonCodes: [...gaps].sort() }
    const unique = new Map<string, OperandValue>()
    for (const entry of evaluated) {
      const previous = unique.get(entry.value)
      if (!previous || entry.modeled) unique.set(entry.value, previous ?
        { ...entry, pathPremises: pathPremisesFor(previous, entry) } : entry)
    }
    const values = [...unique.values()]
    if (values.some(entry => entry.form === 'url')) return incomplete('UNSUPPORTED_PATH_OPERATION')
    if (fact.literalImportFactId && (values.length !== 1 || values[0]?.value !== linkedFact?.sourceSpecifier)) {
      throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', 'Linked literal import contradicts its authenticated operand.')
    }
    const anyModeled = values.some(entry => entry.modeled)
    const premiseIndexes = premiseRefs.map((_, i) => i)
    const contexts: ExpressionReferenceContext[] = values.map(({ value, form, pathPremises }, alternativeIndex) => ({
      mechanism: 'dynamic-import', artifact, file, fact, originContentSha256: identity.originContentSha256,
      originSpan, operandSpan, alternativeIndex, value, linkedFact, modelPremises: pathPremises ?? [],
      valueKind: /^file:/i.test(value) ? 'file-url' : form === 'path' || path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)
        ? 'physical-path' : 'module-specifier',
    }))
    const qualified: DestinationAlternative[] = []
    let candidateCount = 0
    let resolutionPremiseCount = 0
    for (const context of contexts) {
      const alternative = qualifyExpressionDestination(context, premiseIndexes, linkedTarget)
      candidateCount += alternative.physicalEntries.length
      resolutionPremiseCount += alternative.resolutionPremiseRefs.length
      if (candidateCount > 256 || resolutionPremiseCount > 1024) return incomplete('QUERY_BUDGET_EXCEEDED')
      qualified.push(alternative)
    }
    const alternatives = qualified.map((entry, index): DestinationAlternative => {
      const checked = recheckExpressionDestination(contexts[index]!, entry)
      if (!values[index]!.modeled) return checked
      return { ...checked, qualification: checked.qualification === 'complete' ? 'partial' : checked.qualification,
        selectedTargetUpperBound: null, reasonCodes: [...checked.reasonCodes, 'STATIC_MODEL_ONLY' as const].sort() }
    })
    const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
    const selectedTargetUpperBound = !gaps.size && !anyModeled && inventoryComplete && alternatives.length &&
      alternatives.every(entry => entry.selectedTargetUpperBound !== null)
      ? [...new Set(alternatives.flatMap(entry => entry.selectedTargetUpperBound!))].sort() : null
    return {
      ...base, evaluationProfile: gaps.size ? 'unknown' :
        anyModeled ? values.every(entry => entry.modeled) ? 'bounded-static-path' : 'mixed' : 'bounded-string',
      operandCompleteness: gaps.size ? 'incomplete' : anyModeled ? 'modeled' : 'complete',
      operandPremiseRefs: premiseRefs, alternatives, selectedTargetUpperBound,
      reasonCodes: [...new Set([...gaps, ...alternatives.flatMap(entry => entry.reasonCodes),
        ...(!inventoryComplete ? ['INCOMPLETE_SELECTION' as const] : [])])].sort(),
    }
  } catch (error) {
    if (error instanceof DomainGap) return incomplete(error.reason)
    throw error
  } finally {
    readAuthenticatedAuditBytes(artifact, file)
  }
}
