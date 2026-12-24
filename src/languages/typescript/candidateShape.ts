import { posix } from 'node:path'

export const JS_TS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'] as const

export function isJsTsSourceExtension(extension: string): boolean {
  return (JS_TS_EXTENSIONS as readonly string[]).includes(extension.toLowerCase())
}

type JsTsCandidateShape = 'extensionless' | 'explicit-source-extension' | 'declaration' |
  'explicit-resource' | 'potential-dotted-stem' | 'unsupported'

/** Classifies spelling only. A dotted basename still needs profile and physical qualification. */
export function classifyJsTsCandidateShape(base: string): JsTsCandidateShape {
  if (!base || base.endsWith('/') || /[\\\x00-\x1f]/.test(base)) return 'unsupported'
  const extension = posix.extname(base).toLowerCase()
  if (!extension) return 'extensionless'
  if (/\.d\.[cm]?ts$/i.test(base)) return 'declaration'
  if (isJsTsSourceExtension(extension)) return 'explicit-source-extension'
  if (['.json', '.css', '.node'].includes(extension)) return 'explicit-resource'
  return extension === '.' ? 'unsupported' : 'potential-dotted-stem'
}

export function isOrdinaryJsTsPathSegment(segment: string, windows: boolean): boolean {
  if (!segment || segment === '.' || segment === '..' || /[\\\x00-\x1f]/.test(segment)) return false
  return !windows || !(/[<>:"|?*]|[ .]$/.test(segment) ||
    /^(?:con|prn|aux|nul|(?:com|lpt)[1-9\u00b9\u00b2\u00b3\u00c2])(?:\.|$)/i.test(segment))
}

export function dottedStemCandidates(
  base: string, sourceExtensions: readonly string[], indexExtensions: readonly string[],
): string[] {
  return [...new Set([
    ...sourceExtensions.map(extension => base + extension),
    ...indexExtensions.map(extension => base + '/index' + extension),
  ])].sort()
}
