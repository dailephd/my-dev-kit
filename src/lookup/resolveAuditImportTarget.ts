import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { createDefaultRegistry } from '../languages/registry.js'
import { PythonAdapter } from '../languages/python/adapter.js'
import { TypeScriptAdapter, enumerateJsTsCandidatePaths } from '../languages/typescript/adapter.js'
import { CONFIGURED_SOURCE_EXTENSIONS, ConfiguredImportResolver, hasUniqueJsonProperties } from '../languages/typescript/configuredImportResolver.js'
import { classifyJsTsCandidateShape, isOrdinaryJsTsPathSegment } from '../languages/typescript/candidateShape.js'
import type {
  DestinationAlternative, DestinationPhysicalEntry, ExactAuditSpan, PackageReferenceProof, ResourceReferenceProof,
  SourceAuditEvidenceArtifact, SourceAuditFact, SourceAuditFile, SourceReferencePremise,
} from '../symbol-index/auditEvidenceTypes.js'
import { SOURCE_AUDIT_SCHEMA_VERSION } from '../symbol-index/auditEvidenceTypes.js'
import { auditSpanAt, parseTypeScriptSource } from '../symbol-index/symbolExtractor.js'
import { readAuthenticatedAuditBytes } from '../source/readAuthenticatedAuditBytes.js'
import { assertSourceAuditFileFresh, readSourceAuditEvidence, SourceAuditEvidenceError } from './readSourceAuditEvidence.js'
import { ensureInsideProjectRoot, readSourceBytes, UnsafeSourceError } from './getSourceSlice.js'
import { qualifyPackageReference, resolveAuditPackageReference } from './resolveAuditPackageReference.js'
import { qualifyResourceReference, resolveAuditResourceReference } from './resolveAuditResourceReference.js'

/** Internal occurrence authority shared by query-time qualification owners. */
export type AuthenticatedReferenceContext = {
  artifact: SourceAuditEvidenceArtifact
  file: SourceAuditFile
  fact: SourceAuditFact
  originContentSha256: string
  originSpan: ExactAuditSpan
} & (
  | { mechanism: 'ordinary'; value: string }
  | { mechanism: 'dynamic-import'; operandSpan: ExactAuditSpan; alternativeIndex: number; value: string;
      valueKind: DestinationAlternative['valueKind']; linkedFact?: SourceAuditFact; modelPremises: readonly SourceReferencePremise[] }
)

export type ExpressionReferenceContext = Extract<AuthenticatedReferenceContext, { mechanism: 'dynamic-import' }>
export type ReferenceTargetAgreement = Pick<AuditImportTargetProof, 'status' | 'candidatePaths' | 'selectionComplete'>
export type OrdinaryReferenceAgreement = Pick<SourceReferenceProof, 'qualifiedReference'>

interface SourceReferenceProof {
  schemaVersion: '1.0.0'
  profile: 'js-ts-selected-source-reference-v1'
  pathIdentityProfile: 'selected-source-path-v1'
  snapshotId: string
  selectionFingerprint: string
  selectedDomainDigest: string
  originFile: string
  originContentSha256: string
  importFactId: string
  sourceSpecifier: string
  resolutionPlatform: 'win32' | 'posix'
  candidateEnumerationComplete: boolean
  candidateDomain: string[] | null
  qualifiedReference: { targetPath: string; targetContentSha256: string; referenceKind: 'selected-source-reference' } | null
  premiseRefs: SourceReferencePremise[]
  reasonCode: string | null
}

/**
 * Filesystem/source-selection evidence for one recorded import or JS/TS re-export fact. It is NOT a claim that the import
 * binds semantically; the fact's own importResolution and targetPaths keep their meanings.
 */
export interface AuditImportTargetProof {
  schemaVersion: '1.1.0'
  mode: 'audit-import-target'
  snapshotId: string
  importFactId: string
  originFile: string
  sourceSpecifier: string
  status: 'present' | 'proven-missing' | 'outside-selected-roots' | 'indeterminate'
  candidatePaths: string[]
  selectionComplete: boolean
  reasonCode: string
  sourceReferenceProof?: SourceReferenceProof
  directExternalReferenceProof?: DirectExternalReferenceProof
  packageReferenceProof?: PackageReferenceProof
  resourceReferenceProof?: ResourceReferenceProof
  declarationProof?: {
    scope: 'selected-ordinary-jvm-sources'
    targetKind: NonNullable<SourceAuditFact['jvmImportTarget']>['kind']
    targetQualifiedName: string | null
    targetPackageName: string | null
    domainComplete: boolean
    packageWitnessFactIds: string[]
    matchingDeclarationFactIds: string[]
    matchingSourcePaths: string[]
    matchingQualifiedNames: string[]
    incompletenessReasons: string[]
  }
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function findImportFact(artifact: SourceAuditEvidenceArtifact, factId: string): { file: SourceAuditFile; fact: SourceAuditFact } {
  for (const file of artifact.files) {
    const fact = file.facts.find((candidate) => candidate.id === factId)
    if (!fact) continue
    const reExport = fact.kind === 'export' && fact.exportOrigin === 're-export' &&
      typeof fact.sourceSpecifier === 'string' && fact.sourceSpecifier.length > 0 &&
      (file.language === 'typescript' || file.language === 'javascript')
    if (fact.kind !== 'import' && !reExport) {
      throw new SourceAuditEvidenceError('AUDIT_FACT_NOT_IMPORT', `Fact "${factId}" is a ${fact.kind} fact, not an import fact.`)
    }
    if (fact.span.path !== file.path) {
      throw new SourceAuditEvidenceError('AUDIT_EVIDENCE_INVALID', `Import fact "${factId}" span path does not match its recorded file.`)
    }
    return { file, fact }
  }
  throw new SourceAuditEvidenceError('AUDIT_FACT_NOT_FOUND', `No source-audit fact with id "${factId}" is recorded in this index.`)
}

function insideSelectedRoots(roots: readonly string[], candidate: string): boolean {
  return roots.some((root) => root === '.' || candidate === root || candidate.startsWith(`${root}/`))
}

/** True when the candidate is lexically inside the project root; ".." prefixed paths are never followed. */
function insideProjectRoot(candidate: string): boolean {
  return candidate !== '' && candidate !== '..' && !candidate.startsWith('../') && !candidate.startsWith('/') && !/^[A-Za-z]:/.test(candidate)
}

type ProbeResult = 'absent' | 'exists' | 'unknown'

/** Read-only existence probe of one already-enumerated, root-contained candidate; never reads content. */
function probeCandidate(projectRoot: string, candidate: string): ProbeResult {
  try {
    fs.lstatSync(path.resolve(projectRoot, candidate))
    return 'exists'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : 'unknown'
  }
}

/**
 * Decides a complete, enumerated candidate set when no candidate is a selected file. `proven-missing`
 * requires: every candidate inside the project and the selected roots, a complete selection, and no
 * candidate present on disk (a present-but-unselected candidate is excluded or newer than the index).
 */
function classifyAbsentCandidates(
  projectRoot: string,
  roots: readonly string[],
  candidates: readonly string[],
  selectionComplete: boolean,
): { status: AuditImportTargetProof['status']; reasonCode: string } {
  if (candidates.some((candidate) => !insideSelectedRoots(roots, candidate))) {
    return { status: 'outside-selected-roots', reasonCode: 'CANDIDATE_OUTSIDE_SELECTED_ROOTS' }
  }
  if (!selectionComplete) return { status: 'indeterminate', reasonCode: 'SELECTION_INCOMPLETE' }
  const probes = candidates.map((candidate) => probeCandidate(projectRoot, candidate))
  if (probes.includes('unknown')) return { status: 'indeterminate', reasonCode: 'CANDIDATE_PROBE_FAILED' }
  if (probes.includes('exists')) return { status: 'indeterminate', reasonCode: 'CANDIDATE_EXISTS_BUT_NOT_SELECTED' }
  return { status: 'proven-missing', reasonCode: 'ALL_CANDIDATES_ABSENT_IN_COMPLETE_SELECTION' }
}

/**
 * Read-only existence proof for one indexed import or JS/TS re-export fact. Uses the identity-verified source-audit artifact,
 * the existing language resolvers and the recorded selected inventory. NodeNext checks the mode of an
 * existing fact using the same parser on authenticated origin bytes. This lookup never rebuilds the
 * index or writes anything. Unresolved is never translated into missing without a complete enumerated
 * candidate set in a complete selection. Re-export chains are not traversed: a present immediate target
 * says nothing about its exported bindings, cycles, external dependencies or global reference coverage.
 */
export function resolveAuditImportTarget(indexDir: string, importFactId: string, directExternalReferenceProof?: true,
  packageReferenceProof?: true, resourceReferenceProof?: true): AuditImportTargetProof {
  return resolveAuditImportTargetFromArtifact(readSourceAuditEvidence(indexDir), importFactId, directExternalReferenceProof,
    packageReferenceProof, resourceReferenceProof)
}

export function resolveAuditImportTargetFromArtifact(
  artifact: SourceAuditEvidenceArtifact, importFactId: string, directExternalReferenceProof?: true, packageReferenceProof?: true,
  resourceReferenceProof?: true,
): AuditImportTargetProof {
  if (resourceReferenceProof !== undefined && (resourceReferenceProof !== true ||
      directExternalReferenceProof !== undefined || packageReferenceProof !== undefined)) {
    throw new Error('INVALID_RESOURCE_REFERENCE_PROOF_SELECTOR: Expected only resource-reference proof negotiation.')
  }
  if (resourceReferenceProof && artifact.schemaVersion !== '1.2.0') {
    throw new Error('INVALID_RESOURCE_REFERENCE_PROOF_SCHEMA: Resource-reference proof requires source audit schema 1.2.0.')
  }
  if (packageReferenceProof !== undefined && (packageReferenceProof !== true || directExternalReferenceProof !== undefined)) {
    throw new Error('INVALID_PACKAGE_REFERENCE_PROOF_SELECTOR: Expected only package-reference proof negotiation.')
  }
  if (packageReferenceProof && artifact.schemaVersion !== '1.2.0') {
    throw new Error('INVALID_PACKAGE_REFERENCE_PROOF_SCHEMA: Package-reference proof requires source audit schema 1.2.0.')
  }
  if (directExternalReferenceProof && artifact.schemaVersion !== '1.2.0') {
    throw new Error('Direct external reference proof requires source audit schema 1.2.0.')
  }
  const { file, fact } = findImportFact(artifact, importFactId)
  // The origin file must still be the indexed one before any conclusion is drawn from its import.
  assertSourceAuditFileFresh(artifact, file)

  const selectionComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const specifier = fact.sourceSpecifier
  if ((packageReferenceProof || resourceReferenceProof) && (!specifier || !file.contentSha256 || fact.extractionMethod !== 'typescript-ast' ||
      (file.language !== 'typescript' && file.language !== 'javascript') || !isBoundedReferenceSpecifier(specifier) ||
      Buffer.byteLength(file.path) > 4096 || fact.span.startColumn === null || fact.span.endLine === null ||
      fact.span.endColumn === null)) {
    const profile = resourceReferenceProof ? 'RESOURCE' : 'PACKAGE'
    throw new Error(`INVALID_${profile}_REFERENCE_FACT: Expected a bounded JS/TS reference with an exact span.`)
  }

  const proof = (status: AuditImportTargetProof['status'], candidatePaths: readonly string[], reasonCode: string): AuditImportTargetProof => ({
    schemaVersion: SOURCE_AUDIT_SCHEMA_VERSION,
    mode: 'audit-import-target',
    snapshotId: artifact.source.snapshotId,
    importFactId,
    originFile: file.path,
    sourceSpecifier: specifier ?? '',
    status,
    candidatePaths: [...new Set(candidatePaths)].sort(compareText),
    selectionComplete,
    reasonCode,
  })

  if (!specifier) return proof('indeterminate', [], 'NO_STATIC_SPECIFIER')

  if (file.language === 'java' || file.language === 'kotlin') {
    const target = fact.jvmImportTarget
    const targetName = target?.qualifiedName ?? null
    const ordinary = artifact.files.filter((entry) => /\.(java|kt)$/i.test(entry.path))
    const reasons: string[] = []
    if (!selectionComplete) reasons.push('SELECTION_INCOMPLETE')
    if (!target || target.kind === 'unsupported' || !targetName) reasons.push('UNSUPPORTED_JVM_TARGET')
    if (!/\.(java|kt)$/i.test(file.path)) reasons.push('SCRIPT_SEMANTICS_UNSUPPORTED')
    for (const entry of ordinary) {
      assertSourceAuditFileFresh(artifact, entry)
      if (entry.jvmPackageName === undefined) reasons.push(`UNKNOWN_PACKAGE:${entry.path}`)
      if (entry.capabilities.jvmDeclarations !== 'complete') reasons.push(`INCOMPLETE_DECLARATIONS:${entry.path}`)
      if (entry.diagnostics.some((diagnostic) => /truncat|dropped/.test(diagnostic.code))) reasons.push(`TRUNCATED_EVIDENCE:${entry.path}`)
    }
    const declarations = ordinary.flatMap((entry) => entry.facts.filter((candidate) => candidate.kind === 'declaration' && candidate.jvmDeclaration).map((candidate) => ({ file: entry, fact: candidate, identity: candidate.jvmDeclaration! })))
    const matches = (targetName && target?.kind !== 'unsupported' && /\.(java|kt)$/i.test(file.path)
      ? declarations.filter((candidate) => candidate.identity.qualifiedName === targetName && (target?.kind === 'kotlin-direct' || candidate.identity.role === 'type')) : []
    ).sort((a, b) => compareText(a.fact.id, b.fact.id))
    // A nested type's package cannot be inferred by splitting its final component. Use observed
    // package identities, preserving uncertainty when more than one package partition is possible.
    const packages = [...new Set(ordinary.flatMap((entry) => entry.jvmPackageName !== undefined && targetName && (entry.jvmPackageName === '' ? !targetName.includes('.') : targetName.startsWith(`${entry.jvmPackageName}.`)) ? [entry.jvmPackageName] : []))]
    const matchingPackages = [...new Set(matches.map((candidate) => candidate.identity.packageName))]
    const targetPackage = matchingPackages.length === 1 ? matchingPackages[0]! : packages.length === 1 ? packages[0]! : null
    const witnesses = targetPackage === null ? [] : declarations.filter((candidate) => candidate.identity.packageName === targetPackage)
    if (targetPackage === null) reasons.push('TARGET_PACKAGE_UNESTABLISHED')
    if (witnesses.length === 0) reasons.push('NO_PACKAGE_WITNESS')
    const domainComplete = reasons.length === 0
    const status = domainComplete ? matches.length > 0 ? 'present' : 'proven-missing' : 'indeterminate'
    return {
      ...proof(status, [], status === 'present' ? 'QUALIFIED_DECLARATION_MATCH' : status === 'proven-missing' ? 'ABSENT_IN_COMPLETE_JVM_DECLARATION_DOMAIN' : 'JVM_DECLARATION_DOMAIN_INCOMPLETE'),
      declarationProof: {
        scope: 'selected-ordinary-jvm-sources', targetKind: target?.kind ?? 'unsupported', targetQualifiedName: targetName,
        targetPackageName: targetPackage, domainComplete,
        packageWitnessFactIds: witnesses.map((candidate) => candidate.fact.id).sort(compareText),
        matchingDeclarationFactIds: matches.map((candidate) => candidate.fact.id),
        matchingSourcePaths: matches.map((candidate) => candidate.file.path),
        matchingQualifiedNames: matches.map((candidate) => candidate.identity.qualifiedName),
        incompletenessReasons: [...new Set(reasons)].sort(compareText),
      },
    }
  }

  const esm = fact.kind === 'export' || file.facts.some(entry => entry.literalImportFactId === fact.id)
  const resolution = resolveAuditTargetCandidates(artifact, file, specifier, fact.importedNames ?? [], esm)
  const legacy = proof(resolution.status, resolution.candidatePaths, resolution.reasonCode)
  if (artifact.schemaVersion !== '1.2.0' || !file.contentSha256 || fact.extractionMethod !== 'typescript-ast' ||
      (file.language !== 'typescript' && file.language !== 'javascript') ||
      !isBoundedReferenceSpecifier(specifier) || Buffer.byteLength(file.path) > 4096) return legacy
  const sourceReferenceProof = buildSourceReferenceProof(artifact, file, fact, specifier, legacy)
  const external = directExternalReferenceProof && buildDirectExternalReferenceProof(artifact, file, fact, legacy, sourceReferenceProof)
  const packageProof = packageReferenceProof && resolveAuditPackageReference(
    artifact, file, fact, legacy, sourceReferenceProof, packageReferenceDependencies)
  const resourceProof = resourceReferenceProof && resolveAuditResourceReference(
    artifact, file, fact, legacy, sourceReferenceProof, resourceReferenceDependencies)
  return {
    ...legacy, sourceReferenceProof,
    ...(external ? { directExternalReferenceProof: external } : {}),
    ...(packageProof ? { packageReferenceProof: packageProof } : {}),
    ...(resourceProof ? { resourceReferenceProof: resourceProof } : {}),
  }
}

/** A completeness premise belongs to the candidate resolver, independent of operand evaluation. */
interface AuditCandidateResolution {
  status: AuditImportTargetProof['status']
  candidatePaths: string[]
  reasonCode: string
  candidateEnumerationComplete: boolean
  candidateDomain: readonly string[] | null
}

function runtimeProfileIsDefault(): boolean {
  if (process.env.NODE_OPTIONS?.trim()) return false
  const hasResolverOptions = process.execArgv.some(arg =>
    /^--(?:experimental-loader|loader|import|require|conditions|preserve-symlinks(?:-main)?)(?:=|$)/.test(arg) ||
    /^-[rC]/.test(arg))
  if (!hasResolverOptions || !process.argv[1]) return true
  // The bundled CLI is its own entry point. Programmatic and source development
  // callers can have a tool loader of their own, independent of the fixed
  // resolver profile used to inspect target source.
  try {
    return fs.realpathSync(process.argv[1]) !== fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

function* defaultConfigurationPaths(origin: string): Iterable<string> {
  let directory = path.posix.dirname(origin)
  for (;;) {
    yield path.posix.join(directory, 'tsconfig.json')
    yield path.posix.join(directory, 'jsconfig.json')
    if (directory === '.') return
    directory = path.posix.dirname(directory)
  }
}

/** Qualify only implicit default source mapping. A source snapshot does not pin compiler options. */
function defaultSourceMapping(projectRoot: string, origin: string): boolean {
  for (const config of defaultConfigurationPaths(origin)) {
    if (probeCandidate(projectRoot, config) !== 'absent') return false
  }
  return true
}

function isOrdinaryPathSegment(segment: string): boolean {
  return isOrdinaryJsTsPathSegment(segment, process.platform === 'win32')
}

export function relativeCandidate(origin: string, localPath: string): string {
  const relative = path.posix.relative(path.posix.dirname(origin), localPath)
  return relative.startsWith('../') ? relative : './' + relative
}

function jsTsPath(projectRoot: string, origin: string, operand: string, esm: boolean) {
  if (Buffer.byteLength(operand, 'utf8') > 4096 || operand.includes('\0')) return null
  // URL parsing starts only after the module specifier is classified. In particular
  // a bare package name must never become a relative file via the URL base.
  const relative = /^(?:\.\.?)(?:\/|$)/.test(operand)
  const fileUrl = /^file:\/\//i.test(operand)
  const absolute = operand.startsWith('/') && !operand.startsWith('//')
  if (!relative && !(esm && (fileUrl || absolute))) return null
  // An ordinary fact can describe require() as well as import. Only a linked
  // dynamic expression or a re-export establishes the URL-based mechanism.
  if (!esm && /[%?#\\\x00-\x20]|\s$/.test(operand)) return null
  try {
    const url = new URL(operand, pathToFileURL(path.resolve(projectRoot, origin)))
    if (url.protocol !== 'file:' || url.host || url.pathname.endsWith('/')) return null
    const absolutePath = fileURLToPath(url)
    const root = path.resolve(projectRoot)
    const prefix = root.endsWith(path.sep) ? root : root + path.sep
    if (process.platform === 'win32' && !absolutePath.startsWith(prefix)) {
      // Drive/volume case folding is not a reliable selected-path identity.
      return path.relative(projectRoot, absolutePath).startsWith('..') ? { escaped: true } as const : null
    }
    const localPath = path.relative(projectRoot, absolutePath).split(path.sep).join('/')
    if (!insideProjectRoot(localPath)) return { escaped: true } as const
    if (!localPath.split('/').every(isOrdinaryPathSegment)) return null
    return { localPath, specifier: relativeCandidate(origin, localPath) } as const
  } catch {
    return null
  }
}

/** An origin reached through an alias can give Node a different base directory. */
function hasCanonicalPath(projectRoot: string, origin: string): boolean {
  try {
    const physicalRoot = fs.realpathSync.native(projectRoot)
    const physicalOrigin = fs.realpathSync.native(path.resolve(projectRoot, origin))
    return path.relative(physicalRoot, physicalOrigin).split(path.sep).join('/') === origin
  } catch {
    return false
  }
}

export function isBoundedReferenceSpecifier(specifier: string): boolean {
  return Buffer.byteLength(specifier, 'utf8') <= 4096
}

const MAX_REFERENCE_CANDIDATES = 256
const MAX_REFERENCE_PREMISES = 1024
const MAX_REFERENCE_BYTES = 1024 * 1024
const hashReferenceBytes = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

class UnqualifiedReference extends Error {}

/** Check each existing component before concluding absence under a missing parent. */
function inspectReferencePath(
  root: string, relative: string, states = new Map<string, SourceReferencePremise['state']>(), external = false,
): SourceReferencePremise['state'] {
  const segments = relative.split('/')
  if (!insideProjectRoot(relative) || Buffer.byteLength(relative) > 4096 ||
      segments.some(segment => !isOrdinaryPathSegment(segment) || (!external && segment.toLowerCase() === 'node_modules'))) {
    throw new UnqualifiedReference('UNQUALIFIED_PATH_IDENTITY')
  }
  let current = root
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment)
    let state = states.get(current)
    if (!state) {
      let stat: fs.Stats | undefined
      try {
        stat = fs.lstatSync(current)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new UnqualifiedReference('PATH_PROBE_FAILED')
      }
      if (stat) {
        if (stat.isSymbolicLink() || fs.realpathSync.native(current) !== current) {
          throw new UnqualifiedReference('UNQUALIFIED_PATH_IDENTITY')
        }
        if (!stat.isFile() && !stat.isDirectory()) throw new UnqualifiedReference('UNSUPPORTED_PATH_ENTRY')
      }
      state = !stat ? 'absent' : stat.isFile() ? 'file' : 'directory'
      states.set(current, state)
    }
    if (index === segments.length - 1 || state === 'absent') return state
    if (state !== 'directory') throw new UnqualifiedReference('UNSUPPORTED_PATH_ENTRY')
  }
  return 'directory'
}

/** Proof-local observations share one byte identity per path, including across roles. */
export class ReferencePremises {
  private readonly pathStates = new Map<string, SourceReferencePremise['state']>()
  private readonly observations = new Map<string, {
    state: SourceReferencePremise['state']; bytes: Buffer | null; contentSha256: string | null; sizeBytes: number | null
  }>()
  private readonly refs = new Map<string, SourceReferencePremise>()
  private serializedBytes = 0

  constructor(private readonly root: string, private readonly external = false) {}

  capture(role: SourceReferencePremise['role'], relative: string, limit = MAX_REFERENCE_BYTES) {
    const key = role + '\0' + relative
    let observation = this.observations.get(relative)
    if (!observation) {
      const state = inspectReferencePath(this.root, relative, this.pathStates, this.external)
      const bytes = state === 'file' ? readSourceBytes(this.root, relative, limit) : null
      observation = {
        state, bytes: role === 'config' || role === 'package-metadata' ? bytes : null,
        contentSha256: bytes && hashReferenceBytes(bytes), sizeBytes: bytes?.length ?? null,
      }
      this.observations.set(relative, observation)
    }
    if (!this.refs.has(key)) {
      const { state, contentSha256 } = observation
      const premise = { role, path: relative, state, contentSha256 }
      this.serializedBytes += Buffer.byteLength(JSON.stringify(premise)) + 1
      if (this.refs.size >= MAX_REFERENCE_PREMISES || this.serializedBytes > MAX_REFERENCE_BYTES) {
        throw new UnqualifiedReference('REFERENCE_PREMISE_BUDGET_EXCEEDED')
      }
      this.refs.set(key, premise)
    }
    return observation
  }

  recheck(): SourceReferencePremise[] {
    const pathStates = new Map<string, SourceReferencePremise['state']>()
    for (const [relative, observed] of this.observations) {
      if (inspectReferencePath(this.root, relative, pathStates, this.external) !== observed.state ||
          (observed.state === 'file' && hashReferenceBytes(readSourceBytes(this.root, relative, observed.sizeBytes!)) !== observed.contentSha256)) {
        throw new UnqualifiedReference('REFERENCE_PREMISE_CHANGED')
      }
    }
    return [...this.refs.values()].sort((a, b) => compareText(a.role, b.role) || compareText(a.path, b.path))
  }
}

/** Obtain the physical root only when the selected origin uses its exact, unaliased path. */
export function canonicalAuditReferenceRoot(projectRoot: string, origin: string): string | null {
  try {
    const root = fs.realpathSync.native(projectRoot)
    if (path.relative(path.resolve(projectRoot), root) !== '') return null
    return inspectReferencePath(root, origin) === 'file' ? root : null
  } catch {
    return null
  }
}

interface DirectExternalReferenceProof extends Pick<SourceReferenceProof,
  'schemaVersion' | 'pathIdentityProfile' | 'snapshotId' | 'selectionFingerprint' | 'selectedDomainDigest' |
  'originFile' | 'originContentSha256' | 'importFactId' | 'sourceSpecifier' | 'resolutionPlatform'> {
  profile: 'js-ts-direct-external-selected-exclusion-v1'
  resolutionMode: 'nodenext-esm' | 'bundler-esm'
  packageName: string
  packageRoot: string
  resolvedEntries: { path: string; contentSha256: string; roles: ('source' | 'type' | 'value')[] }[]
  selectedDomainExcluded: true
  premiseRefs: SourceReferencePremise[]
}

export function readExternalPackageMetadata(premises: ReferencePremises, name: string, strict = false): Record<string, unknown> {
  const bytes = premises.capture('package-metadata', name).bytes
  if (!bytes) throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const statement = ts.parseJsonText(name, text).statements[0]
  const uniqueKeys = (node: ts.Node): boolean => {
    if (ts.isObjectLiteralExpression(node)) {
      const keys = new Set<string>()
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name) || keys.has(property.name.text)) return false
        keys.add(property.name.text)
      }
    }
    return ts.forEachChild(node, child => uniqueKeys(child) ? undefined : false) !== false
  }
  if (!statement || !ts.isExpressionStatement(statement) || !ts.isObjectLiteralExpression(statement.expression) ||
      !(strict ? hasUniqueJsonProperties(statement.expression, false) : uniqueKeys(statement.expression))) {
    throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
  }
  return JSON.parse(text)
}

const externalSelectedPrefixes = new WeakMap<SourceAuditEvidenceArtifact, ReadonlySet<string>>()

export function selectedInsideExternalPackage(artifact: SourceAuditEvidenceArtifact, packageRoot: string): boolean {
  const fold = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
  let prefixes = externalSelectedPrefixes.get(artifact)
  if (!prefixes) {
    const built = new Set<string>()
    for (const entry of artifact.files) {
      const segments = fold(entry.path).split('/')
      if (!segments.includes('node_modules')) continue
      for (let end = segments.indexOf('node_modules') + 1; end <= segments.length; end++) {
        built.add(segments.slice(0, end).join('/'))
      }
    }
    externalSelectedPrefixes.set(artifact, prefixes = built)
  }
  return prefixes.has(fold(packageRoot))
}

export function findInstalledPackageRoot(premises: ReferencePremises, origin: string, packageName: string): string | undefined {
  let directory = path.posix.dirname(origin)
  for (;;) {
    const packageRoot = path.posix.join(directory, 'node_modules', packageName)
    const state = premises.capture('path', packageRoot).state
    if (state === 'directory') return packageRoot
    if (state !== 'absent' || directory === '.') return undefined
    directory = path.posix.dirname(directory)
  }
}

export function selectPackageCondition(
  target: unknown, active: ReadonlySet<string>, rejectNode = false, depth = 0,
): string | undefined {
  if (typeof target === 'string') return target
  if (target === undefined || target === null) return undefined
  if (depth === 4 || typeof target !== 'object' || Array.isArray(target)) {
    throw new UnqualifiedReference('UNSUPPORTED_PACKAGE_ROUTE')
  }
  const conditions = Object.entries(target)
  if (conditions.some(([key]) => !['import', 'require', 'default', 'types', 'node'].includes(key) || rejectNode && key === 'node')) {
    throw new UnqualifiedReference('UNSUPPORTED_PACKAGE_CONDITION')
  }
  for (const [key, branch] of conditions) {
    // An unqualified earlier applicable branch cannot justify a fallback.
    if (key === 'default' || active.has(key)) return selectPackageCondition(branch, active, rejectNode, depth + 1)
  }
  return undefined
}

export function resolveCompilerReference(
  root: string, premises: ReferencePremises, specifier: string, origin: string, options: ts.CompilerOptions,
  strictMetadata = false,
) {
  const relative = (candidate: string) => {
    const key = path.relative(root, candidate).replace(/\\/g, '/')
    if (key === '..' || key.startsWith('../') || path.posix.isAbsolute(key)) {
      throw new UnqualifiedReference('UNQUALIFIED_PATH_IDENTITY')
    }
    return key
  }
  const metadata = (key: string) => key.endsWith('/package.json') || strictMetadata && key === 'package.json'
  const observe = (candidate: string) => {
    const key = relative(candidate)
    if (!key) return { state: 'directory', bytes: null }
    return premises.capture(metadata(key) ? 'package-metadata' : 'path', key)
  }
  const host: ts.ModuleResolutionHost = {
    fileExists: candidate => observe(candidate).state === 'file',
    directoryExists: candidate => observe(candidate).state === 'directory',
    readFile: candidate => {
      const observation = observe(candidate)
      if (strictMetadata && observation.bytes && metadata(relative(candidate))) readExternalPackageMetadata(premises, relative(candidate), true)
      return observation.bytes?.toString('utf8')
    },
    realpath: candidate => path.join(root, relative(candidate)),
  }
  const resolved = ts.resolveModuleName(specifier, path.join(root, origin), options, host,
    undefined, undefined, ts.ModuleKind.ESNext).resolvedModule
  return resolved && { ...resolved, path: relative(resolved.resolvedFileName),
    redirected: 'originalPath' in resolved && typeof resolved.originalPath === 'string' }
}

function buildDirectExternalReferenceProof(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
  parent: AuditImportTargetProof, ordinary: SourceReferenceProof,
): DirectExternalReferenceProof | undefined {
  const specifier = parent.sourceSpecifier
  const packagePattern = /^(?<packageName>(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?<subpath>(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*)$/
  const parts = packagePattern.exec(specifier)?.groups
  if (!parts || isBuiltin(specifier) || !parent.selectionComplete || parent.status === 'present' || parent.candidatePaths.length ||
      fact.targetPaths?.length || ordinary.candidateEnumerationComplete) return undefined
  const { packageName, subpath } = parts
  try {
    const root = fs.realpathSync.native(artifact.source.projectRoot)
    const premises = new ReferencePremises(root, true)
    const resolver = new ConfiguredImportResolver(root, name => {
      const observed = premises.capture('config', name)
      if (observed.state === 'directory') throw new UnqualifiedReference('UNSUPPORTED_CONFIG')
      return observed.bytes
    })
    const configured = resolver.externalReferenceOptions(file.path)
    const scope = nearestReferencePackage(premises, file.path)
    if (!configured || !scope || !isNodeNextEsmReference(artifact, file, fact, specifier,
      configured.mode === 'bundler' ? 'module' : scope.type)) return undefined
    const importer = readExternalPackageMetadata(premises, scope.path)
    if (importer.name === packageName) return undefined
    const declared = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap(key => {
      const entries = importer[key]
      return entries && typeof entries === 'object' && Object.hasOwn(entries, packageName)
        ? [(entries as Record<string, unknown>)[packageName]] : []
    })
    // Resolve only an installed direct registry dependency. The declaration is
    // a redirection guard, never the evidence that the package is external.
    if (!declared.length || declared.some(value => typeof value !== 'string' ||
        !/^[0-9v~^*<>=| .-]+$/.test(value))) return undefined
    const packageRoot = findInstalledPackageRoot(premises, file.path, packageName)
    if (!packageRoot) return undefined
    const metadata = readExternalPackageMetadata(premises, packageRoot + '/package.json')
    if (metadata.name !== packageName || typeof metadata.version !== 'string' ||
        metadata.browser !== undefined || metadata.typesVersions !== undefined) return undefined
    const exports = metadata.exports
    const exportKey = subpath ? '.' + subpath : '.'
    const record = exports && typeof exports === 'object' && !Array.isArray(exports) ? exports as Record<string, unknown> : undefined
    const route = record && Object.keys(record).some(key => key.startsWith('.')) ? record[exportKey]
      : subpath ? undefined : exports
    // Only exact subpaths and bounded standard ESM condition records qualify.
    // TypeScript independently chooses the source/type route below.
    const main = metadata.main
    const value = exports === undefined && !subpath && typeof main === 'string' &&
      (configured.mode === 'nodenext' || metadata.module === undefined || metadata.module === main)
      ? (main.startsWith('./') ? main : './' + main)
      : selectPackageCondition(route, new Set(['import', ...(configured.mode === 'nodenext' ? ['node'] : [])]),
        configured.mode === 'bundler')
    if (typeof value !== 'string' || !/^\.\/(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.(?:mjs|cjs|js)$/.test(value) ||
        value.split('/').includes('node_modules')) return undefined
    const valuePath = path.posix.join(packageRoot, value)
    if (premises.capture('candidate', valuePath).state !== 'file') return undefined

    const resolved = resolveCompilerReference(root, premises, specifier, file.path, configured.options)
    if (!resolved?.isExternalLibraryImport || resolved.packageId?.name !== packageName ||
        resolved.packageId.version !== metadata.version) return undefined
    const sourcePath = resolved.path
    if (!sourcePath.startsWith(packageRoot + '/')) return undefined
    if (selectedInsideExternalPackage(artifact, packageRoot)) return undefined
    const paths = [...new Set([sourcePath, valuePath])].sort(compareText)
    const resolvedEntries = paths.map(entry => {
      const observed = premises.capture('candidate', entry)
      if (observed.state !== 'file' || !observed.contentSha256) throw new UnqualifiedReference('EXTERNAL_ENTRY_UNAVAILABLE')
      const roles: DirectExternalReferenceProof['resolvedEntries'][number]['roles'] = []
      if (entry === sourcePath) roles.push(/\.d\.[cm]?ts$/.test(entry) ? 'type' : 'source')
      if (entry === valuePath) roles.push('value')
      return { path: entry, contentSha256: observed.contentSha256, roles }
    })
    const premiseRefs = premises.recheck()
    assertSourceAuditFileFresh(artifact, file)
    if (fs.realpathSync.native(artifact.source.projectRoot) !== root) return undefined
    const { schemaVersion, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest,
      originFile, originContentSha256, importFactId, resolutionPlatform } = ordinary
    return {
      schemaVersion, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest,
      originFile, originContentSha256, importFactId, resolutionPlatform, sourceSpecifier: specifier,
      profile: 'js-ts-direct-external-selected-exclusion-v1',
      resolutionMode: configured.mode === 'nodenext' ? 'nodenext-esm' : 'bundler-esm',
      packageName, packageRoot, resolvedEntries, selectedDomainExcluded: true, premiseRefs,
    }
  } catch {
    return undefined
  }
}

function declarationBlockers(base: string): string[] {
  const ext = path.posix.extname(base).toLowerCase()
  if (!ext || classifyJsTsCandidateShape(base) === 'potential-dotted-stem') {
    return ['.d.ts', '.d.mts', '.d.cts'].flatMap(suffix => [base + suffix, base + '/index' + suffix])
  }
  const stem = base.slice(0, -ext.length)
  if (ext === '.js' || ext === '.jsx') return [stem + '.d.ts']
  if (ext === '.mjs' || ext === '.cjs') return [stem + (ext === '.mjs' ? '.d.mts' : '.d.cts')]
  return []
}

// These explicit substitution families are shared by the pinned TypeScript
// Bundler and NodeNext ESM resolvers. Declaration alternatives stay blockers.
function explicitSourceCandidates(base: string, candidates: string[]): { paths: string[]; blockers: string[] } {
  const extension = path.posix.extname(base).toLowerCase()
  const stem = base.slice(0, -extension.length)
  if (/\.d\.[cm]?ts$/i.test(base)) throw new UnqualifiedReference('DECLARATION_RESOLUTION_BLOCKER')
  if (/^(?:\.[jt]sx?)$/.test(extension)) {
    return { paths: [...new Set([...candidates, ...['.ts', '.tsx', '.js', '.jsx'].map(suffix => stem + suffix)])], blockers: [stem + '.d.ts'] }
  }
  const family = extension[1]
  return { paths: [...new Set([...candidates, stem + '.' + family + 'ts', stem + '.' + family + 'js'])], blockers: [stem + '.d.' + family + 'ts'] }
}

function bundlerSourceCandidates(base: string, candidates: string[]): { paths: string[]; blockers: string[] } {
  if (classifyJsTsCandidateShape(base) === 'explicit-source-extension') return explicitSourceCandidates(base, candidates)
  const modern = /\.[cm][jt]s$/
  return { paths: candidates.filter(candidate => !modern.test(candidate)), blockers: candidates.filter(candidate => modern.test(candidate)) }
}

/** A mapping can be bypassed only after its bounded candidates are observed absent. */
export function inspectLocalPackageBases(premises: ReferencePremises, origin: string, bases: Iterable<string | null>) {
  const seen = new Set<string>()
  const capture = (candidate: string) => {
    seen.add(candidate)
    if (seen.size > MAX_REFERENCE_CANDIDATES) throw new UnqualifiedReference('REFERENCE_CANDIDATE_BUDGET_EXCEEDED')
    return premises.capture(candidate.endsWith('/package.json') ? 'package-metadata' : 'candidate', candidate).state
  }
  for (const base of bases) {
    if (!base) throw new UnqualifiedReference('UNQUALIFIED_LOCAL_SHADOWING')
    const shape = classifyJsTsCandidateShape(base)
    if (shape === 'declaration') {
      if (capture(base) !== 'absent') return { paths: [base], blocked: false }
      continue
    }
    const enumerated = enumerateJsTsCandidatePaths(relativeCandidate(origin, base), origin, true)
    if (!enumerated?.length) throw new UnqualifiedReference('UNQUALIFIED_LOCAL_SHADOWING')
    const { paths, blockers } = bundlerSourceCandidates(base, enumerated)
    const literal = capture(base)
    if (literal === 'file' && !paths.includes(base)) return { paths: [], blocked: true }
    if (literal === 'directory' && capture(base + '/package.json') !== 'absent') return { paths: [], blocked: true }
    const sources = [...new Set([...paths, ...blockers, ...declarationBlockers(base)])]
      .filter(candidate => literal !== 'file' || !candidate.startsWith(base + '/'))
    const entries = sources.filter(candidate => capture(candidate) !== 'absent')
    const resources = shape === 'extensionless' || shape === 'potential-dotted-stem'
      ? [base + '.json', base + '.node', ...(literal === 'directory' ? [base + '/index.json', base + '/index.node'] : [])]
      : []
    if (resources.some(candidate => capture(candidate) !== 'absent')) return { paths: entries, blocked: true }
    if (entries.length) return { paths: entries, blocked: false }
  }
  return null
}

/** A static named package root only needs to rule out configured local redirects. */
export function captureUnshadowedPackageBinding(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, specifier: string,
): SourceReferencePremise[] | undefined {
  try {
    const root = fs.realpathSync.native(artifact.source.projectRoot)
    const premises = new ReferencePremises(root)
    const resolver = new ConfiguredImportResolver(root, configPath => {
      const observed = premises.capture('config', configPath)
      if (observed.state === 'directory') throw new UnqualifiedReference('UNSUPPORTED_CONFIG')
      return observed.bytes
    })
    const configured = resolver.sourceReferenceBases(specifier, file.path, false, true)
    if (!configured || inspectLocalPackageBases(premises, file.path, configured.bases)) return undefined
    const scope = nearestReferencePackage(premises, file.path)
    if (scope && readExternalPackageMetadata(premises, scope.path).name === specifier) return undefined
    const evidence = premises.recheck()
    return fs.realpathSync.native(artifact.source.projectRoot) === root ? evidence : undefined
  } catch {
    return undefined
  }
}

export function nearestReferencePackage(premises: ReferencePremises, sourcePath: string): {
  path: string; type: 'module' | 'commonjs' | undefined
} | null {
  let directory = path.posix.dirname(sourcePath)
  for (;;) {
    const name = path.posix.join(directory, 'package.json')
    const metadata = premises.capture('package-metadata', name)
    if (metadata.state !== 'absent') {
      if (!metadata.bytes) throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(metadata.bytes)
      let value: unknown
      try { value = JSON.parse(text) } catch { throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA') }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
      // Reject duplicate top-level keys before relying on JSON's last-key-wins
      // object. The pinned parser decodes escaped property names as well.
      const statement = ts.parseJsonText(name, text).statements[0]
      if (!statement || !ts.isExpressionStatement(statement) || !ts.isObjectLiteralExpression(statement.expression)) {
        throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
      }
      const keys = new Set<string>()
      for (const property of statement.expression.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name) || keys.has(property.name.text)) {
          throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
        }
        keys.add(property.name.text)
      }
      const type = (value as { type?: unknown }).type
      if (type !== undefined && type !== 'module' && type !== 'commonjs') throw new UnqualifiedReference('UNQUALIFIED_PACKAGE_METADATA')
      return { path: name, type }
    }
    if (directory === '.') return null
    directory = path.posix.dirname(directory)
  }
}

function matchesReferenceSpan(sf: ts.SourceFile, fact: SourceAuditFact, node: ts.Node): boolean {
  const span = auditSpanAt(sf, fact.span.path, node.getStart(sf), node.end, true)
  return span.startLine === fact.span.startLine && span.startColumn === fact.span.startColumn &&
    span.endLine === fact.span.endLine && span.endColumn === fact.span.endColumn
}

function staticReferenceOperand(sf: ts.SourceFile, fact: SourceAuditFact): ts.Expression | undefined {
  for (const statement of sf.statements) {
    if (fact.kind === 'import' && ts.isImportDeclaration(statement) && matchesReferenceSpan(sf, fact, statement)) {
      return statement.moduleSpecifier
    }
    if (fact.kind === 'export' && fact.exportOrigin === 're-export' && ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      const nodes = !clause ? [statement] : ts.isNamespaceExport(clause) ? [clause] : clause.elements
      if (nodes.some(node => matchesReferenceSpan(sf, fact, node))) return statement.moduleSpecifier
    }
  }
  return undefined
}

function authenticatedStaticReference(artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact): boolean {
  const source = parseTypeScriptSource(file.path, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(readAuthenticatedAuditBytes(artifact, file, MAX_REFERENCE_BYTES)))
  if ('parseDiagnostics' in source && Array.isArray(source.parseDiagnostics) && source.parseDiagnostics.length) return false
  const operand = staticReferenceOperand(source, fact)
  return !!operand && ts.isStringLiteral(operand) && operand.text === fact.sourceSpecifier
}

function isNodeNextEsmReference(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact,
  specifier: string, packageType: 'module' | 'commonjs' | undefined,
): boolean {
  if (!qualifiesNodeNextOrigin(file, packageType) || fact.span.endLine === null || fact.span.endColumn === null) return false
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    readAuthenticatedAuditBytes(artifact, file, MAX_REFERENCE_BYTES),
  )
  const sf = parseTypeScriptSource(file.path, text)
  sf.impliedNodeFormat = ts.ModuleKind.ESNext
  const options = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext }
  const qualifies = (operand: ts.Expression | undefined) => operand && ts.isStringLiteral(operand) &&
    operand.text === specifier && ts.getModeForUsageLocation(sf, operand, options) === ts.ModuleKind.ESNext
  const operand = staticReferenceOperand(sf, fact)
  if (operand) return !!qualifies(operand)
  // A linked dynamic expression can supply an ordinary literal-import fact.
  // Require the literal at the recorded span and leave computed operands to
  // the separate expression proof profile.
  if (fact.kind !== 'import' || !file.facts.some(entry => entry.literalImportFactId === fact.id)) return false
  const literalImport = (node: ts.Node): boolean =>
    ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments.length === 1 && matchesReferenceSpan(sf, fact, node) && !!qualifies(node.arguments[0]) ||
    ts.forEachChild(node, literalImport) === true
  return literalImport(sf)
}

function qualifiesNodeNextOrigin(file: SourceAuditFile, packageType: 'module' | 'commonjs' | undefined): boolean {
  return runtimeProfileIsDefault() && !/\.d\.[cm]?ts$/.test(file.path) &&
    (file.path.endsWith('.mts') || file.path.endsWith('.mjs') ||
      packageType === 'module' && /\.[jt]sx?$/.test(file.path))
}

const packageReferenceDependencies = {
  ReferencePremises, readExternalPackageMetadata, nearestReferencePackage, selectedInsideExternalPackage,
  resolveCompilerReference, findInstalledPackageRoot, selectPackageCondition, inspectLocalPackageBases,
  runtimeProfileIsDefault, maxBytes: MAX_REFERENCE_BYTES,
}
const resourceReferenceDependencies = {
  ReferencePremises, nearestReferencePackage, isNodeNextEsmReference, runtimeProfileIsDefault, jsTsPath,
  authenticatedStaticReference, qualifiesNodeNextOrigin, maxBytes: MAX_REFERENCE_BYTES, maxCandidates: MAX_REFERENCE_CANDIDATES,
}

/** Authenticate the already-enumerated domain for one exact, default-profile relative destination. */
export function captureDefaultExactReferencePremises(
  artifact: SourceAuditEvidenceArtifact, origin: SourceAuditFile, specifier: string,
  target: SourceAuditFile, candidates: readonly string[],
): SourceReferencePremise[] | null {
  if (!/^\.\.?\//.test(specifier) || /[\\%?#\s\x00-\x1f]/.test(specifier) ||
      specifier.replace(/^(?:\.\.?\/)+/, '').split('/').some(segment => !isOrdinaryPathSegment(segment)) ||
      path.posix.normalize(path.posix.join(path.posix.dirname(origin.path), specifier)) !== target.path ||
      !target.contentSha256 || target.sizeBytes === null ||
      (target.language !== 'typescript' && target.language !== 'javascript')) return null
  try {
    if (!isQualifiedDefaultEsmSelectedReference(artifact, origin, specifier, target.path)) return null
    const { projectRoot } = artifact.source
    const root = fs.realpathSync.native(projectRoot)
    if (inspectReferencePath(root, origin.path) !== 'file') return null
    const premises = new ReferencePremises(root)
    for (const config of defaultConfigurationPaths(origin.path)) {
      if (premises.capture('config', config).state !== 'absent') return null
    }
    for (const blocker of declarationBlockers(target.path)) {
      if (premises.capture('path', blocker).state !== 'absent') return null
    }
    for (const candidate of candidates) {
      if (candidate === target.path) {
        const observed = premises.capture('candidate', candidate, target.sizeBytes)
        if (observed.state !== 'file' || observed.contentSha256 !== target.contentSha256 || observed.sizeBytes !== target.sizeBytes) return null
      } else if (premises.capture('candidate', candidate).state !== 'absent') return null
    }
    const refs = premises.recheck()
    if (fs.realpathSync.native(projectRoot) !== root || inspectReferencePath(root, origin.path) !== 'file') return null
    assertSourceAuditFileFresh(artifact, origin)
    return refs
  } catch {
    // Qualification is additive. A failure here does not alter the parent domain.
    return null
  }
}

function buildSourceReferenceProof(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, fact: SourceAuditFact, specifier: string, legacy: AuditImportTargetProof,
): SourceReferenceProof {
  const { selectionFingerprint, snapshotId } = artifact.source
  const identity = {
    schemaVersion: '1.0.0', profile: 'js-ts-selected-source-reference-v1', pathIdentityProfile: 'selected-source-path-v1',
    snapshotId, selectionFingerprint, selectedDomainDigest: hashReferenceBytes(JSON.stringify(artifact.files.map(entry => entry.path).sort())),
    originFile: file.path, originContentSha256: file.contentSha256!, importFactId: fact.id, sourceSpecifier: specifier,
    resolutionPlatform: process.platform === 'win32' ? 'win32' : 'posix',
  } as const
  const { targets, ...route } = qualifySourceReference({
    mechanism: 'ordinary', artifact, file, fact,
    originContentSha256: file.contentSha256!,
  }, specifier, legacy)
  const singleton = targets.length === 1 ? targets[0] : undefined
  const result: SourceReferenceProof = {
    ...identity, candidateEnumerationComplete: route.candidateDomain !== null, candidateDomain: route.candidateDomain,
    qualifiedReference: singleton ? {
      targetPath: singleton.path, targetContentSha256: singleton.contentSha256, referenceKind: 'selected-source-reference',
    } : null,
    premiseRefs: route.premiseRefs, reasonCode: route.reasonCode,
  }
  return Buffer.byteLength(JSON.stringify(result)) <= MAX_REFERENCE_BYTES ? result : {
    ...identity, candidateEnumerationComplete: false, candidateDomain: null, qualifiedReference: null,
    premiseRefs: [], reasonCode: 'REFERENCE_RESPONSE_BUDGET_EXCEEDED',
  }
}

export function qualifySourceReference(
  context: Pick<AuthenticatedReferenceContext, 'artifact' | 'file' | 'fact' | 'originContentSha256'> &
    ({ mechanism: 'ordinary' } | { mechanism: 'dynamic-import'; linkedFact?: SourceAuditFact }),
  specifier: string, legacy: ReferenceTargetAgreement, exact = false,
): Pick<SourceReferenceProof, 'candidateDomain' | 'premiseRefs' | 'reasonCode'> & {
  targets: DestinationAlternative['selectedSourceWitnesses']
} {
  const { artifact, file, fact } = context
  const { projectRoot } = artifact.source
  const dynamic = context.mechanism === 'dynamic-import'
  const records = new Map(artifact.files.map(entry => [entry.path, entry]))
  const incomplete = (reasonCode: string) => ({ candidateDomain: null, targets: [], premiseRefs: [], reasonCode })
  if (!legacy.selectionComplete && !dynamic) return incomplete('SELECTION_INCOMPLETE')
  if (/[%?#\\\x00-\x20]|\s$/.test(specifier) || specifier.endsWith('/') ||
      specifier.replace(/^(?:\.\.?\/)+/, '').split('/').some(segment => !isOrdinaryPathSegment(segment))) {
    return incomplete('UNSUPPORTED_SPECIFIER_SHAPE')
  }
  const relative = /^(?:\.\.?)(?:\/|$)/.test(specifier)
  if (!relative && /^(?:[./\\]|[A-Za-z][A-Za-z0-9+.-]*:)/.test(specifier)) return incomplete('UNSUPPORTED_SPECIFIER_SHAPE')

  try {
    const root = fs.realpathSync.native(projectRoot)
    if (inspectReferencePath(root, file.path) !== 'file' || dynamic && !runtimeProfileIsDefault()) return incomplete('UNQUALIFIED_ORIGIN')
    const localPath = relative ? jsTsPath(projectRoot, file.path, specifier, false)?.localPath : undefined
    if (relative && !localPath) return incomplete('UNSUPPORTED_RELATIVE_PATH')
    const premises = new ReferencePremises(root)
    if (dynamic && premises.capture('path', file.path).contentSha256 !== context.originContentSha256) {
      return incomplete('UNQUALIFIED_ORIGIN')
    }
    const resolver = new ConfiguredImportResolver(root, configPath => {
      const observation = premises.capture('config', configPath)
      if (observation.state === 'directory') throw new UnqualifiedReference('UNSUPPORTED_CONFIG')
      return observation.bytes
    })
    const configured = resolver.sourceReferenceBases(specifier, file.path, relative)
    if (!configured) return incomplete('UNQUALIFIED_CONFIGURATION_OR_MAPPING')
    const nodeNext = configured.mode === 'nodenext'
    if (nodeNext) {
      if (!localPath || !/\.(?:jsx?|[mc]js)$/.test(localPath) || /\.d\.(?:jsx?|[mc]js)$/i.test(localPath)) {
        return incomplete('UNSUPPORTED_NODENEXT_SPECIFIER')
      }
      const originPackage = nearestReferencePackage(premises, file.path)
      if (!(dynamic ? qualifiesNodeNextOrigin(file, originPackage?.type) :
          isNodeNextEsmReference(artifact, file, fact, specifier, originPackage?.type))) {
        return incomplete('UNQUALIFIED_NODENEXT_ESM_REFERENCE')
      }
      if (path.posix.dirname(localPath) !== path.posix.dirname(file.path) &&
          nearestReferencePackage(premises, localPath)?.path !== originPackage?.path) {
        return incomplete('UNQUALIFIED_NODENEXT_PACKAGE_BOUNDARY')
      }
    }
    const bases = localPath ? [localPath] : configured.bases
    const domain = new Set<string>()
    const targets: Array<{ path: string; contentSha256: string }> = []
    let dottedStem = false
    for (const base of bases) {
      if (!base) return incomplete('UNQUALIFIED_MAPPING_TARGET')
      const shape = classifyJsTsCandidateShape(base)
      dottedStem ||= shape === 'potential-dotted-stem'
      if (shape === 'declaration') return incomplete('DECLARATION_RESOLUTION_BLOCKER')
      const enumerated = enumerateJsTsCandidatePaths(relativeCandidate(file.path, base), file.path, true)
      if (!enumerated?.length) return incomplete('UNSUPPORTED_CANDIDATE_SHAPE')
      let family = nodeNext ? explicitSourceCandidates(base, enumerated)
        : configured.mode === 'bundler' ? bundlerSourceCandidates(base, enumerated) : null
      if (shape === 'potential-dotted-stem' && !relative && configured.mode === 'legacy') {
        const inFamily = (candidate: string) => CONFIGURED_SOURCE_EXTENSIONS.some(ext => candidate.endsWith(ext))
        family = { paths: enumerated.filter(inFamily), blockers: enumerated.filter(candidate => !inFamily(candidate)) }
      }
      const candidates = exact ? [base] : family?.paths ?? enumerated
      for (const candidate of candidates) domain.add(candidate)
      if (domain.size > MAX_REFERENCE_CANDIDATES) return incomplete('REFERENCE_CANDIDATE_BUDGET_EXCEEDED')

      if (!candidates.includes(base)) {
        const literal = premises.capture('path', base)
        if (literal.state === 'file') return incomplete('EXTENSIONLESS_FILE_PRESENT')
        if (premises.capture('package-metadata', base + '/package.json').state !== 'absent') {
          return incomplete('UNSUPPORTED_DIRECTORY_METADATA')
        }
        for (const entry of [base + '.json', base + '.node', base + '/index.json', base + '/index.node']) {
          if (premises.capture('path', entry).state !== 'absent') return incomplete('UNSUPPORTED_SOURCE_ENTRY')
        }
      }
      for (const blocker of declarationBlockers(base)) {
        if (premises.capture('path', blocker).state !== 'absent') return incomplete('DECLARATION_RESOLUTION_BLOCKER')
      }
      for (const blocker of family?.blockers ?? []) {
        if (premises.capture('path', blocker).state !== 'absent') {
          return incomplete(/\.d\.[cm]?ts$/.test(blocker) ? 'DECLARATION_RESOLUTION_BLOCKER' : 'UNSUPPORTED_CANDIDATE_SHAPE')
        }
      }
      let outsideFile = false
      for (const candidate of candidates) {
        const selected = records.get(candidate)
        const observed = premises.capture('candidate', candidate, selected?.sizeBytes ?? MAX_REFERENCE_BYTES)
        if (observed.state === 'absent' && !selected) continue
        if (dynamic && !selected && observed.state === 'file' &&
            !(process.platform === 'win32' && [...records.keys()].some(entry => entry.toLowerCase() === candidate.toLowerCase()))) {
          outsideFile = true
          continue
        }
        if (observed.state !== 'file' || !selected?.contentSha256 || observed.contentSha256 !== selected.contentSha256 ||
            observed.sizeBytes !== selected.sizeBytes ||
            (selected.language !== 'typescript' && selected.language !== 'javascript')) {
          return incomplete('UNQUALIFIED_CANDIDATE_STATE')
        }
        targets.push({ path: candidate, contentSha256: selected.contentSha256 })
      }
      // Only an entirely absent qualified mapping admits its next fallback.
      if (outsideFile && (!relative || targets.length > 0)) return incomplete('UNQUALIFIED_CANDIDATE_STATE')
      if (targets.length > 0) break
    }
    if (dottedStem && !targets.length) return incomplete('DOTTED_STEM_TARGET_UNESTABLISHED')
    if (!domain.size || (!relative && !targets.length)) return incomplete('BARE_SPECIFIER_FALLBACK_UNKNOWN')
    const contradictsTarget = (candidate: string): boolean => !targets.some(target => target.path === candidate)
    if ((legacy.status === 'proven-missing' && targets.length > 0) ||
        (legacy.status === 'present' && legacy.candidatePaths.some(contradictsTarget)) ||
        fact.targetPaths?.some(contradictsTarget) ||
        dynamic && context.linkedFact?.targetPaths?.some(contradictsTarget)) return incomplete('RECORDED_TARGET_CONFLICT')
    const premiseRefs = premises.recheck()
    if (fs.realpathSync.native(projectRoot) !== root || inspectReferencePath(root, file.path) !== 'file') {
      return incomplete('UNQUALIFIED_ORIGIN')
    }
    assertSourceAuditFileFresh(artifact, file)
    return { candidateDomain: [...domain].sort(), targets, premiseRefs, reasonCode: null }
  } catch (error) {
    return incomplete(error instanceof UnqualifiedReference ? error.message : 'REFERENCE_PREMISE_UNAVAILABLE')
  }
}

/** Contained physical identity for the static model and exact URL dispatch. */
export function qualifiedDomainPath(artifact: SourceAuditEvidenceArtifact, absolute: string, directoryBase = false): string | null {
  const root = fs.realpathSync.native(artifact.source.projectRoot)
  if (!path.isAbsolute(absolute)) return null
  absolute = path.normalize(absolute)
  if (directoryBase && absolute === root) return '.'
  if (!absolute.startsWith(root + path.sep)) return null
  const relative = path.relative(root, absolute).split(path.sep).join('/')
  try {
    const state = inspectReferencePath(root, relative)
    return !directoryBase || state === 'directory' ? relative : null
  } catch {
    return null
  }
}

export function domainFileUrlPath(artifact: SourceAuditEvidenceArtifact, origin: string, value: string): string | null {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'file:' || parsed.host || parsed.hash || parsed.search ||
        parsed.href !== value || pathToFileURL(fileURLToPath(parsed)).href !== value) return null
    const root = fs.realpathSync.native(artifact.source.projectRoot)
    const logical = path.resolve(artifact.source.projectRoot)
    if (process.platform === 'win32' ? root.toLowerCase() !== logical.toLowerCase() : root !== logical) return null
    const local = jsTsPath(root, origin, value, true)
    return local?.localPath ?? null
  } catch {
    return null
  }
}

export function captureDomainModelPremises(artifact: SourceAuditEvidenceArtifact, absolute: string,
  directoryBase = false,
): SourceReferencePremise[] | null {
  try {
    const entry = qualifiedDomainPath(artifact, absolute, directoryBase)
    if (!entry) return null
    if (entry === '.') return []
    const premises = new ReferencePremises(fs.realpathSync.native(artifact.source.projectRoot))
    const observed = premises.capture('path', entry)
    return !directoryBase || observed.state === 'directory' ? premises.recheck() : null
  } catch {
    return null
  }
}

export function unresolvedDestination(
  alternative: Pick<DestinationAlternative, 'alternativeIndex' | 'value' | 'valueKind' | 'premiseIndexes'>,
  reason: DestinationAlternative['reasonCodes'][number],
): DestinationAlternative {
  const { alternativeIndex, value, valueKind, premiseIndexes } = alternative
  return { alternativeIndex, value, valueKind, premiseIndexes, destinationKind: 'unknown', qualification: 'unsupported',
    selectedSourceWitnesses: [], physicalEntries: [], selectedTargetUpperBound: null, resolutionPremiseRefs: [],
    routeEvidence: null, reasonCodes: [reason] }
}

function evidenceEntryKind(entry: string): DestinationPhysicalEntry['entryKind'] {
  if (/\.d\.[cm]?ts$/i.test(entry)) return 'declaration'
  if (/\.json$/i.test(entry)) return 'json'
  if (/\.css$/i.test(entry)) return 'css'
  return /\.[cm]?[jt]sx?$/i.test(entry) ? 'source' : 'unknown'
}

/** Recheck each alternative in isolation, including the byte size missing from premise refs. */
function observeDestination(context: ExpressionReferenceContext, result: DestinationAlternative, checkSize: boolean): void {
  const { artifact } = context
  const root = fs.realpathSync.native(artifact.source.projectRoot)
  const premises = new ReferencePremises(root, result.routeEvidence?.kind === 'package')
  const recorded = new Map(artifact.files.map(entry => [entry.path, entry]))
  const folded = process.platform === 'win32' ? new Set(artifact.files.map(entry => entry.path.toLowerCase())) : null
  const inventoryComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const entries = new Map<string, DestinationPhysicalEntry>()
  for (const premise of result.resolutionPremiseRefs) {
    const observed = premises.capture(premise.role, premise.path, recorded.get(premise.path)?.sizeBytes ?? MAX_REFERENCE_BYTES)
    if (observed.state !== premise.state || observed.contentSha256 !== premise.contentSha256) {
      throw new UnqualifiedReference('REFERENCE_PREMISE_CHANGED')
    }
    if (premise.role !== 'candidate') continue
    const { path: entry } = premise
    const record = recorded.get(entry)
    const selectedInventoryRelation = record?.contentSha256 === observed.contentSha256 && record?.sizeBytes === observed.sizeBytes
      ? 'selected' : inventoryComplete && !record && !folded?.has(entry.toLowerCase()) ? 'outside-selection' : 'unknown'
    const route = result.routeEvidence?.kind === 'package' ? result.routeEvidence.routes.find(
      item => item.status === 'qualified' && 'path' in item && item.path === entry) : undefined
    const entryKind = route && 'entryKind' in route && route.entryKind !== 'builtin' ? route.entryKind : evidenceEntryKind(entry)
    entries.set(entry, observed.state === 'file'
      ? { path: entry, state: 'file', contentSha256: observed.contentSha256!, sizeBytes: observed.sizeBytes!, entryKind, selectedInventoryRelation }
      : { path: entry, state: observed.state, contentSha256: null, sizeBytes: null, entryKind, selectedInventoryRelation })
  }
  premises.recheck()
  if (fs.realpathSync.native(artifact.source.projectRoot) !== root) throw new UnqualifiedReference('REFERENCE_PREMISE_CHANGED')
  const physicalEntries = [...entries.values()].sort((a, b) => compareText(a.path, b.path))
  if (checkSize && JSON.stringify(physicalEntries) !== JSON.stringify(result.physicalEntries)) {
    throw new UnqualifiedReference('REFERENCE_PREMISE_CHANGED')
  }
  result.physicalEntries = physicalEntries
}

export function recheckExpressionDestination(context: ExpressionReferenceContext, alternative: DestinationAlternative): DestinationAlternative {
  try {
    observeDestination(context, alternative, true)
    return alternative
  } catch {
    return unresolvedDestination(alternative, 'REFERENCE_PREMISE_CHANGED')
  }
}

export function qualifyExpressionDestination(
  context: ExpressionReferenceContext, premiseIndexes: number[], linked: ReferenceTargetAgreement | undefined,
): DestinationAlternative {
  const { artifact, file, value, valueKind, alternativeIndex } = context
  const result = unresolvedDestination({ alternativeIndex, value, valueKind, premiseIndexes }, 'UNQUALIFIED_DESTINATION')
  const selectionComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const agreement: ReferenceTargetAgreement = { status: 'indeterminate', candidatePaths: [], ...linked, selectionComplete }
  const exactUrl = valueKind === 'file-url' ? domainFileUrlPath(artifact, file.path, value) : null
  const specifier = exactUrl ? relativeCandidate(file.path, exactUrl) : value
  const relative = /^\.\.?\//.test(specifier)
  const bare = valueKind === 'module-specifier' && !/^[./\\]|^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
  try {
    if (valueKind === 'physical-path') {
      result.reasonCodes = ['UNSUPPORTED_RUNTIME_SPECIFIER']
      const entry = qualifiedDomainPath(artifact, value)
      if (entry) {
        const premises = new ReferencePremises(fs.realpathSync.native(artifact.source.projectRoot))
        premises.capture('candidate', entry)
        result.resolutionPremiseRefs = premises.recheck()
      }
    } else if ((valueKind !== 'file-url' || exactUrl) && (relative || bare) && /\.(?:json|css)$/i.test(specifier)) {
      const { premiseRefs, ...route } = qualifyResourceReference(context, specifier, agreement, { qualifiedReference: null },
        resourceReferenceDependencies)
      result.destinationKind = 'resource'
      result.routeEvidence = { kind: 'resource', ...route }
      result.resolutionPremiseRefs = premiseRefs
      result.selectedTargetUpperBound = route.selectedExecutableTargetUpperBound
      if (route.reasonCodes.includes('RECORDED_TARGET_CONFLICT')) result.reasonCodes = ['RECORDED_TARGET_CONFLICT']
    } else {
      const exactSource = exactUrl && evidenceEntryKind(exactUrl) === 'source'
      const source = relative && (valueKind !== 'file-url' || exactSource) || bare && !value.startsWith('#')
        ? qualifySourceReference(context, specifier, agreement, !!exactSource) : null
      if (source?.candidateDomain) {
        result.destinationKind = 'selected-source'
        result.selectedSourceWitnesses = source.targets.sort((a, b) => compareText(a.path, b.path))
        result.resolutionPremiseRefs = source.premiseRefs
        // The ordinary TS mapping establishes a selected-source candidate.
        // A bare specifier can still use a different runtime/package route.
        result.selectedTargetUpperBound = selectionComplete && relative ? result.selectedSourceWitnesses.map(entry => entry.path) : null
        if (!relative) result.reasonCodes = ['INCOMPLETE_REFERENCE_PROFILE']
      } else if (bare || valueKind === 'module-specifier' && value.startsWith('node:')) {
        const { premiseRefs, ...route } = qualifyPackageReference(context, agreement, { qualifiedReference: null },
          packageReferenceDependencies)
        result.destinationKind = route.routeKind === 'node-builtin' ? 'builtin' : 'package'
        result.routeEvidence = { kind: 'package', ...route }
        result.resolutionPremiseRefs = premiseRefs
        if (route.reasonCodes.includes('RECORDED_TARGET_CONFLICT')) result.reasonCodes = ['RECORDED_TARGET_CONFLICT']
        if (!route.reasonCodes.includes('RECORDED_TARGET_CONFLICT')) {
          result.selectedSourceWitnesses = [...new Map(route.routes.flatMap(entry =>
            entry.status === 'qualified' && 'path' in entry && entry.selectedDomainRelation === 'selected' &&
            evidenceEntryKind(entry.path) === 'source' ? [[entry.path, { path: entry.path, contentSha256: entry.contentSha256 }]] : [],
          )).values()].sort((a, b) => compareText(a.path, b.path))
          result.selectedTargetUpperBound = route.selectedTargetUpperBound === null ? null :
            route.selectedTargetUpperBound.filter(entry => evidenceEntryKind(entry) === 'source')
        }
      } else if (valueKind === 'file-url' && !exactUrl) {
        result.reasonCodes = ['PATH_IDENTITY_UNCERTAIN']
      }
    }
    if (result.routeEvidence?.reasonCodes.includes('REFERENCE_PREMISE_CHANGED')) {
      return unresolvedDestination(result, 'REFERENCE_PREMISE_CHANGED')
    }
    if (result.routeEvidence?.reasonCodes.includes('REFERENCE_RESPONSE_BUDGET_EXCEEDED')) {
      return unresolvedDestination(result, 'QUERY_BUDGET_EXCEEDED')
    }
    const allPremises = new Map(result.resolutionPremiseRefs.map(premise => [premise.role + '\0' + premise.path, premise]))
    for (const premise of context.modelPremises) {
      const key = premise.role + '\0' + premise.path
      const previous = allPremises.get(key)
      if (previous && (previous.state !== premise.state || previous.contentSha256 !== premise.contentSha256)) {
        return unresolvedDestination(result, 'REFERENCE_PREMISE_CHANGED')
      }
      allPremises.set(key, premise)
    }
    result.resolutionPremiseRefs = [...allPremises.values()].sort((a, b) => compareText(a.role, b.role) || compareText(a.path, b.path))
    observeDestination(context, result, false)
    if (result.destinationKind === 'selected-source' && result.physicalEntries.some(entry =>
      entry.state === 'file' && entry.selectedInventoryRelation !== 'selected')) {
      result.selectedTargetUpperBound = null
    }
    if (result.selectedTargetUpperBound !== null) {
      result.qualification = 'complete'
      result.reasonCodes = []
    } else if (result.physicalEntries.length || result.routeEvidence?.kind === 'package' &&
        result.routeEvidence.routes.some(route => route.status === 'qualified')) {
      result.qualification = 'partial'
    }
    if (!selectionComplete && result.qualification !== 'complete') {
      result.reasonCodes = [...new Set([...result.reasonCodes, 'INCOMPLETE_SELECTION' as const])].sort()
    }
    return result
  } catch (error) {
    return unresolvedDestination(result, error instanceof UnqualifiedReference && error.message === 'REFERENCE_PREMISE_CHANGED' ?
      'REFERENCE_PREMISE_CHANGED' : 'UNQUALIFIED_DESTINATION')
  }
}

/** Shared resolver for authenticated ordinary imports and evaluated expression alternatives. */
export function resolveAuditTargetCandidates(
  artifact: SourceAuditEvidenceArtifact, file: SourceAuditFile, specifier: string, importedNames: string[], esm = false,
): AuditCandidateResolution {
  const { projectRoot, sourceRoots: roots } = artifact.source
  const selectionComplete = artifact.coverage.inventoryComplete && artifact.coverage.exclusionsAreExplicit
  const records = new Map(artifact.files.map(entry => [entry.path, entry]))
  const inventory = [...records.keys()].sort(compareText)
  const adapter = createDefaultRegistry(projectRoot).adapterForFile(file.path)
  const result = (
    status: AuditImportTargetProof['status'], paths: readonly string[], reasonCode: string,
    candidateDomain: readonly string[] | null = null,
  ): AuditCandidateResolution => ({
    status, candidatePaths: [...new Set(paths)].sort(compareText), reasonCode,
    candidateEnumerationComplete: candidateDomain !== null, candidateDomain,
  })
  if (!adapter) return result('indeterminate', [], 'UNSUPPORTED_LANGUAGE_RESOLUTION')

  let enumerated: string[] | null = null
  let existing: string[] = []
  let notEnumerableReason = 'UNSUPPORTED_LANGUAGE_RESOLUTION'
  let incompleteProfile: string | undefined
  let literalPath: string | undefined

  try {
    if (adapter instanceof TypeScriptAdapter) {
      if (!runtimeProfileIsDefault() || !hasCanonicalPath(projectRoot, file.path)) {
        return result('indeterminate', [], 'INCOMPLETE_REFERENCE_PROFILE')
      }
      const normalized = jsTsPath(projectRoot, file.path, specifier, esm)
      if (normalized?.escaped) return result('indeterminate', [], 'CANDIDATE_ESCAPES_PROJECT_ROOT')
      if (normalized) {
        literalPath = normalized.localPath
        if (classifyJsTsCandidateShape(literalPath) === 'potential-dotted-stem') {
          // A live selected observation can coexist with an open legacy domain.
          // Only the ordinary source-reference proof can authenticate its premises.
          if (/^(?:\.\.?)(?:\/|$)/.test(specifier)) existing = adapter.resolveCandidates(specifier, file.path, inventory)
        } else {
          enumerated = enumerateJsTsCandidatePaths(normalized.specifier, file.path)
          existing = enumerated?.filter(candidate => records.has(candidate)) ?? []
        }
        notEnumerableReason = 'UNSUPPORTED_SPECIFIER_SHAPE'
        if (enumerated && !defaultSourceMapping(projectRoot, file.path)) {
          incompleteProfile = 'INCOMPLETE_REFERENCE_PROFILE'
        }
      } else if (!/^(?:[./\\]|[A-Za-z][A-Za-z0-9+.-]*:)|[%?#\x00-\x20]/.test(specifier)) {
        // Configured lookup is a live positive observation. Neither successful
        // mapping nor an empty result closes the configured resolution domain.
        existing = adapter.resolveCandidates(specifier, file.path, inventory)
        notEnumerableReason = 'EXTERNAL_OR_CONFIGURED_SPECIFIER'
      } else {
        notEnumerableReason = 'UNSUPPORTED_SPECIFIER_SHAPE'
      }
    } else if (adapter instanceof PythonAdapter) {
      existing = adapter.resolveAuditCandidates(specifier, importedNames, file.path, inventory)
      enumerated = adapter.enumerateAuditCandidatePaths(specifier, file.path)
      notEnumerableReason = 'PYTHON_CANDIDATES_NOT_ENUMERABLE'
    } else {
      const target = adapter.resolveImportToFile(specifier, file.path, inventory)
      existing = target ? [target] : []
      notEnumerableReason = file.language === 'rust' ? 'RUST_CANDIDATES_NOT_ENUMERABLE' : 'JVM_CANDIDATES_NOT_ENUMERABLE'
    }
  } catch (error) {
    if (error instanceof SourceAuditEvidenceError || error instanceof UnsafeSourceError) throw error
    return result('indeterminate', [], 'RESOLVER_FAILED')
  }

  existing = existing.filter(candidate => records.has(candidate))
  if (existing.length > 0) {
    for (const candidate of existing) assertSourceAuditFileFresh(artifact, records.get(candidate)!)
    const reason = existing.length === 1 ? 'TARGET_IN_SELECTED_INVENTORY' : 'MULTIPLE_TARGETS_IN_SELECTED_INVENTORY'
    const complete = enumerated !== null && !incompleteProfile && (
      !literalPath || (
        (enumerated.includes(literalPath) || probeCandidate(projectRoot, literalPath) === 'absent') &&
        enumerated.every(candidate => records.has(candidate) ? hasCanonicalPath(projectRoot, candidate) :
          insideProjectRoot(candidate) && probeCandidate(projectRoot, candidate) === 'absent')
      )
    )
    return result('present', adapter instanceof TypeScriptAdapter ? existing : enumerated ?? existing, reason,
      complete ? enumerated : null)
  }
  if (!enumerated?.length) return result('indeterminate', [], notEnumerableReason)

  if (enumerated.some(candidate => !insideProjectRoot(candidate))) {
    return result('indeterminate', enumerated.filter(insideProjectRoot), 'CANDIDATE_ESCAPES_PROJECT_ROOT')
  }
  try {
    for (const candidate of enumerated) ensureInsideProjectRoot(projectRoot, candidate)
  } catch {
    return result('indeterminate', enumerated, 'CANDIDATE_ESCAPES_PROJECT_ROOT')
  }
  if (incompleteProfile) return result('indeterminate', enumerated, incompleteProfile)
  // An extensionless literal can exist or denote a directory with its own
  // package entry. The source-extension candidates alone do not bound it.
  if (literalPath && !enumerated.includes(literalPath)) {
    if (!insideSelectedRoots(roots, literalPath)) {
      return result('outside-selected-roots', enumerated, 'CANDIDATE_OUTSIDE_SELECTED_ROOTS')
    }
    const literal = probeCandidate(projectRoot, literalPath)
    if (literal === 'unknown') return result('indeterminate', enumerated, 'CANDIDATE_PROBE_FAILED')
    if (literal === 'exists') return result('indeterminate', enumerated, 'CANDIDATE_EXISTS_BUT_NOT_SELECTED')
  }
  const decision = classifyAbsentCandidates(projectRoot, roots, enumerated, selectionComplete)
  return result(decision.status, enumerated, decision.reasonCode, decision.status === 'proven-missing' ? enumerated : null)
}
/**
 * A source-extension candidate is not a positive ESM reference witness.
 * The default ESM file URL must itself designate this exact selected path.
 * This is source-reference evidence, not a promise the module can be loaded.
 * Reuse the shared candidate owner's URL, containment and profile checks.
 */
export function isQualifiedDefaultEsmSelectedReference(
  artifact: SourceAuditEvidenceArtifact,
  origin: SourceAuditFile,
  specifier: string,
  selectedPath: string,
): boolean {
  if (origin.language !== 'typescript' && origin.language !== 'javascript') return false
  if (!runtimeProfileIsDefault() || !hasCanonicalPath(artifact.source.projectRoot, origin.path)) return false
  const normalized = jsTsPath(artifact.source.projectRoot, origin.path, specifier, true)
  if (!normalized || !('localPath' in normalized) || normalized.localPath !== selectedPath) return false
  if (!insideSelectedRoots(artifact.source.sourceRoots, selectedPath)) return false
  return hasCanonicalPath(artifact.source.projectRoot, selectedPath)
}
