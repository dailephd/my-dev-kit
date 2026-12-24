import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { classifyJsTsCandidateShape, dottedStemCandidates, isOrdinaryJsTsPathSegment, JS_TS_EXTENSIONS } from './candidateShape.js'

// On Windows the native resolver does not need to stat each ancestor.
const realpathSync = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync

type CandidateResolver = (specifier: string, importer: string, files: readonly string[]) => string[]
interface Options {
  links: number
  paths?: { value: Record<string, string[]>; directory: string }
  baseUrl?: string
  proofOptions?: Pick<ts.CompilerOptions, 'module' | 'moduleResolution' | 'target'>
  packageOptions?: ts.CompilerOptions
  requiresModernProfile?: boolean
  requiresBundlerProfile?: boolean
}

// A proof call supplies the same authenticated bytes used to parse each config.
// This reader is query-local and does not participate in indexed resolution.
type ProofConfigReader = (relativePath: string) => Buffer | null
const SOURCE_REFERENCE_COMPILER_OPTIONS = new Set([
  'paths', 'baseUrl', 'moduleSuffixes', 'moduleResolution',
  'target', 'module', 'lib', 'jsx', 'strict', 'noEmit', 'skipLibCheck',
  'allowJs', 'checkJs', 'esModuleInterop', 'allowSyntheticDefaultImports',
  'forceConsistentCasingInFileNames', 'isolatedModules', 'verbatimModuleSyntax',
  'declaration', 'declarationMap', 'sourceMap', 'outDir', 'rootDir', 'incremental',
  'noImplicitAny', 'strictNullChecks', 'noUnusedLocals', 'noUnusedParameters',
])
// Language-service plugins do not configure the compiler's local file lookup.
// JSON resolution is outside the source profile and is checked by the caller's
// non-source candidate guards.
// Indexed-access checking and ambient type inclusion leave the explicit local
// file candidates unchanged.
const BUNDLER_SOURCE_REFERENCE_OPTIONS = new Set([
  'plugins', 'resolveJsonModule', 'noUncheckedIndexedAccess', 'types',
])
export const CONFIGURED_SOURCE_EXTENSIONS = JS_TS_EXTENSIONS.filter(ext => !/^\.[cm][jt]s$/.test(ext) || ext === '.cjs')

type SourceReferenceMode = 'legacy' | 'bundler' | 'nodenext'

function sourceReferenceMode(config: Options | null, packageReference = false): SourceReferenceMode | null {
  const { module, moduleResolution, target } = config?.proofOptions ?? {}
  // These are the pinned compiler's effective default module and Bundler gate.
  const effectiveModule = module ?? (
    (target ?? ts.ScriptTarget.ES5) >= ts.ScriptTarget.ES2015 ? ts.ModuleKind.ES2015 : ts.ModuleKind.CommonJS
  )
  // TypeScript 5.9 infers NodeNext resolution from an effective NodeNext
  // module setting. An explicit override must match the paired mode.
  if (effectiveModule === ts.ModuleKind.NodeNext) {
    return (moduleResolution === undefined || moduleResolution === ts.ModuleResolutionKind.NodeNext) &&
      !config?.requiresBundlerProfile && (packageReference || !config?.baseUrl && !config?.paths) ? 'nodenext' : null
  }
  if (moduleResolution === ts.ModuleResolutionKind.Bundler ||
      (moduleResolution === undefined && effectiveModule === ts.ModuleKind.Preserve)) {
    return effectiveModule === ts.ModuleKind.Preserve ||
      (effectiveModule >= ts.ModuleKind.ES2015 && effectiveModule <= ts.ModuleKind.ESNext) ? 'bundler' : null
  }
  if (config?.requiresModernProfile || (moduleResolution !== undefined && moduleResolution !== ts.ModuleResolutionKind.Node10) ||
      effectiveModule >= ts.ModuleKind.Node16) return null
  return 'legacy'
}

function matchesMapping(key: string, specifier: string): boolean {
  const star = key.indexOf('*')
  return star < 0 ? key === specifier : specifier.length >= key.length - 1 &&
    specifier.startsWith(key.slice(0, star)) && specifier.endsWith(key.slice(star + 1))
}

// Exact keys outrank wildcards. Equal wildcard prefix lengths are ambiguous.
function mappingRank(key: string): number {
  return key.includes('*') ? key.indexOf('*') : Number.MAX_SAFE_INTEGER
}

function winningMapping(mappings: Record<string, string[]>, specifier: string): string | null | undefined {
  const matches = Object.keys(mappings).filter(key => matchesMapping(key, specifier))
    .sort((a, b) => mappingRank(b) - mappingRank(a))
  if (matches.length > 1 && mappingRank(matches[0]) === mappingRank(matches[1])) return null
  return matches[0]
}

function unsupportedConfigPath(value: string): boolean {
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value) || (process.platform !== 'win32' && value.includes('\\'))) return true
  if (value === '.' || value === '..') return false
  return value.replace(/\\/g, '/').replace(/^(?:\.\.?\/)+/, '').split('/').some(part => part === '..' || part === '.')
}

export function hasUniqueJsonProperties(node: ts.Node, allowIdentifiers: boolean): boolean {
  if (ts.isObjectLiteralExpression(node)) {
    const keys = new Set<string>()
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) ||
          !(ts.isStringLiteral(property.name) || allowIdentifiers && ts.isIdentifier(property.name)) ||
          keys.has(property.name.text)) return false
      keys.add(property.name.text)
    }
  }
  return ts.forEachChild(node, child => hasUniqueJsonProperties(child, allowIdentifiers) ? undefined : true) !== true
}

/** Static, repository-contained configuration evidence; never a compiler/module loader. */
export class ConfiguredImportResolver {
  private readonly root: string
  private readonly configs = new Map<string, Options | null>()
  private readonly evidence = new Map<string, string>()
  private readonly configSeen = new Set<string>()
  private readonly diagnostics = new Map<string, string>()

  constructor(repoRoot: string, private readonly proofReader?: ProofConfigReader, private readonly packageReference = false) {
    this.root = realpathSync(repoRoot)
  }

  private contained(file: string): boolean {
    const relative = path.relative(this.root, file)
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) &&
      !relative.toLowerCase().split(path.sep).includes('node_modules')
  }

  /** Check every existing ancestor too: an absent child must not conceal a symlink escape. */
  private safe(file: string, canonical = false): boolean {
    if (!this.contained(file)) return false
    let current = file
    while (true) {
      try {
        const real = realpathSync(current)
        return this.contained(real) && (!canonical || (real === current &&
          (current === file || fs.lstatSync(current).isDirectory())))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
        // A dangling symlink is untrusted, rather than proof of absence.
        try { if (fs.lstatSync(current).isSymbolicLink() || canonical) return false } catch (probeError) {
          if (canonical && (probeError as NodeJS.ErrnoException).code !== 'ENOENT') return false
        }
        const parent = path.dirname(current)
        if (parent === current) return false
        current = parent
      }
    }
  }

  private read(file: string, qualified = false): string | null {
    const key = path.relative(this.root, file).replace(/\\/g, '/')
    if (this.proofReader) {
      if (!this.contained(file)) { this.evidence.set(key, 'unsafe'); return null }
      const bytes = this.proofReader(key)
      this.evidence.set(key, bytes === null ? 'missing' : 'file')
      return bytes === null ? null : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
    if (!this.safe(file, qualified)) { this.evidence.set(key, 'unsafe'); return null }
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile() || stat.size > 1024 * 1024) { this.evidence.set(key, 'unsupported'); return null }
      const bytes = fs.readFileSync(file)
      const text = qualified ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes.toString('utf8')
      this.evidence.set(key, createHash('sha256').update(qualified ? bytes : text).digest('hex'))
      return text
    } catch (error) {
      this.evidence.set(key, (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable')
      return null
    }
  }

  private load(file: string, chain: readonly string[] = [], qualified = false): Options | null {
    if (chain.includes(file) || chain.length > 8) return null
    const cacheKey = qualified ? 'qualified:' + file : file
    if (this.configs.has(cacheKey)) {
      const cached = this.configs.get(cacheKey)!
      return cached && cached.links + chain.length <= 8 ? cached : null
    }
    const text = this.read(file, qualified)
    if (text === null) return null
    let parsed: ReturnType<typeof ts.readConfigFile>
    try { parsed = ts.readConfigFile(file.replace(/\\/g, '/'), () => text) } catch { return null }
    if (parsed.error || !parsed.config || typeof parsed.config !== 'object' || Array.isArray(parsed.config)) return null
    const raw = parsed.config
    if (this.packageReference && !hasUniqueJsonProperties(ts.parseJsonText(file, text), true)) return null
    if ((this.proofReader || qualified) && raw.references !== undefined) return null
    let effective: Options = { links: 0 }
    if (raw.extends !== undefined) {
      if (typeof raw.extends !== 'string' || !/^\.\.?[\\/]/.test(raw.extends)) return null
      if ((this.proofReader || qualified) && unsupportedConfigPath(raw.extends)) return null
      let parent = path.resolve(path.dirname(file), raw.extends)
      if (!path.extname(parent)) {
        if (this.proofReader && (!this.contained(parent) ||
          this.proofReader(path.relative(this.root, parent).replace(/\\/g, '/')) !== null)) return null
        if (qualified) {
          this.read(parent, true)
          if (this.evidence.get(path.relative(this.root, parent).replace(/\\/g, '/')) !== 'missing') return null
        }
        parent += '.json'
      }
      const inherited = this.load(parent, [...chain, file], qualified)
      if (!inherited) return null
      effective = { ...inherited, links: inherited.links + 1 }
    }
    const compiler = raw.compilerOptions ?? {}
    if (!compiler || typeof compiler !== 'object' || Array.isArray(compiler)) return null
    const { options, errors } = ts.convertCompilerOptionsFromJson(compiler, path.dirname(file))
    if (errors.length) return null
    if (this.proofReader || qualified) {
      const additional = Object.keys(compiler).filter(key => !SOURCE_REFERENCE_COMPILER_OPTIONS.has(key))
      if (additional.some(key => !BUNDLER_SOURCE_REFERENCE_OPTIONS.has(key))) return null
      const proofOptions = { ...effective.proofOptions }
      if (options.module !== undefined) proofOptions.module = options.module
      if (options.moduleResolution !== undefined) proofOptions.moduleResolution = options.moduleResolution
      if (options.target !== undefined) proofOptions.target = options.target
      effective.proofOptions = proofOptions
      if (this.packageReference) effective.packageOptions = { ...effective.packageOptions, ...options }
      effective.requiresModernProfile ||= additional.length > 0
      effective.requiresBundlerProfile ||= additional.some(key => key !== 'types' && key !== 'resolveJsonModule')
    }
    // Custom suffix probing is outside this selected-source correction. Ignoring
    // it could turn a platform-specific target into an incorrect ordinary edge.
    if (compiler.moduleSuffixes !== undefined && JSON.stringify(compiler.moduleSuffixes) !== '[""]') return null
    if (compiler.baseUrl !== undefined) {
      if (typeof compiler.baseUrl !== 'string') return null
      if ((this.proofReader || qualified) && unsupportedConfigPath(compiler.baseUrl)) return null
      effective.baseUrl = path.resolve(path.dirname(file), compiler.baseUrl)
      if (!this.safe(effective.baseUrl, qualified)) return null
    }
    if (compiler.paths !== undefined) {
      const mappings = compiler.paths
      if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) return null
      if (Object.keys(mappings).length > 256 || Object.entries(mappings).some(([key, targets]) => !key || (key.match(/\*/g)?.length ?? 0) > 1 ||
          !Array.isArray(targets) || !targets.length || targets.length > 32 || targets.some(target => typeof target !== 'string' ||
            !target || (target.match(/\*/g)?.length ?? 0) > 1))) return null
      effective.paths = { value: mappings, directory: path.dirname(file) }
    }
    this.configs.set(cacheKey, effective)
    return effective
  }

  private *mappedBases(config: Options, key: string, specifier: string): Iterable<string | null> {
    const star = key.indexOf('*')
    const wildcard = star < 0 ? '' : specifier.slice(star, specifier.length - (key.length - star - 1))
    for (const target of config.paths!.value[key]) {
      if (path.isAbsolute(target) || (!config.baseUrl && !/^\.\.?[\\/]/.test(target)) || (star < 0 && target.includes('*'))) {
        yield null
        return
      }
      const literal = target.replace('*', () => wildcard)
      const dotted = classifyJsTsCandidateShape(literal.replace(/\\/g, '/')) === 'potential-dotted-stem'
      const mapped = this.proofReader || dotted ? literal : target.replace('*', wildcard)
      if ((this.proofReader || dotted) && unsupportedConfigPath(mapped)) { yield null; return }
      const absolute = path.resolve(config.baseUrl ?? config.paths!.directory, mapped)
      if (!this.safe(absolute)) { yield null; return }
      yield path.relative(this.root, absolute).replace(/\\/g, '/')
    }
  }

  /** Ordered, lazy mapping bases. A null base blocks all later fallbacks. */
  sourceReferenceBases(specifier: string, importer: string, relative: boolean, resourceReference = false): {
    mode: SourceReferenceMode; bases: Iterable<string | null>
  } | null {
    const config = this.applicable(importer)
    if (!config && this.configSeen.has(importer)) return null
    const mode = sourceReferenceMode(config, resourceReference)
    if (!mode) return null
    if (relative) return { mode, bases: [] }
    if (!config) return resourceReference ? { mode, bases: [] } : null
    if (!resourceReference && mode === 'nodenext') return null
    const key = config.paths && winningMapping(config.paths.value, specifier)
    if (key === null) return null
    const mapped = key ? this.mappedBases(config, key, specifier) : []
    const fallback = config.baseUrl ? path.resolve(config.baseUrl, specifier) : null
    const resolver = this
    const bases = (function* () {
      yield* mapped
      if (fallback) yield resolver.safe(fallback) ? path.relative(resolver.root, fallback).replace(/\\/g, '/') : null
    })()
    return { mode, bases }
  }

  externalReferenceOptions(importer: string): { mode: 'nodenext' | 'bundler'; options: ts.CompilerOptions } | null {
    const config = this.applicable(importer)
    if (!config || config.baseUrl || config.paths) return null
    const mode = sourceReferenceMode(config)
    if (mode !== 'nodenext' && mode !== 'bundler') return null
    return {
      mode,
      options: {
        ...config.proofOptions,
        moduleResolution: mode === 'nodenext' ? ts.ModuleResolutionKind.NodeNext : ts.ModuleResolutionKind.Bundler,
      },
    }
  }

  /** Effective options and ordered mapping premises for an authenticated package query. */
  packageReferenceContext(specifier: string, importer: string) {
    const config = this.applicable(importer)
    if (!config) return null
    const mode = sourceReferenceMode(config, true)
    if (mode !== 'nodenext' && mode !== 'bundler') return { mode: null } as const
    const options = {
      ...config.packageOptions,
      ...(config.paths ? { paths: config.paths.value, pathsBasePath: config.paths.directory } : {}),
      moduleResolution: mode === 'nodenext' ? ts.ModuleResolutionKind.NodeNext : ts.ModuleResolutionKind.Bundler,
    }
    const key = config.paths && winningMapping(config.paths.value, specifier)
    const mapped = key === null ? [null] : key ? this.mappedBases(config, key, specifier) : []
    const fallback = config.baseUrl && !specifier.startsWith('node:') ? path.resolve(config.baseUrl, specifier) : null
    const resolver = this
    const bases = (function* () {
      yield* mapped
      if (fallback) yield resolver.safe(fallback) ? path.relative(resolver.root, fallback).replace(/\\/g, '/') : null
    })()
    return { mode, options, bases } as const
  }

  private applicable(importer: string, qualified = false): Options | null {
    let directory = path.dirname(path.resolve(this.root, importer))
    if (!this.safe(path.resolve(this.root, importer), qualified)) return null
    while (this.contained(directory)) {
      const files = ['tsconfig.json', 'jsconfig.json'].map(name => path.join(directory, name))
      const present = files.filter(file => { this.read(file, qualified); return this.evidence.get(path.relative(this.root, file).replace(/\\/g, '/')) !== 'missing' })
      if (present.length) {
        this.configSeen.add(importer)
        return present.length === 1 ? this.load(present[0], [], qualified) : null
      }
      if (directory === this.root) break
      directory = path.dirname(directory)
    }
    return null
  }

  resolve(specifier: string, importer: string, selected: readonly string[], candidates: CandidateResolver): string[] {
    const relativeImport = /^(?:\.\.?)(?:\/|$)/.test(specifier)
    const relativeBase = relativeImport ? path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier)) : null
    if (relativeBase && classifyJsTsCandidateShape(relativeBase) !== 'potential-dotted-stem') return []
    if (!relativeImport && (specifier.startsWith('.') || path.isAbsolute(specifier))) return []
    const config = relativeImport ? null : this.applicable(importer)
    const diagnosticKey = `${importer}\0${specifier}`
    this.diagnostics.delete(diagnosticKey)
    const unresolved = () => this.diagnostics.set(diagnosticKey, `Configured import unresolved: ${specifier.slice(0, 160)} (missing, ambiguous, excluded, unsupported or unsafe evidence).`)
    if (!relativeImport && !config && this.configSeen.has(importer)) unresolved()
    const key = config?.paths && winningMapping(config.paths.value, specifier)
    if (key !== undefined) unresolved()
    const bases = relativeBase ? [relativeBase] : config && key ? this.mappedBases(config, key, specifier) : []
    for (const base of bases) {
      if (base === null) return []
      const relative = './' + path.posix.relative(path.posix.dirname(importer), base)
      // An earlier excluded or untrusted physical target blocks selected fallback.
      const ext = path.extname(base)
      const dotted = classifyJsTsCandidateShape(base) === 'potential-dotted-stem'
      if (!dotted && ext && !(CONFIGURED_SOURCE_EXTENSIONS as readonly string[]).includes(ext)) return []
      let dottedPaths: string[] = []
      let dottedBlockers: string[] = []
      if (dotted) {
        if (/[%?#\\:\x00-\x20]|\s$/.test(specifier) || specifier.endsWith('/') ||
            unsupportedConfigPath(specifier) ||
            !base.split('/').every(segment => isOrdinaryJsTsPathSegment(segment, process.platform === 'win32')) ||
            !this.safe(path.resolve(this.root, importer), true)) return []
        const qualified = this.applicable(importer, true)
        const mode = sourceReferenceMode(qualified)
        if ((!qualified && this.configSeen.has(importer)) || !mode || mode === 'nodenext') return []
        const family = mode === 'bundler' ? CONFIGURED_SOURCE_EXTENSIONS.filter(ext => ext !== '.cjs')
          : relativeImport ? JS_TS_EXTENSIONS : CONFIGURED_SOURCE_EXTENSIONS
        dottedPaths = dottedStemCandidates(base, family, family)
        const otherExtensions = JS_TS_EXTENSIONS.filter(ext => !(family as readonly string[]).includes(ext))
        dottedBlockers = [
          ...dottedStemCandidates(base, otherExtensions, otherExtensions),
          ...dottedStemCandidates(base, ['.d.ts', '.d.mts', '.d.cts'], ['.d.ts', '.d.mts', '.d.cts']),
          ...dottedStemCandidates(base, ['.json', '.node'], ['.json', '.node']),
          base + '/package.json',
        ]
      }
      const probes = [base, ...(dotted ? dottedPaths : !ext ? CONFIGURED_SOURCE_EXTENSIONS.flatMap(e => [base + e, base + '/index' + e])
        : ext === '.js' ? [base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx']
        : ext === '.jsx' ? [base.slice(0, -4) + '.tsx'] : [])]
      // Declaration files and directory package metadata can establish a compiler
      // target outside our source inventory. Do not reinterpret that resolution
      // as an implementation-file edge, or skip it for a later mapping target.
      const blockers = dotted ? dottedBlockers : !ext ? [base + '.d.ts', base + '/index.d.ts', base + '/package.json']
        : ext === '.js' ? [base.slice(0, -3) + '.d.ts']
        : ext === '.jsx' ? [base.slice(0, -4) + '.d.ts']
        : ext === '.cjs' ? [base.slice(0, -4) + '.cts', base.slice(0, -4) + '.d.cts'] : []
      const physical: string[] = []
      const presentBlockers: string[] = []
      for (const probe of dotted ? [...probes, ...blockers] : [...blockers, ...probes]) {
        const file = path.resolve(this.root, probe)
        if (!this.safe(file, dotted)) { this.evidence.set('target:' + probe, 'unsafe'); return [] }
        try {
          const stat = fs.statSync(file)
          this.evidence.set('target:' + probe, stat.isFile() ? 'file' : 'directory')
          if (dotted) {
            if (probe === base && stat.isDirectory()) continue
            if (probe.endsWith('/package.json') && stat.isFile()) this.read(file, true)
            if (probe === base || blockers.includes(probe) || !stat.isFile()) return []
          }
          if (stat.isFile()) {
            if (blockers.includes(probe)) presentBlockers.push(probe)
            else physical.push(probe)
          }
        } catch (error) {
          this.evidence.set('target:' + probe, (error as NodeJS.ErrnoException).code ?? 'unreadable')
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'ENOENT' && (dotted || code !== 'ENOTDIR')) return []
        }
      }
      const possible = dotted ? physical.sort() : candidates(relative, importer, physical)
      if (presentBlockers.some(probe => {
        if (possible.length !== 1) return true
        const candidate = possible[0]
        if (probe.endsWith('.cts')) return true
        if (probe.endsWith('/package.json')) return candidate.startsWith(base + '/')
        const stem = probe.slice(0, -5) // .d.ts
        if ([stem + '.ts', stem + '.tsx'].includes(candidate)) return false
        // Direct source files precede directory index declarations.
        return !probe.endsWith('/index.d.ts') || candidate.startsWith(base + '/')
      })) return []
      if (!possible.length) continue
      if (dotted && possible.length > 1) return possible.every(candidate => selected.includes(candidate)) ? possible : []
      if (possible.length !== 1 || !selected.includes(possible[0])) return []
      this.diagnostics.delete(diagnosticKey)
      return possible
    }
    return []
  }

  diagnostic(specifier: string, importer: string): string | undefined {
    return this.diagnostics.get(`${importer}\0${specifier}`)
  }

  fingerprint(importers: readonly string[], candidates: CandidateResolver): string {
    for (const importer of [...importers].sort()) {
      this.applicable(importer)
      // Preprocess selected source text only; detect JS require syntax too. This
      // fingerprints excluded earlier mapping targets appearing/disappearing,
      // which the selected-source cache alone cannot observe.
      const file = path.resolve(this.root, importer)
      if (!this.safe(file)) continue
      try {
        const source = fs.readFileSync(file, 'utf8')
        for (const entry of ts.preProcessFile(source, true, true).importedFiles) this.resolve(entry.fileName, importer, importers, candidates)
      } catch { this.evidence.set('source:' + importer, 'unreadable') }
    }
    return createHash('sha256').update(JSON.stringify([...this.evidence].sort(([a], [b]) => a.localeCompare(b)))).digest('hex')
  }
}
