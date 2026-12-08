import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { readSourceBytes } from '../../lookup/getSourceSlice.js'
import { extractFromSource } from '../../symbol-index/symbolExtractor.js'

const maxBytes = 256 * 1024
const maxModules = 96
const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const emittedExtension = /\.(?:js|jsx|mjs|cjs)$/
const sourceExtension = /\.(?:ts|tsx|mts|cts)$/
const confinedPath = (value: string) => !value.split('/').some(part => /^(?:node_modules|\.git|\.my-dev-kit(?:-.*)?)$/i.test(part)) && !/(?:^\/|^\.\.(?:\/|$)|[\\:%?#\u0000-\u0020])/u.test(value)
const relativeLiteral = (value: string) => /^\.{1,2}\//.test(value) && !/[\\:%?#\u0000-\u0020]/u.test(value)

interface MappedLine {
  generated: number
  source: number
}

function decodeSegment(segment: string): number[] {
  if (!segment || segment.length > 35) throw new Error('invalid source map segment')
  const values: number[] = []
  let value = 0
  let shift = 0
  for (const character of segment) {
    const digit = base64.indexOf(character)
    if (digit < 0 || shift > 25) throw new Error('invalid source map VLQ')
    value += (digit & 31) * 2 ** shift
    if (digit & 32) {
      shift += 5
    } else {
      values.push((value & 1 ? -1 : 1) * Math.floor(value / 2))
      value = 0
      shift = 0
    }
  }
  if (shift || ![1, 4, 5].includes(values.length)) throw new Error('invalid source map segment')
  return values
}

function mappedLines(mappings: string, generated: string, original: string, nameCount: number): MappedLine[] {
  const generatedLines = generated.split(/\r?\n/)
  const sourceLines = original.split(/\r?\n/)
  const lines: MappedLine[] = []
  let sourceIndex = 0
  let sourceLine = 0
  let sourceColumn = 0
  let nameIndex = 0
  const mapLines = mappings.split(';')
  if (mapLines.length > generatedLines.length) throw new Error('mapping outside generated file')
  for (const [line, segments] of mapLines.entries()) {
    if (!segments) continue
    let generatedColumn = 0
    for (const segment of segments.split(',')) {
      const [offset, index, row, column, name] = decodeSegment(segment)
      generatedColumn += offset
      if (offset < 0 || generatedColumn > generatedLines[line].length) throw new Error('mapping outside generated line')
      if (index === undefined) continue
      sourceIndex += index
      sourceLine += row
      sourceColumn += column
      if (name !== undefined) nameIndex += name
      if (sourceIndex !== 0 || sourceLine < 0 || sourceLine >= sourceLines.length ||
          sourceColumn < 0 || sourceColumn > sourceLines[sourceLine].length ||
          (name !== undefined && (nameIndex < 0 || nameIndex >= nameCount))) throw new Error('mapping outside indexed source')
      lines.push({ generated: line + 1, source: sourceLine + 1 })
    }
  }
  return lines
}

export interface CompiledSourceWitness {
  path: string
  artifact: string
  sourceMap: string
  sourceSha256: string
  artifactSha256: string
  sourceMapSha256: string
  sourceParity: 'embedded-source-matches' | 'source-bytes-not-embedded'
  names: readonly string[]
}

/** Query-time projection of a local, one-source external JS map. Reads are
 * bounded and selected by literal imports. This never builds or runs code. */
export class CompiledSourceResolver {
  private readonly cache = new Map<string, CompiledSourceWitness | null>()
  private physicalRoot?: string

  constructor(private readonly root: string, private readonly indexedSource: (file: string) => Buffer | undefined) {}

  resolve(from: string, specifier: string): CompiledSourceWitness | undefined {
    if (!relativeLiteral(specifier)) return undefined
    const artifact = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    if (!confinedPath(artifact) || !emittedExtension.test(artifact)) return undefined
    if (!this.cache.has(artifact)) {
      if (this.cache.size >= maxModules) return undefined
      let witness: CompiledSourceWitness | undefined
      try { witness = this.inspect(artifact) } catch { /* malformed, missing, stale or unsafe evidence */ }
      this.cache.set(artifact, witness ?? null)
    }
    return this.cache.get(artifact) ?? undefined
  }

  private physicalFile(relative: string): fs.Stats {
    const root = this.physicalRoot ??= fs.realpathSync.native(this.root)
    const segments = relative.split('/')
    let absolute = root
    for (const segment of segments.slice(0, -1)) {
      absolute = path.join(absolute, segment)
      const directory = fs.lstatSync(absolute)
      if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('unowned compiled source directory')
    }
    absolute = path.join(absolute, segments.at(-1)!)
    const stat = fs.lstatSync(absolute)
    const actual = fs.realpathSync.native(absolute)
    const equal = process.platform === 'win32' ? actual.toLowerCase() === absolute.toLowerCase() : actual === absolute
    if (!equal || !stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error('unowned compiled source evidence')
    return stat
  }

  private read(relative: string): Buffer {
    this.physicalFile(relative)
    const bytes = readSourceBytes(this.physicalRoot!, relative, maxBytes)
    this.physicalFile(relative)
    return bytes
  }

  private inspect(artifact: string): CompiledSourceWitness | undefined {
    const artifactBytes = this.read(artifact)
    const generated = artifactBytes.toString('utf8')
    const redirects = [...generated.matchAll(/^\/\/[#@]\s*sourceMappingURL\s*=\s*(\S+)\s*$/gm)]
    const filename = path.posix.basename(artifact)
    if (redirects.length !== 1 || redirects[0][1] !== filename + '.map' ||
        generated.slice(redirects[0].index! + redirects[0][0].length).trim()) return undefined
    const sourceMap = artifact + '.map'
    const mapBytes = this.read(sourceMap)
    const map = JSON.parse(mapBytes.toString('utf8'))
    if (map.version !== 3 || map.file !== filename || map.sections !== undefined ||
        !Array.isArray(map.sources) || map.sources.length !== 1 || typeof map.sources[0] !== 'string' ||
        !Array.isArray(map.names) || map.names.some((name: unknown) => typeof name !== 'string') ||
        typeof map.mappings !== 'string' || /^\//.test(map.sources[0]) ||
        (map.sourceRoot !== undefined && (typeof map.sourceRoot !== 'string' || /^\//.test(map.sourceRoot))) ||
        /[\\:%?#\u0000-\u001f]/u.test((map.sourceRoot ?? '') + map.sources[0])) return undefined
    const source = path.posix.normalize(path.posix.join(path.posix.dirname(artifact), map.sourceRoot ?? '', map.sources[0]))
    if (!confinedPath(source) || !sourceExtension.test(source) || /\.d\.[cm]?ts$/.test(source)) return undefined
    const sourceStat = this.physicalFile(source)
    const sourceBytes = this.indexedSource(source)
    if (!sourceBytes) return undefined
    const original = sourceBytes.toString('utf8')
    const embedded = map.sourcesContent?.[0]
    if (map.sourcesContent !== undefined &&
        (!Array.isArray(map.sourcesContent) || map.sourcesContent.length !== 1 ||
          (embedded !== null && (typeof embedded !== 'string' || !Buffer.from(embedded).equals(sourceBytes))))) return undefined
    if (typeof embedded !== 'string' && sourceStat.mtimeMs > Math.min(this.physicalFile(artifact).mtimeMs, this.physicalFile(sourceMap).mtimeMs)) return undefined
    const lines = mappedLines(map.mappings, generated, original, map.names.length)
    if (!lines.length) return undefined
    const emit = extractFromSource(artifact, generated)
    const src = extractFromSource(source, original)
    const exports = new Set([...emit.exports, ...(emit.commonJsExports ?? [])
      .filter(item => item.resolutionStatus === 'resolved-local').map(item => item.exportedName)])
    const byGeneratedLine = new Map<number, Set<number>>()
    for (const line of lines) {
      const rows = byGeneratedLine.get(line.generated) ?? new Set<number>()
      rows.add(line.source)
      byGeneratedLine.set(line.generated, rows)
    }
    const emittedDeclarations = new Map<string, number[]>()
    for (const declaration of emit.symbols) {
      if (!declaration.exported || !exports.has(declaration.name)) continue
      const rows = emittedDeclarations.get(declaration.name) ?? []
      rows.push(declaration.location.line)
      emittedDeclarations.set(declaration.name, rows)
    }
    const names = src.symbols.filter(symbol => {
      const emitted = emittedDeclarations.get(symbol.name)
      return symbol.exported && emitted?.length === 1 && byGeneratedLine.get(emitted[0])?.has(symbol.location.line)
    }).map(symbol => symbol.name)
    return { path: source, artifact, sourceMap, sourceSha256: sha256(sourceBytes),
      artifactSha256: sha256(artifactBytes), sourceMapSha256: sha256(mapBytes),
      sourceParity: typeof embedded === 'string' ? 'embedded-source-matches' : 'source-bytes-not-embedded',
      names: [...new Set(names)].sort() }
  }
}

export function compiledWitnessMetadata(witness: CompiledSourceWitness): Record<string, string> {
  const { path: productionSource, artifact, sourceMap, sourceSha256, artifactSha256, sourceMapSha256, sourceParity } = witness
  return { productionSource, artifact, sourceMap, sourceSha256, artifactSha256, sourceMapSha256, sourceParity }
}
