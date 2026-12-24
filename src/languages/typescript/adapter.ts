import * as path from 'node:path'
import { extractFromSource } from '../../symbol-index/symbolExtractor.js'
import { extractTypeScriptCallGraphEdges } from '../../symbol-index/graphBuilder.js'
import { toForwardSlash } from '../../io/pathUtils.js'
import type { LanguageAdapter, ExtractionResult, SourceFileInput } from '../types.js'
import type { CallGraphEdge } from '../../symbol-index/types.js'
import { ConfiguredImportResolver } from './configuredImportResolver.js'
import { classifyJsTsCandidateShape, dottedStemCandidates, JS_TS_EXTENSIONS } from './candidateShape.js'

export const JS_TS_CANDIDATE_REVISION = 'v1.16.4-dotted-stem-candidates'

export class TypeScriptAdapter implements LanguageAdapter {
  private readonly configured?: ConfiguredImportResolver
  constructor(repoRoot?: string) {
    if (repoRoot) this.configured = new ConfiguredImportResolver(repoRoot)
  }
  readonly extensions = JS_TS_EXTENSIONS
  readonly supportsCallGraph = true

  extractFromSource(filePath: string, sourceText: string): ExtractionResult {
    return extractFromSource(filePath, sourceText)
  }

  extractCallGraphEdges(files: readonly SourceFileInput[]): CallGraphEdge[] {
    return extractTypeScriptCallGraphEdges(files)
  }

  resolveImportToFile(
    specifier: string,
    importingFile: string,
    knownFiles: readonly string[]
  ): string | null {
    const candidates = this.resolveCandidates(specifier, importingFile, knownFiles)
    return candidates.length === 1 ? candidates[0] : null
  }

  resolveCandidates(specifier: string, importingFile: string, knownFiles: readonly string[]): string[] {
    if (specifier.startsWith('.') && classifyJsTsCandidateShape(relativeBase(specifier, importingFile)) !== 'potential-dotted-stem') {
      return resolveJsTsCandidates(specifier, importingFile, knownFiles)
    }
    return this.configured?.resolve(specifier, importingFile, knownFiles, resolveJsTsCandidates) ?? []
  }

  resolutionDiagnostic(specifier: string, importingFile: string): string | undefined {
    return this.configured?.diagnostic(specifier, importingFile)
  }
}

/** Alternate source paths a relative specifier may denote besides the literal path (pure path arithmetic). */
function jsTsAlternates(base: string): string[] {
  const ext = path.extname(base).toLowerCase()
  return ext === '.js' ? [base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx']
    : ext === '.jsx' ? [base.slice(0, -4) + '.tsx']
    : ext === '.mjs' ? [base.slice(0, -4) + '.mts']
    : ext === '.cjs' ? [base.slice(0, -4) + '.cts']
    : ext ? []
    : JS_TS_EXTENSIONS.flatMap(e => [base + e, base + '/index' + e])
}

/**
 * Inventory candidates for a relative specifier, without filesystem or profile evidence.
 * Dotted stems are opt-in for callers that qualify the resulting shape separately.
 * Null indicates that the requested shape has no applicable inventory enumeration.
 * Paths may begin with ".." when the specifier leaves the project root; callers must reject those.
 */
export function enumerateJsTsCandidatePaths(
  specifier: string, importingFile: string, includePotentialDottedStem = false,
): string[] | null {
  if (!specifier.startsWith('.')) return null
  const base = relativeBase(specifier, importingFile)
  if (classifyJsTsCandidateShape(base) === 'potential-dotted-stem') {
    return includePotentialDottedStem ? dottedStemCandidates(base, JS_TS_EXTENSIONS, JS_TS_EXTENSIONS) : null
  }
  const ext = path.extname(base).toLowerCase()
  const resolvable = ext === '' || (JS_TS_EXTENSIONS as readonly string[]).includes(ext)
  if (!resolvable) return null
  // The literal path is a candidate only when it names a resolvable source file (an extensionless
  // specifier may denote a directory, which is not a source candidate).
  const literal = (JS_TS_EXTENSIONS as readonly string[]).includes(ext) ? [base] : []
  return [...new Set([...literal, ...jsTsAlternates(base)])].sort()
}

function relativeBase(specifier: string, importingFile: string): string {
  return path.posix.normalize(path.posix.join(path.posix.dirname(toForwardSlash(importingFile)), toForwardSlash(specifier)))
}

/** Selected source files only; probe order is never evidence of uniqueness. */
export function resolveJsTsCandidates(specifier: string, importingFile: string, knownFiles: readonly string[]): string[] {
  const candidates = enumerateJsTsCandidatePaths(specifier, importingFile)
  const known = new Set(knownFiles.map(toForwardSlash))
  return candidates?.filter(candidate => known.has(candidate)) ?? []
}
