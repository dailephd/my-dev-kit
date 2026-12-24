import { realpathSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import ts from 'typescript'
import { ConfiguredImportResolver } from '../languages/typescript/configuredImportResolver.js'
import { isJsTsSourceExtension } from '../languages/typescript/candidateShape.js'
import type {
  ExactAuditSpan, PackageReferenceProof, PackageReferenceReason, PackageReferenceRoute, PackageRouteEvidence,
  SourceAuditEvidenceArtifact, SourceAuditFact, SourceAuditFile, SourceReferencePremise,
} from '../symbol-index/auditEvidenceTypes.js'
import { PACKAGE_REFERENCE_PROFILE, PACKAGE_REFERENCE_REASON_CODES } from '../symbol-index/auditEvidenceTypes.js'
import { auditSpanAt, parseTypeScriptSource } from '../symbol-index/symbolExtractor.js'
import { readAuthenticatedAuditBytes } from '../source/readAuthenticatedAuditBytes.js'
import type {
  AuditImportTargetProof, AuthenticatedReferenceContext, OrdinaryReferenceAgreement, ReferenceTargetAgreement,
  ReferencePremises, findInstalledPackageRoot, inspectLocalPackageBases, nearestReferencePackage,
  readExternalPackageMetadata, resolveCompilerReference, selectPackageCondition, selectedInsideExternalPackage,
} from './resolveAuditImportTarget.js'
import { validatePackageReferenceProof } from '../symbol-index/validateAuditEvidence.js'

interface PackageReferenceDependencies {
  ReferencePremises: typeof ReferencePremises
  findInstalledPackageRoot: typeof findInstalledPackageRoot
  inspectLocalPackageBases: typeof inspectLocalPackageBases
  nearestReferencePackage: typeof nearestReferencePackage
  readExternalPackageMetadata: typeof readExternalPackageMetadata
  resolveCompilerReference: typeof resolveCompilerReference
  selectPackageCondition: typeof selectPackageCondition
  selectedInsideExternalPackage: typeof selectedInsideExternalPackage
  runtimeProfileIsDefault: () => boolean
  maxBytes: number
}

const packageSpecifier = /^(?<name>(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?<subpath>(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*)$/
const configuredSpecifier = /^[@~]?[a-zA-Z0-9_][a-zA-Z0-9_.~-]*(?:\/[a-zA-Z0-9_~][a-zA-Z0-9_.~-]*)*$/
const importsSpecifier = /^#[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$/
const packageTarget = /^\.\/(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/
const jsEntry = /\.(?:[cm]?js)$/
const declarationEntry = /\.d\.[cm]?ts$/

function unqualified(reason: PackageReferenceReason): never {
  throw new Error(reason)
}

function reasonFor(error: unknown, fallback: PackageReferenceReason): PackageReferenceReason {
  const message = error instanceof Error ? error.message : ''
  if (message === 'REFERENCE_PREMISE_BUDGET_EXCEEDED' || message === 'REFERENCE_CANDIDATE_BUDGET_EXCEEDED') {
    return 'REFERENCE_RESPONSE_BUDGET_EXCEEDED'
  }
  if (message === 'PATH_PROBE_FAILED' || message === 'UNSUPPORTED_PATH_ENTRY') return 'UNQUALIFIED_PATH_IDENTITY'
  return PACKAGE_REFERENCE_REASON_CODES.find(reason => reason === message) ?? fallback
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function exactEntry(value: unknown, key: string, imports: boolean): unknown {
  const entries = record(value)
  if (imports && !entries) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
  const keys = Object.keys(entries ?? {})
  const isSubpath = (candidate: string) => imports ? candidate.startsWith('#') : candidate.startsWith('.')
  if (!imports && !keys.some(isSubpath)) return key === '.' ? value : undefined
  if (keys.some(candidate => !isSubpath(candidate) || candidate.includes('*') ||
      !(imports ? importsSpecifier.test(candidate) : candidate === '.' || packageTarget.test(candidate)))) {
    unqualified('UNSUPPORTED_PACKAGE_ROUTE')
  }
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined
}

function referenceOccurrence(artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact, limit: number) {
  const bytes = readAuthenticatedAuditBytes(artifact, file, limit)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const source = parseTypeScriptSource(file.path, text)
  if ('parseDiagnostics' in source && Array.isArray(source.parseDiagnostics) && source.parseDiagnostics.length) return undefined
  const matches = (node: ts.Node) => {
    const span = auditSpanAt(source, file.path, node.getStart(source), node.end, true)
    return span.path === fact.span.path && span.startLine === fact.span.startLine &&
      span.startColumn === fact.span.startColumn && span.endLine === fact.span.endLine && span.endColumn === fact.span.endColumn
  }
  for (const statement of source.statements) {
    if (fact.kind === 'import' && ts.isImportDeclaration(statement) && matches(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === fact.sourceSpecifier) {
      const bindings = statement.importClause?.namedBindings
      const inlineTypes = bindings && ts.isNamedImports(bindings) && bindings.elements.some(item => item.isTypeOnly)
      const kind = statement.attributes ? 'unknown' : statement.importClause?.isTypeOnly ? 'type-only' :
        inlineTypes ? 'unknown' : 'value-bearing'
      return { source, operand: statement.moduleSpecifier, kind } as const
    }
    if (fact.kind === 'export' && ts.isExportDeclaration(statement) && statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === fact.sourceSpecifier) {
      const clause = statement.exportClause
      const nodes = !clause ? [statement] : ts.isNamespaceExport(clause) ? [clause] : clause.elements
      if (!nodes.some(matches)) continue
      const inlineTypes = clause && ts.isNamedExports(clause) && clause.elements.some(item => item.isTypeOnly)
      const kind = statement.attributes ? 'unknown' : statement.isTypeOnly ? 'type-only' : inlineTypes ? 'unknown' : 'value-bearing'
      return { source, operand: statement.moduleSpecifier, kind } as const
    }
  }
  return undefined
}

function registryDependency(importer: Record<string, unknown>, name: string, version: string): boolean {
  const declarations = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap(key => {
    const table = record(importer[key])
    return table && Object.hasOwn(table, name) ? [table[name]] : []
  })
  // Use the pinned compiler's version-range implementation. Retain the
  // existing direct registry declaration guard before testing the version.
  const { VersionRange } = ts as typeof ts & {
    VersionRange: { tryParse(text: string): { test(version: string): boolean } | undefined }
  }
  return declarations.length > 0 && declarations.every(value => typeof value === 'string' &&
    /^[0-9v~^*<>=| .-]+$/.test(value) && VersionRange?.tryParse(value)?.test(version))
}

function containedEntry(root: string, target: string): string {
  if (!packageTarget.test(target) || target.split('/').some(segment => segment.toLowerCase() === 'node_modules')) {
    unqualified('UNSUPPORTED_PACKAGE_ROUTE')
  }
  return path.posix.join(root, target)
}

function compilerMatchesTarget(actual: string, expected: string, root: string, options: ts.CompilerOptions): boolean {
  const matches = (target: string) => {
    if (actual === target) return true
    const extension = path.posix.extname(target)
    const stem = target.slice(0, -extension.length)
    const substitutes = extension === '.mjs' ? ['.mts', '.d.mts'] : extension === '.cjs' ? ['.cts', '.d.cts'] :
      extension === '.js' || extension === '.jsx' ? ['.ts', '.tsx', '.d.ts', '.jsx'] : []
    return substitutes.some(suffix => actual === stem + suffix)
  }
  if (matches(expected)) return true
  if (!options.rootDir || !options.outDir) return false
  const outputRelative = path.relative(options.outDir, path.join(root, expected))
  if (!outputRelative || path.isAbsolute(outputRelative) || outputRelative.split(path.sep)[0] === '..') return false
  return matches(path.relative(root, path.join(options.rootDir, outputRelative)).replace(/\\/g, '/'))
}

interface PackageEntry {
  root: string
  target: string | undefined
  installed?: { name: string; version: string }
}

export function resolveAuditPackageReference(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact, parent: AuditImportTargetProof,
  ordinary: NonNullable<AuditImportTargetProof['sourceReferenceProof']>, deps: PackageReferenceDependencies,
): PackageReferenceProof {
  const { snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importFactId,
    sourceSpecifier, resolutionPlatform } = ordinary
  const originSpan = fact.span as ExactAuditSpan
  const identity = {
    schemaVersion: '1.0.0', profile: PACKAGE_REFERENCE_PROFILE, pathIdentityProfile: ordinary.pathIdentityProfile,
    snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importFactId,
    originSpan, sourceSpecifier, resolutionPlatform,
  } as const
  const proof: PackageReferenceProof = {
    ...identity,
    ...qualifyPackageReference({ mechanism: 'ordinary', artifact, file, fact, value: sourceSpecifier,
      originContentSha256, originSpan }, parent, ordinary, deps, Buffer.byteLength(JSON.stringify(identity)) - 1),
  }
  validatePackageReferenceProof(proof, artifact, file, fact)
  return proof
}

export function qualifyPackageReference(
  context: AuthenticatedReferenceContext, parent: ReferenceTargetAgreement, ordinary: OrdinaryReferenceAgreement,
  deps: PackageReferenceDependencies, identityBytes = 0,
): PackageRouteEvidence & { premiseRefs: SourceReferencePremise[] } {
  const { artifact, file, fact, originContentSha256, value: sourceSpecifier } = context
  const resolutionPlatform = process.platform === 'win32' ? 'win32' : 'posix'
  const proof: PackageRouteEvidence & { premiseRefs: SourceReferencePremise[] } = {
    resolutionMode: null,
    compilerVersion: ts.version, nodeVersion: process.version, referenceKind: 'unknown', routeKind: 'unknown',
    packageScope: null, packageName: null, packageRoot: null, packageVersion: null, routes: [], routeCompleteness: 'unsupported',
    selectedTargetUpperBound: null, premiseRefs: [], reasonCodes: [],
  }
  const occurrence = context.mechanism === 'ordinary' ? referenceOccurrence(artifact, file, fact, deps.maxBytes) : undefined
  proof.referenceKind = context.mechanism === 'dynamic-import' ? 'value-bearing' : occurrence?.kind ?? 'unknown'
  const required: ('compiler' | 'value')[] = proof.referenceKind === 'type-only' ? ['compiler'] :
    proof.referenceKind === 'value-bearing' ? ['compiler', 'value'] : []
  const routes = new Map<PackageReferenceRoute['role'], PackageReferenceRoute>()
  const reasons = new Set<PackageReferenceReason>()
  const root = realpathSync.native(artifact.source.projectRoot)
  const premises = new deps.ReferencePremises(root, true)
  const selected = new Map(artifact.files.map(entry => [entry.path, entry]))
  const physicalRoute = (role: 'compiler' | 'value', entry: string): PackageReferenceRoute => {
    const inventory = selected.get(entry)
    const observed = premises.capture('candidate', entry, deps.maxBytes)
    if (observed.state !== 'file' || !observed.contentSha256) {
      unqualified(role === 'value' ? 'VALUE_ROUTE_UNRESOLVED' : 'COMPILER_ROUTE_UNRESOLVED')
    }
    const foldedConflict = resolutionPlatform === 'win32' && !inventory &&
      artifact.files.some(item => item.path.toLowerCase() === entry.toLowerCase())
    const selectedDomainRelation = inventory
      ? inventory.contentSha256 === observed.contentSha256 && inventory.sizeBytes === observed.sizeBytes ? 'selected' : 'unknown'
      : parent.selectionComplete && !foldedConflict ? 'outside-selection' : 'unknown'
    if (selectedDomainRelation === 'unknown') reasons.add(parent.selectionComplete ? 'RECORDED_TARGET_CONFLICT' : 'INCOMPLETE_SELECTION')
    const identity = { status: 'qualified', path: entry, contentSha256: observed.contentSha256, selectedDomainRelation } as const
    return role === 'value' ? { ...identity, role, entryKind: 'value' } :
      { ...identity, role, entryKind: declarationEntry.test(entry) ? 'declaration' : 'source' }
  }
  const attempt = (role: 'compiler' | 'value', action: () => PackageReferenceRoute) => {
    try {
      routes.set(role, action())
    } catch (error) {
      const reasonCode = reasonFor(error, role === 'compiler' ? 'COMPILER_ROUTE_UNRESOLVED' : 'VALUE_ROUTE_UNRESOLVED')
      reasons.add(reasonCode)
      routes.set(role, { role, status: 'indeterminate', reasonCode })
    }
  }
  let phase: PackageReferenceReason = 'UNQUALIFIED_PATH_IDENTITY'
  let blockingReason: PackageReferenceReason | undefined
  const installedRoots = new Set<string>()
  try {
    if (premises.capture('path', file.path, deps.maxBytes).contentSha256 !== originContentSha256) {
      unqualified('REFERENCE_PREMISE_CHANGED')
    }
    if (proof.referenceKind === 'unknown') unqualified('UNQUALIFIED_REFERENCE_KIND')
    if (!configuredSpecifier.test(sourceSpecifier) && !importsSpecifier.test(sourceSpecifier) &&
        !sourceSpecifier.startsWith('node:')) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
    phase = 'UNQUALIFIED_CONFIGURATION'
    const resolver = new ConfiguredImportResolver(root, name => {
      const observed = premises.capture('config', name)
      if (observed.state === 'directory') unqualified('UNQUALIFIED_CONFIGURATION')
      return observed.bytes
    }, true)
    const configured = resolver.packageReferenceContext(sourceSpecifier, file.path)
    if (!configured) unqualified('UNQUALIFIED_CONFIGURATION')
    if (!configured.mode || !deps.runtimeProfileIsDefault() || declarationEntry.test(file.path)) unqualified('UNSUPPORTED_RESOLUTION_MODE')
    const { options } = configured

    phase = 'UNQUALIFIED_PACKAGE_SCOPE'
    const scope = deps.nearestReferencePackage(premises, file.path)
    const metadata = scope ? deps.readExternalPackageMetadata(premises, scope.path, true) : undefined
    proof.packageScope = scope?.path ?? null
    const scopeRoot = scope ? path.posix.dirname(scope.path) : null
    if (configured.mode === 'nodenext') {
      if (!/\.[m][jt]s$/.test(file.path) && !(scope?.type === 'module' && /\.[jt]sx?$/.test(file.path))) {
        unqualified('UNSUPPORTED_RESOLUTION_MODE')
      }
      if (occurrence) occurrence.source.impliedNodeFormat = ts.ModuleKind.ESNext
    }
    if (occurrence && ts.getModeForUsageLocation(occurrence.source, occurrence.operand, options) !== ts.ModuleKind.ESNext) {
      unqualified('UNSUPPORTED_RESOLUTION_MODE')
    }
    proof.resolutionMode = configured.mode === 'nodenext' ? 'nodenext-esm' : 'bundler-esm'
    const compiler = () => deps.resolveCompilerReference(root, premises, sourceSpecifier, file.path, options, true)
    const moduleMetadata = (data: Record<string, unknown>) => {
      if (data.browser !== undefined || data.typesVersions !== undefined ||
          data.type !== undefined && data.type !== 'module' && data.type !== 'commonjs') unqualified('UNSUPPORTED_PACKAGE_ROUTE')
    }
    if (metadata?.browser !== undefined) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
    const bindIdentity = (data: Record<string, unknown>, directory: string) => {
      if ((data.name !== undefined && (typeof data.name !== 'string' || !packageSpecifier.test(data.name) ||
          packageSpecifier.exec(data.name)?.groups?.subpath)) ||
          (data.version !== undefined && (typeof data.version !== 'string' || !versionPattern.test(data.version)))) {
        unqualified('UNQUALIFIED_PACKAGE_IDENTITY')
      }
      proof.packageRoot = directory
      proof.packageName = typeof data.name === 'string' ? data.name : null
      proof.packageVersion = typeof data.version === 'string' ? data.version : null
    }

    phase = 'UNQUALIFIED_LOCAL_SHADOWING'
    const local = !sourceSpecifier.startsWith('node:') && deps.inspectLocalPackageBases(premises, file.path, configured.bases)
    if (local) {
      proof.routeKind = 'configured-local'
      attempt('compiler', () => {
        if (local.blocked) unqualified('UNQUALIFIED_LOCAL_SHADOWING')
        const resolved = compiler()
        // Dotted stems can retain an ordinary witness, but a compiler route
        // still requires the compiler to select that physical file.
        if (!resolved) unqualified('COMPILER_ROUTE_UNRESOLVED')
        if (!local.paths.includes(resolved.path) || !isJsTsSourceExtension(path.posix.extname(resolved.path)) ||
            resolved.isExternalLibraryImport || resolved.redirected) unqualified('UNQUALIFIED_LOCAL_SHADOWING')
        const route = physicalRoute('compiler', resolved.path)
        if ('selectedDomainRelation' in route && route.selectedDomainRelation !== 'selected') reasons.add('UNQUALIFIED_LOCAL_SHADOWING')
        return route
      })
      if (required.includes('value')) {
        // TypeScript paths/baseUrl do not establish a runtime alias policy.
        attempt('value', () => unqualified('VALUE_ROUTE_UNRESOLVED'))
      }
    } else if (isBuiltin(sourceSpecifier)) {
      proof.routeKind = 'node-builtin'
      if (configured.mode !== 'nodenext') unqualified('UNSUPPORTED_RESOLUTION_MODE')
      attempt('compiler', () => {
        const resolved = compiler()
        if (!resolved || resolved.redirected || !isJsTsSourceExtension(path.posix.extname(resolved.path))) {
          unqualified('COMPILER_ROUTE_UNRESOLVED')
        }
        return physicalRoute('compiler', resolved.path)
      })
      if (required.includes('value')) routes.set('value', { role: 'value', status: 'qualified', entryKind: 'builtin', builtinSpecifier: sourceSpecifier })
    } else {
      phase = 'UNSUPPORTED_PACKAGE_ROUTE'
      const imported = importsSpecifier.test(sourceSpecifier)
      const parts = packageSpecifier.exec(sourceSpecifier)?.groups
      if (!imported && !parts) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
      const self = parts?.name === metadata?.name && !!parts && metadata?.exports !== undefined
      proof.routeKind = imported ? 'package-imports' : self ? 'package-self-reference' : 'installed-package'
      if (imported || self) {
        if (!metadata || scopeRoot === null) unqualified('UNQUALIFIED_PACKAGE_SCOPE')
        moduleMetadata(metadata)
        bindIdentity(metadata, scopeRoot)
      }
      const conditions = new Set(['import', ...(configured.mode === 'nodenext' ? ['node'] : [])])
      const installed = new Map<string, { root: string; metadata: Record<string, unknown>; version: string }>()
      const installedRoute = (name: string, subpath: string, role: 'compiler' | 'value'): PackageEntry => {
        let pkg = installed.get(name)
        if (!pkg) {
          const packageRoot = deps.findInstalledPackageRoot(premises, imported ? scope!.path : file.path, name)
          if (!packageRoot || !metadata) unqualified('UNQUALIFIED_PACKAGE_IDENTITY')
          let data: Record<string, unknown>
          try {
            data = deps.readExternalPackageMetadata(premises, packageRoot + '/package.json', true)
          } catch (error) {
            unqualified(reasonFor(error, 'UNQUALIFIED_PACKAGE_IDENTITY'))
          }
          moduleMetadata(data)
          if (data.name !== name || typeof data.version !== 'string' || !versionPattern.test(data.version) ||
              !registryDependency(metadata, name, data.version)) unqualified('UNQUALIFIED_PACKAGE_IDENTITY')
          pkg = { root: packageRoot, metadata: data, version: data.version }
          installed.set(name, pkg)
        }
        installedRoots.add(pkg.root)
        if (!imported) bindIdentity(pkg.metadata, pkg.root)
        const data = pkg.metadata
        if (configured.mode === 'bundler' && data.exports === undefined &&
            data.module !== undefined && data.module !== data.main) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
        const active = role === 'compiler' ? new Set([...conditions, 'types']) : conditions
        const fallback = role === 'compiler' ? data.types ?? data.typings ?? data.main : data.main
        const target = data.exports !== undefined ? deps.selectPackageCondition(exactEntry(data.exports, subpath ? '.' + subpath : '.', false), active)
          : !subpath && typeof fallback === 'string' ? (fallback.startsWith('./') ? fallback : './' + fallback) : undefined
        return { root: pkg.root, target, installed: { name, version: pkg.version } }
      }
      const packageEntry = (role: 'compiler' | 'value'): PackageEntry => {
        if (!imported && !self) return installedRoute(parts!.name, parts!.subpath, role)
        const active = role === 'compiler' ? new Set([...conditions, 'types']) : conditions
        const key = imported ? sourceSpecifier : parts!.subpath ? '.' + parts!.subpath : '.'
        const target = deps.selectPackageCondition(exactEntry(imported ? metadata!.imports : metadata!.exports, key, imported), active)
        if (!target || target.startsWith('./')) return { root: scopeRoot!, target }
        const redirect = imported && packageSpecifier.exec(target)?.groups
        if (!redirect || isBuiltin(target) || redirect.name === metadata!.name) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
        return installedRoute(redirect.name, redirect.subpath, role)
      }
      for (const role of required) {
        attempt(role, () => {
          const entry = packageEntry(role)
          if (!entry.target) unqualified(role === 'value' ? 'VALUE_ROUTE_UNRESOLVED' : 'COMPILER_ROUTE_UNRESOLVED')
          const expected = containedEntry(entry.root, entry.target)
          if (role === 'value') {
            if (!jsEntry.test(expected)) unqualified('UNSUPPORTED_PACKAGE_ROUTE')
            const route = physicalRoute('value', expected)
            if (deps.nearestReferencePackage(premises, expected)?.path !== path.posix.join(entry.root, 'package.json')) {
              unqualified('UNQUALIFIED_PACKAGE_SCOPE')
            }
            return route
          }
          const resolved = compiler()
          if (!resolved || resolved.redirected || !isJsTsSourceExtension(path.posix.extname(resolved.path)) ||
              entry.installed && (!imported && !resolved.isExternalLibraryImport || resolved.packageId?.name !== entry.installed.name ||
                resolved.packageId.version !== entry.installed.version) ||
              !entry.installed && resolved.isExternalLibraryImport ||
              entry.root !== '.' && !resolved.path.startsWith(entry.root + '/') ||
              !compilerMatchesTarget(resolved.path, expected, root, entry.installed ? {} : options)) {
            unqualified('COMPILER_ROUTE_UNRESOLVED')
          }
          if (deps.nearestReferencePackage(premises, resolved.path)?.path !== path.posix.join(entry.root, 'package.json')) {
            unqualified('UNQUALIFIED_PACKAGE_SCOPE')
          }
          return physicalRoute('compiler', resolved.path)
        })
      }
    }
  } catch (error) {
    blockingReason = reasonFor(error, phase)
    reasons.add(blockingReason)
  }

  const bound = [...new Set([...routes.values()].flatMap(route =>
    'selectedDomainRelation' in route && route.selectedDomainRelation === 'selected' ? [route.path] : []))].sort()
  if (!parent.selectionComplete) reasons.add('INCOMPLETE_SELECTION')
  if (!bound.length && [...installedRoots].some(directory => deps.selectedInsideExternalPackage(artifact, directory))) {
    reasons.add('INCOMPLETE_SELECTION')
  }
  const persisted = context.mechanism === 'dynamic-import' ? context.linkedFact?.targetPaths : undefined
  const conflicts = [...(fact.targetPaths ?? []), ...(persisted ?? []), ...(parent.status === 'present' ? parent.candidatePaths : []),
    ...(ordinary.qualifiedReference ? [ordinary.qualifiedReference.targetPath] : [])].some(entry => !bound.includes(entry))
  if (conflicts || parent.status === 'proven-missing' && bound.length > 0) reasons.add('RECORDED_TARGET_CONFLICT')

  const discard = (reason: PackageReferenceReason) => {
    routes.clear()
    reasons.clear()
    reasons.add(reason)
    blockingReason = reason
    proof.packageScope = proof.packageRoot = proof.packageName = proof.packageVersion = null
    proof.routeKind = 'unknown'
    proof.premiseRefs = []
  }
  try {
    proof.premiseRefs = premises.recheck()
    if (realpathSync.native(artifact.source.projectRoot) !== root) unqualified('REFERENCE_PREMISE_CHANGED')
    readAuthenticatedAuditBytes(artifact, file, deps.maxBytes)
  } catch {
    discard('REFERENCE_PREMISE_CHANGED')
  }
  const finish = () => {
    proof.routes = required.map(role => routes.get(role) ?? {
      role, status: 'indeterminate',
      reasonCode: blockingReason ?? (role === 'compiler' ? 'COMPILER_ROUTE_UNRESOLVED' : 'VALUE_ROUTE_UNRESOLVED'),
    })
    proof.reasonCodes = [...new Set([...reasons, ...proof.routes.flatMap(route => route.status === 'indeterminate' ? [route.reasonCode] : [])])].sort()
    proof.routeCompleteness = !proof.reasonCodes.length && required.length ? 'complete' :
      proof.routes.some(route => route.status === 'qualified') ? 'partial' : 'unsupported'
    proof.selectedTargetUpperBound = proof.routeCompleteness === 'complete' ? bound : null
  }
  finish()
  if (proof.reasonCodes.includes('REFERENCE_RESPONSE_BUDGET_EXCEEDED') ||
      Buffer.byteLength(JSON.stringify(proof)) + identityBytes > deps.maxBytes) {
    discard('REFERENCE_RESPONSE_BUDGET_EXCEEDED')
    finish()
  }
  return proof
}
