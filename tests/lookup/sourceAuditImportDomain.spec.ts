import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, realpathSync, statSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runIndexCommand } from '../../src/indexing/runIndexCommand.js'
import { getSourceAuditFilePage, readSourceAuditEvidence } from '../../src/lookup/readSourceAuditEvidence.js'
import { ReferencePremises, resolveAuditImportTarget } from '../../src/lookup/resolveAuditImportTarget.js'
import { appendComputedReferenceWithinBudget, resolveAuditImportDomain, resolveAuditImportDomainFromArtifact } from '../../src/lookup/resolveAuditImportDomain.js'
import { validateDestinationDomainProof, validateSourceAuditEvidence } from '../../src/symbol-index/validateAuditEvidence.js'
import { runCli } from './testCli.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

async function indexed(source: (root: string) => string, other: Record<string, string> = {}, origin = 'origin.ts', tempRoot = tmpdir()) {
  const allocated = mkdtempSync(join(tempRoot, 'kit-b2-domain-'))
  roots.push(allocated)
  const root = realpathSync.native(allocated)
  const path = 'src/' + origin
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), source(root))
  for (const [name, content] of Object.entries(other)) {
    const file = join(root, 'src', name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  const out = join(root, 'out')
  await runIndexCommand({ root, src: ['src'], out, sourceAuditSchema: '1.2.0' })
  const audit = readSourceAuditEvidence(out)
  const page = getSourceAuditFilePage(audit, path, 0)
  const expressions = page.facts.filter(fact => fact.kind === 'dynamic-import-expression')
  const query = (index: number) => resolveAuditImportDomain(out, expressions[index]!.id)
  const destination = (index: number) => {
    const reply = resolveAuditImportDomainFromArtifact(audit, expressions[index]!.id, undefined, true)
    if (!reply.destinationDomainProof) throw new Error('Missing negotiated destination evidence')
    return reply.destinationDomainProof
  }
  return { root, out, audit, page, expressions, query, destination, path }
}

describe('authenticated dynamic import domains and ambient classification', () => {
  const nodeNext = {
    '../package.json': '{"type":"module"}',
    '../tsconfig.json': '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext"}}',
  }
  const jsFamily = ['src/peer.js', 'src/peer.jsx', 'src/peer.ts', 'src/peer.tsx']
  it.each([
    ['.js', ['peer.ts'], jsFamily],
    ['.js', ['peer.tsx'], jsFamily],
    ['.js', ['peer.js'], jsFamily],
    ['.js', ['peer.jsx'], jsFamily],
    ['.js', ['peer.ts', 'peer.jsx'], jsFamily],
    ['.js', [], jsFamily],
    ['.jsx', ['peer.tsx'], jsFamily],
    ['.mjs', ['peer.mts'], ['src/peer.mjs', 'src/peer.mts']],
    ['.cjs', ['peer.cts'], ['src/peer.cjs', 'src/peer.cts']],
  ] as const)('qualifies the NodeNext %s family with present files %j', async (suffix, present, family) => {
    const fixture = await indexed(() => `const destination = "./peer${suffix}"; export const load = () => import(destination);`,
      { ...nodeNext, ...Object.fromEntries(present.map(name => [name, 'export const member = 1;'])) })
    const proof = fixture.destination(0)
    const selected = present.map(name => 'src/' + name).sort()
    expect(proof.selectedTargetUpperBound).toEqual(selected)
    const alternative = proof.alternatives[0]!
    expect(alternative.qualification).toBe('complete')
    expect(alternative.physicalEntries.map(entry => [entry.path, entry.state])).toEqual(
      family.map(name => [name, selected.includes(name) ? 'file' : 'absent']))
    expect(alternative.selectedSourceWitnesses.map(entry => entry.path)).toEqual(selected)
    expect(alternative.resolutionPremiseRefs.filter(ref => ref.role === 'candidate').map(ref => ref.path)).toEqual(family)
    expect(fixture.query(0)).not.toHaveProperty('destinationDomainProof')
  })

  it('keeps an outside-selection competitor open and a separate selected witness usable', async () => {
    const fixture = await indexed(() => 'declare const choice: boolean; import(choice ? "./peer.js" : "../outside.js");',
      { ...nodeNext, 'peer.ts': 'export {};', '../outside.jsx': 'export {};' })
    expect(fixture.destination(0)).toMatchObject({ selectedTargetUpperBound: null, alternatives: [
      { selectedTargetUpperBound: ['src/peer.ts'], selectedSourceWitnesses: [{ path: 'src/peer.ts' }] },
      { selectedTargetUpperBound: null, selectedSourceWitnesses: [], physicalEntries: expect.arrayContaining([
        expect.objectContaining({ path: 'outside.jsx', state: 'file', selectedInventoryRelation: 'outside-selection' }),
      ]) },
    ] })
  })

  it.each([
    ['declaration competitor', './peer.js', { 'peer.d.ts': 'export {};', 'peer.ts': 'export {};' }],
    ['extensionless NodeNext', './peer', { 'peer.ts': 'export {};' }],
    ['CommonJS origin', './peer.js', { '../package.json': '{"type":"commonjs"}', 'peer.ts': 'export {};' }],
    ['cross-package scope', './other/peer.js', { 'other/package.json': '{"type":"module"}', 'other/peer.ts': 'export {};' }],
    ['directory candidate', './peer.js', { 'peer.js/index.ts': 'export {};' }],
    ['escaping operand', '../../peer.js', {}],
    ['invalid configuration', './peer.js', { '../tsconfig.json': '{', 'peer.ts': 'export {};' }],
  ] as Array<[string, string, Record<string, string>]>)('leaves %s open', async (_label, specifier, files) => {
    const fixture = await indexed(() => `import(${JSON.stringify(specifier)});`, { ...nodeNext, ...files })
    expect(fixture.destination(0)).toMatchObject({ selectedTargetUpperBound: null,
      alternatives: [{ qualification: 'unsupported', selectedSourceWitnesses: [] }] })
  })

  it('qualifies a Bundler explicit family and a dotted stem under their respective rules', async () => {
    const fixture = await indexed(() => 'import("./peer.js"); import("./foo.server");', {
      '../tsconfig.json': '{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler"}}',
      'peer.ts': 'export {};', 'foo.server.ts': 'export {};',
    })
    expect(fixture.destination(0).alternatives[0]!.physicalEntries.map(entry => entry.path)).toEqual(jsFamily)
    expect(fixture.destination(1).selectedTargetUpperBound).toEqual(['src/foo.server.ts'])
  })

  it('rejects mutated candidate families, missing guards and stale NodeNext qualification', async () => {
    const fixture = await indexed(() => 'import("./peer.js");', { ...nodeNext, 'peer.ts': 'export {};' })
    const file = fixture.audit.files.find(entry => entry.path === fixture.path)!
    const fact = file.facts.find(entry => entry.id === fixture.expressions[0]!.id)!
    const proof = fixture.destination(0)
    const validate = (value: typeof proof) => validateDestinationDomainProof(value, fixture.audit, file, fact)
    for (const alter of [
      (copy: typeof proof) => { copy.originFile = 'src/peer.ts' },
      (copy: typeof proof) => { copy.snapshotId = 'a'.repeat(64) },
      (copy: typeof proof) => { copy.selectionFingerprint = 'a'.repeat(64) },
      (copy: typeof proof) => {
        const alt = copy.alternatives[0]!
        alt.physicalEntries[1]!.path = 'src/peer.mjs'
        alt.resolutionPremiseRefs.find(ref => ref.role === 'candidate' && ref.path === 'src/peer.jsx')!.path = 'src/peer.mjs'
      },
      (copy: typeof proof) => {
        const alt = copy.alternatives[0]!
        alt.physicalEntries.splice(1, 1)
        alt.resolutionPremiseRefs = alt.resolutionPremiseRefs.filter(ref => ref.path !== 'src/peer.jsx')
      },
      (copy: typeof proof) => {
        const alt = copy.alternatives[0]!
        alt.resolutionPremiseRefs = alt.resolutionPremiseRefs.filter(ref => ref.path !== 'src/peer.d.ts')
      },
    ]) {
      const copy = structuredClone(proof)
      alter(copy)
      expect(() => validate(copy)).toThrow(/INVALID_SOURCE_AUDIT_EVIDENCE/)
    }
    writeFileSync(join(fixture.root, 'src/peer.jsx'), 'export {};')
    expect(() => validate(proof)).toThrow(/INVALID_SOURCE_AUDIT_EVIDENCE/)
    expect(fixture.destination(0).selectedTargetUpperBound).toBeNull()
    rmSync(join(fixture.root, 'src/peer.jsx'))
    for (const [name, changed] of [
      ['tsconfig.json', '{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler"}}'],
      ['package.json', '{"type":"commonjs"}'],
    ] as const) {
      const target = join(fixture.root, name)
      writeFileSync(target, changed)
      expect(() => validate(proof)).toThrow(/INVALID_SOURCE_AUDIT_EVIDENCE/)
      writeFileSync(target, nodeNext[`../${name}`])
    }
  })

  it('negotiates finite destination witnesses and models source-relative file URLs', async () => {
    const fixture = await indexed(() => [
      'declare const choose: boolean;',
      'void import(choose ? "./peer.mjs" : "./other.mjs");',
      'void import(new URL("./peer.mjs", import.meta.url).href);',
    ].join('\n'), { 'peer.mjs': '', 'other.mjs': '' })
    const query = (index: number) => {
      const result = runCli(['lookup', '--index', fixture.out, '--audit-import-domain', fixture.expressions[index]!.id,
        '--destination-domain-proof', '--json'])
      expect(result.status, result.stderr).toBe(0)
      return JSON.parse(result.stdout).destinationDomainProof
    }
    expect(query(0)).toMatchObject({ operandCompleteness: 'complete',
      selectedTargetUpperBound: ['src/other.mjs', 'src/peer.mjs'] })
    expect(query(1)).toMatchObject({ operandCompleteness: 'modeled', selectedTargetUpperBound: null,
      alternatives: [{ valueKind: 'file-url', selectedSourceWitnesses: [{ path: 'src/peer.mjs' }] }] })
  })

  it('qualifies the canonical fixture identity while withholding aliased and escaping destinations', async () => {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'kit-domain-alias-')))
    roots.push(scratch)
    const physical = join(scratch, 'physical')
    const alias = join(scratch, 'alias')
    const outside = join(scratch, 'outside')
    mkdirSync(physical)
    mkdirSync(outside)
    writeFileSync(join(outside, 'peer.mjs'), '')
    const linkKind = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(physical, alias, linkKind)
    const fixture = await indexed(root => {
      expect(dirname(root)).toBe(physical)
      symlinkSync(outside, join(root, 'src/escape'), linkKind)
      const unqualified = pathToFileURL(join(alias, basename(root), 'src/peer.mjs')).href
      return [
        'import(new URL("./peer.mjs", import.meta.url).href);',
        'import(' + JSON.stringify(unqualified) + ');',
        'import(new URL("./escape/peer.mjs", import.meta.url).href);',
      ].join('\n')
    }, { 'peer.mjs': '' }, 'origin.ts', alias)

    expect(fixture.destination(0)).toMatchObject({
      operandCompleteness: 'modeled', selectedTargetUpperBound: null,
      alternatives: [{ selectedSourceWitnesses: [{ path: 'src/peer.mjs' }] }],
    })
    for (const index of [1, 2]) {
      const proof = fixture.destination(index)
      expect(proof.selectedTargetUpperBound).toBeNull()
      expect(proof.reasonCodes).toContain('PATH_IDENTITY_UNCERTAIN')
      expect(proof.alternatives.flatMap(alternative => alternative.selectedSourceWitnesses)).toEqual([])
    }
  })

  it('qualifies literal, dotted, configured, resource and installed destinations independently', async () => {
    const fixture = await indexed(() => [
      'declare const choose: boolean, dynamic: string;',
      'const target = "./peer.mjs";',
      'import("./peer.mjs");',
      'import(target);',
      'import(`./peer.${"table"}`);',
      'import("@" + "/alias");',
      'import(choose ? target : "remote");',
      'import(choose ? target : "./style.css");',
      'import(choose ? target : "./missing.mjs");',
      'import(choose ? target : "https://example.test/m.js");',
      'import(choose ? target : dynamic);',
      'import(choose ? "remote" : "./data.json");',
      'import(choose ? "./missing.mjs" : "../outside.mjs");',
      'import(choose ? "missing-package" : "data:text/javascript,0");',
      'import(dynamic);',
    ].join('\n'), {
      'peer.mjs': '', 'peer.table.ts': '', 'alias.ts': '', 'style.css': 'a{}', 'data.json': '{}', '../outside.mjs': '',
      '../tsconfig.json': JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', paths: {
        '@/*': ['./src/first/*', './src/*'],
      } } }),
      '../package.json': JSON.stringify({ type: 'module', dependencies: { remote: '^1.0.0' } }),
      '../node_modules/remote/package.json': JSON.stringify({
        name: 'remote', version: '1.0.0', exports: { import: { types: './index.d.ts', default: './index.js' } },
      }),
      '../node_modules/remote/index.js': 'export {}',
      '../node_modules/remote/index.d.ts': 'export {}',
    })
    for (const [index, expected] of [
      [0, ['src/peer.mjs']], [1, ['src/peer.mjs']], [2, ['src/peer.table.ts']], [3, null],
      [4, ['src/peer.mjs']], [5, ['src/peer.mjs']], [6, ['src/peer.mjs']], [9, []], [10, null],
    ] as const) {
      const proof = fixture.destination(index)
      expect(proof.selectedTargetUpperBound, JSON.stringify(proof.alternatives)).toEqual(expected)
    }
    expect(fixture.query(0)).not.toHaveProperty('destinationDomainProof')
    expect(fixture.destination(3).alternatives[0]).toMatchObject({
      qualification: 'partial', selectedSourceWitnesses: [{ path: 'src/alias.ts' }], reasonCodes: ['INCOMPLETE_REFERENCE_PROFILE'],
    })
    expect(fixture.destination(4).alternatives[1]).toMatchObject({
      destinationKind: 'package', routeEvidence: { kind: 'package', packageName: 'remote', routeCompleteness: 'complete' },
      physicalEntries: [{ state: 'file', entryKind: 'declaration' }, { state: 'file', entryKind: 'value' }],
      selectedTargetUpperBound: [],
    })
    expect(fixture.destination(5).alternatives[1]).toMatchObject({
      destinationKind: 'resource', routeEvidence: { kind: 'resource', physicalState: 'present', loaderSemantics: 'not-established' },
      physicalEntries: [{ state: 'file', entryKind: 'css' }], selectedTargetUpperBound: [],
    })
    expect(fixture.destination(6).alternatives[1]?.physicalEntries.every(entry => entry.state === 'absent')).toBe(true)
    expect(fixture.destination(10).alternatives[1]?.physicalEntries).toContainEqual(expect.objectContaining({
      path: 'outside.mjs', state: 'file', selectedInventoryRelation: 'outside-selection',
    }))
    for (const index of [7, 8]) expect(fixture.destination(index)).toMatchObject({
      selectedTargetUpperBound: null, alternatives: [
        { selectedSourceWitnesses: [{ path: 'src/peer.mjs' }] },
        ...(index === 7 ? [{ qualification: 'unsupported', selectedTargetUpperBound: null }] : []),
      ],
    })
    expect(fixture.destination(8).operandCompleteness).toBe('incomplete')
    expect(fixture.destination(11)).toMatchObject({ operandCompleteness: 'complete', selectedTargetUpperBound: null })
    expect(fixture.destination(12)).toMatchObject({ operandCompleteness: 'incomplete', alternatives: [] })

    writeFileSync(join(fixture.root, 'src/peer.mjs'), 'export const changed = true')
    expect(fixture.destination(4)).toMatchObject({ selectedTargetUpperBound: null, alternatives: [
      { selectedSourceWitnesses: [] }, { selectedTargetUpperBound: [] },
    ] })
    writeFileSync(join(fixture.root, 'src/peer.mjs'), '')
    writeFileSync(join(fixture.root, 'node_modules/remote/package.json'), '{"name":"remote","version":"2.0.0"}')
    expect(fixture.destination(4)).toMatchObject({ selectedTargetUpperBound: null, alternatives: [
      { selectedTargetUpperBound: ['src/peer.mjs'] }, { selectedTargetUpperBound: null },
    ] })
    mkdirSync(join(fixture.root, 'src/first'))
    writeFileSync(join(fixture.root, 'src/first/alias.ts'), 'export {}')
    expect(fixture.destination(3)).toMatchObject({ selectedTargetUpperBound: null, alternatives: [{ selectedSourceWitnesses: [] }] })
    writeFileSync(join(fixture.root, 'tsconfig.json'), '{"compilerOptions":{"paths":{"@/*":["./elsewhere/*"]}}}')
    expect(fixture.destination(3).selectedTargetUpperBound).toBeNull()
    writeFileSync(join(fixture.root, 'src/style.css'), 'b{}')
    expect(fixture.destination(5).alternatives[1]?.physicalEntries[0]?.contentSha256).toBe(createHash('sha256').update('b{}').digest('hex'))
    rmSync(join(fixture.root, 'src/style.css'))
    expect(fixture.destination(5).alternatives[1]).toMatchObject({ selectedTargetUpperBound: null,
      routeEvidence: { physicalState: 'indeterminate', reasonCodes: ['RECORDED_TARGET_CONFLICT'] },
      physicalEntries: [{ state: 'absent', contentSha256: null, sizeBytes: null }],
    })
    writeFileSync(join(fixture.root, fixture.path), '// changed')
    expect(() => fixture.destination(5)).toThrow(/STALE_SOURCE_EVIDENCE/)
  })

  it('models qualified renamed Node bindings, intermediates and actual host path semantics', async () => {
    const fixture = await indexed(root => [
      'import * as p from "node:path";',
      'import {resolve as anchored} from "node:path";',
      'import {pathToFileURL as toUrl, fileURLToPath as toPath, URL as NodeURL} from "node:url";',
      `const base = ${JSON.stringify(join(realpathSync.native(root), 'src'))};`,
      'const physical = p.join(base, "peer.mjs");',
      'const url = toUrl(physical);',
      'import(url.href);',
      'import(toUrl(anchored(base, "peer.mjs")).href);',
      'import(toPath(url));',
      'import(p.join(".", "peer.mjs"));',
      'import(anchored("src", "peer.mjs"));',
      'import(p.join(process.cwd(), "peer.mjs"));',
      'import(new URL("../../escape.mjs", import.meta.url).href);',
      'import(new URL("file://remote/peer.mjs", import.meta.url).href);',
      'import(new NodeURL("./peer.mjs", import.meta.url).href);',
      'import(toUrl(toPath(url)).href);',
      `import(${JSON.stringify(pathToFileURL(join(realpathSync.native(root), 'src/peer.mjs')).href)});`,
      `import(${JSON.stringify(pathToFileURL(join(realpathSync.native(root), 'src/style.css')).href)});`,
      'import("file://remote/peer.mjs");',
      'declare const choose: boolean; import(choose ? "./peer.mjs" : new NodeURL("./other.mjs", import.meta.url).href);',
    ].join('\n'), { 'peer.mjs': '', 'other.mjs': '', 'style.css': 'a{}' })
    for (const index of [0, 1, 8, 9]) {
      const proof = fixture.destination(index)
      expect(proof, JSON.stringify(proof.reasonCodes)).toMatchObject({
      evaluationProfile: 'bounded-static-path', operandCompleteness: 'modeled', selectedTargetUpperBound: null,
      alternatives: [{ value: pathToFileURL(join(realpathSync.native(fixture.root), 'src/peer.mjs')).href,
        qualification: 'partial', selectedTargetUpperBound: null, selectedSourceWitnesses: [{ path: 'src/peer.mjs' }] }],
      })
    }
    expect(fixture.destination(2)).toMatchObject({
      resolutionPlatform: process.platform === 'win32' ? 'win32' : 'posix',
      operandCompleteness: 'modeled', selectedTargetUpperBound: null, alternatives: [{
        valueKind: 'physical-path', selectedSourceWitnesses: [], physicalEntries: [{ path: 'src/peer.mjs', state: 'file' }],
        reasonCodes: ['STATIC_MODEL_ONLY', 'UNSUPPORTED_RUNTIME_SPECIFIER'],
      }],
    })
    expect(fixture.destination(3)).toMatchObject({ operandCompleteness: 'modeled',
      alternatives: [{ value: 'peer.mjs', qualification: 'unsupported', physicalEntries: [] }],
    })
    for (const index of [4, 5, 6, 7]) expect(fixture.destination(index)).toMatchObject({
      operandCompleteness: 'incomplete', alternatives: [], selectedTargetUpperBound: null,
    })
    expect(fixture.destination(10)).toMatchObject({ operandCompleteness: 'complete', selectedTargetUpperBound: ['src/peer.mjs'] })
    expect(fixture.destination(11)).toMatchObject({ operandCompleteness: 'complete', selectedTargetUpperBound: [],
      alternatives: [{ destinationKind: 'resource', routeEvidence: { physicalState: 'present' } }],
    })
    expect(fixture.destination(12)).toMatchObject({ operandCompleteness: 'complete', selectedTargetUpperBound: null,
      alternatives: [{ valueKind: 'file-url', qualification: 'unsupported' }],
    })
    expect(fixture.destination(13)).toMatchObject({
      evaluationProfile: 'mixed', operandCompleteness: 'modeled', selectedTargetUpperBound: null,
      alternatives: [
        { selectedTargetUpperBound: ['src/peer.mjs'] },
        { selectedTargetUpperBound: null, selectedSourceWitnesses: [{ path: 'src/other.mjs' }] },
      ],
    })
  })

  it('retains a qualified Node built-in value route without creating a physical built-in entry', async () => {
    const fixture = await indexed(() => 'const value = "node:path"; import(value);', {
      '../package.json': '{"type":"module"}',
      '../tsconfig.json': '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext"}}',
    })
    expect(fixture.destination(0)).toMatchObject({
      selectedTargetUpperBound: null, alternatives: [{ destinationKind: 'builtin', qualification: 'partial',
        physicalEntries: [], routeEvidence: { routes: [
          { role: 'compiler', status: 'indeterminate' },
          { role: 'value', status: 'qualified', entryKind: 'builtin', builtinSpecifier: 'node:path' },
        ] },
      }],
    })
  })

  it('rechecks alternatives independently when a candidate changes during one query', async () => {
    const fixture = await indexed(() => 'declare const choose: boolean; import(choose ? "./peer.mjs" : "./other.mjs")',
      { 'peer.mjs': '', 'other.mjs': '' })
    const recheck = ReferencePremises.prototype.recheck
    let changed = false
    const hook = vi.spyOn(ReferencePremises.prototype, 'recheck').mockImplementation(function (this: ReferencePremises) {
      const refs = recheck.call(this)
      if (!changed && refs.some(ref => ref.role === 'candidate' && ref.path === 'src/other.mjs' && ref.state === 'file')) {
        changed = true
        writeFileSync(join(fixture.root, 'src/peer.mjs'), 'export const changed = 1\n')
      }
      return refs
    })
    try {
      expect(fixture.destination(0)).toMatchObject({ selectedTargetUpperBound: null, alternatives: [
        { selectedSourceWitnesses: [], selectedTargetUpperBound: null, reasonCodes: ['REFERENCE_PREMISE_CHANGED'] },
        { selectedSourceWitnesses: [{ path: 'src/other.mjs' }], selectedTargetUpperBound: ['src/other.mjs'] },
      ] })
    } finally {
      hook.mockRestore()
    }
  })

  it('rejects model lookalikes, escapes, dynamic scope, unsafe paths and an overflowing domain', async () => {
    const fixture = await indexed(root => [
      'import * as p from "node:path";',
      'const URL = class {}; const join = (...args: string[]) => "";',
      `const base = ${JSON.stringify(join(realpathSync.native(root), 'src'))};`,
      'const escaped = p;',
      'import(p.join(base, "peer.mjs"));',
      'import(join(base, "peer.mjs"));',
      'import(new URL("./peer.mjs", import.meta.url).href);',
      'import("./dir/peer.mjs");',
      'declare const dynamic: boolean;',
      'import(' + Array.from({ length: 7 }, (_, i) => `(dynamic ? "a${i}" : "b${i}")`).join(' + ') + ');',
    ].join('\n'), { 'peer.mjs': '', 'dir/peer.mjs': '' })
    const dir = join(fixture.root, 'src/dir')
    renameSync(dir, join(fixture.root, 'src/moved'))
    symlinkSync(join(fixture.root, 'src/moved'), dir, process.platform === 'win32' ? 'junction' : 'dir')
    for (const index of [0, 1, 2, 4]) expect(fixture.destination(index)).toMatchObject({
      operandCompleteness: 'incomplete', selectedTargetUpperBound: null, alternatives: [],
    })
    expect(fixture.destination(3)).toMatchObject({ operandCompleteness: 'complete',
      selectedTargetUpperBound: null, alternatives: [{ qualification: 'unsupported', selectedSourceWitnesses: [] }],
    })
    expect(fixture.destination(4).reasonCodes).toEqual(['DOMAIN_LIMIT_EXCEEDED'])
    const dynamicScope = await indexed(() => 'eval("anything"); const target = "./peer.mjs"; import(target);', { 'peer.mjs': '' })
    expect(dynamicScope.destination(0)).toMatchObject({ operandCompleteness: 'incomplete', reasonCodes: ['UNQUALIFIED_BINDING'] })
  })

  it('rejects contradictory destination identities, premises, witnesses and bounds', async () => {
    const fixture = await indexed(() => 'declare const choose: boolean; import(choose ? "./peer.mjs" : "./missing.mjs")',
      { 'peer.mjs': '' })
    const file = fixture.audit.files.find(item => item.path === fixture.path)!
    const fact = file.facts.find(item => item.id === fixture.expressions[0]!.id)!
    const proof = fixture.destination(0)
    for (const alter of [
      (copy: typeof proof) => { copy.importExpressionFactId = 'fabricated' },
      (copy: typeof proof) => { copy.operandSpan.endColumn++ },
      (copy: typeof proof) => { copy.alternatives[1]!.value = copy.alternatives[0]!.value },
      (copy: typeof proof) => { copy.alternatives[0]!.premiseIndexes.push(256) },
      (copy: typeof proof) => { copy.alternatives[0]!.selectedSourceWitnesses[0]!.path = 'src/origin.ts' },
      (copy: typeof proof) => { copy.selectedTargetUpperBound = [] },
      (copy: typeof proof) => { copy.alternatives[1]!.selectedTargetUpperBound = null },
    ]) {
      const copy = structuredClone(proof)
      alter(copy)
      expect(() => validateDestinationDomainProof(copy, fixture.audit, file, fact)).toThrow(/INVALID_SOURCE_AUDIT_EVIDENCE/)
    }
    const partialInventory = structuredClone(fixture.audit)
    partialInventory.coverage.inventoryComplete = false
    const result = resolveAuditImportDomainFromArtifact(partialInventory, fact.id, undefined, true)
    expect(result.destinationDomainProof).toMatchObject({ selectedTargetUpperBound: null,
      reasonCodes: expect.arrayContaining(['INCOMPLETE_SELECTION']),
      alternatives: [{ selectedTargetUpperBound: null, selectedSourceWitnesses: [{ path: 'src/peer.mjs' }] },
        { selectedTargetUpperBound: null, selectedSourceWitnesses: [] }],
    })
  })

  it('qualifies an immutable computed singleton with its exact expression and premise identities', async () => {
    const origin = 'export {}\nconst stem = "./peer"\nvoid import(stem + ".mjs")\n'
    const target = 'throw new Error("selected source must not execute")\r\n'
    const fixture = await indexed(() => origin, { 'peer.mjs': target })
    const fact = fixture.expressions[0]!
    expect(fact).toMatchObject({ kind: 'dynamic-import-expression', operandForm: 'computed' })
    expect(fact).not.toHaveProperty('literalImportFactId')
    expect(fixture.page.facts.filter(entry => entry.kind === 'import')).toEqual([])
    const proof = fixture.query(0)
    const targetSha = createHash('sha256').update(target).digest('hex')
    const originSha = createHash('sha256').update(origin).digest('hex')
    const absent = (role: string, path: string) => ({ role, path, state: 'absent', contentSha256: null })
    expect(proof).toMatchObject({
      outcome: 'finite', domainComplete: true, qualifiedPositiveWitnesses: [], disjointProof: null,
      operandAlternatives: [{ alternativeIndex: 0, specifier: './peer.mjs', premiseIndexes: [0, 1],
        resolution: { status: 'present', candidateEnumerationComplete: true, candidatePaths: ['src/peer.mjs', 'src/peer.mts'] } }],
      premiseRefs: [
        { type: 'source-span', filePath: fixture.path, contentSha256: originSha, role: 'operand',
          span: { path: fixture.path, startLine: 3, startColumn: 12, endLine: 3, endColumn: 25 } },
        { type: 'source-span', filePath: fixture.path, contentSha256: originSha, role: 'binding',
          span: { path: fixture.path, startLine: 2, startColumn: 6, endLine: 2, endColumn: 21 } },
      ],
    })
    expect('expressionReferenceProof' in proof && proof.expressionReferenceProof).toEqual({
      schemaVersion: '1.0.0', profile: 'js-ts-computed-exact-source-reference-v1', expressionFactId: fact.id,
      alternativeIndex: 0, specifier: './peer.mjs', targetPath: 'src/peer.mjs', targetContentSha256: targetSha,
      premiseIndexes: [0, 1],
      resolutionPremiseRefs: [
        { role: 'candidate', path: 'src/peer.mjs', state: 'file', contentSha256: targetSha },
        absent('candidate', 'src/peer.mts'),
        ...['jsconfig.json', 'src/jsconfig.json', 'src/tsconfig.json', 'tsconfig.json'].map(path => absent('config', path)),
        absent('path', 'src/peer.d.mts'),
      ],
    })
    expect(JSON.stringify(fixture.query(0))).toBe(JSON.stringify(proof))

    for (const key of ['span', 'operandSpan'] as const) {
      const altered = structuredClone(fixture.audit)
      const alteredFact = altered.files.find(file => file.path === fixture.path)!.facts.find(entry => entry.id === fact.id)!
      alteredFact[key]!.startColumn!++
      expect(() => resolveAuditImportDomainFromArtifact(altered, fact.id)).toThrow(/Recorded call and operand/)
    }
    writeFileSync(join(fixture.root, fixture.path), origin + '// changed')
    expect(() => fixture.query(0)).toThrow(/STALE_SOURCE_EVIDENCE/)
  })

  it('keeps finite bounds independent of singleton, exact spelling and default-configuration qualification', async () => {
    const fixture = await indexed(root => [
      'const spec = "./"; declare const choose: boolean;',
      'void import(spec + (choose ? "peer.mjs" : "other.mjs"));',
      'void import(spec + "amb.js");',
      'void import(spec + "sub.mjs");',
      'void import(spec + "dir");',
      'void import("@" + "/peer");',
      ...['./p%65er.mjs', './peer.mjs?q', './peer.mjs#tag', pathToFileURL(join(root, 'src/peer.mjs')).href, '/absolute.mjs']
        .map(value => 'void import("" + ' + JSON.stringify(value) + ');'),
      'void import(spec + "peer.mjs");',
    ].join('\n'), {
      'peer.mjs': '', 'other.mjs': '', 'amb.js': '', 'amb.ts': '', 'sub.mts': '', 'dir/index.ts': '',
    })
    for (const [i, proof] of fixture.expressions.map((_fact, index) => [index, fixture.query(index)] as const)) {
      expect(proof).toMatchObject({ outcome: 'finite', domainComplete: true, qualifiedPositiveWitnesses: [] })
      if (i < 10) expect(proof).not.toHaveProperty('expressionReferenceProof')
      else expect(proof).toHaveProperty('expressionReferenceProof')
    }
    expect(fixture.query(0).operandAlternatives).toHaveLength(2)
    expect(fixture.query(1).operandAlternatives[0]?.resolution).toMatchObject({
      candidateEnumerationComplete: true, candidatePaths: ['src/amb.js', 'src/amb.ts', 'src/amb.tsx'],
    })
    writeFileSync(join(fixture.root, 'src', 'tsconfig.json'), '{"compilerOptions":{"paths":{"@/*":["./*"]}}}')
    for (const query of [4, 10]) expect(fixture.query(query)).not.toHaveProperty('expressionReferenceProof')
    expect(fixture.query(10).operandAlternatives[0]?.resolution.candidateEnumerationComplete).toBe(false)
    writeFileSync(join(fixture.root, 'src', 'tsconfig.json'), '{"compilerOptions":{"moduleSuffixes":[".custom",""]}}')
    expect(fixture.query(10)).not.toHaveProperty('expressionReferenceProof')
  })

  it('rechecks candidate state and keeps legacy completeness when a declaration premise blocks the new witness', async () => {
    const fixture = await indexed(() => 'void import("./" + "peer.mjs")', { 'peer.mjs': '' })
    expect(fixture.query(0)).toHaveProperty('expressionReferenceProof')
    const blocker = join(fixture.root, 'src/peer.d.mts')
    writeFileSync(blocker, 'export {}')
    expect(fixture.query(0)).not.toHaveProperty('expressionReferenceProof')
    expect(fixture.query(0).operandAlternatives[0]?.resolution.candidateEnumerationComplete).toBe(true)
    rmSync(blocker)
    const competitor = join(fixture.root, 'src/peer.mts')
    writeFileSync(competitor, 'export {}')
    expect(fixture.query(0)).not.toHaveProperty('expressionReferenceProof')
    expect(fixture.query(0).operandAlternatives[0]?.resolution.candidateEnumerationComplete).toBe(false)
    rmSync(competitor)
    writeFileSync(join(fixture.root, 'src/peer.mjs'), 'export {}')
    expect(() => fixture.query(0)).toThrow(/STALE_SOURCE_EVIDENCE/)
  })

  it('rejects a replaced path identity even when the selected bytes still match', async () => {
    const fixture = await indexed(() => 'void import("./dir/" + "peer.mjs")', { 'dir/peer.mjs': 'export {}' })
    expect(fixture.query(0)).toHaveProperty('expressionReferenceProof')
    const previous = join(fixture.root, 'src/dir')
    const moved = join(fixture.root, 'src/moved')
    renameSync(previous, moved)
    symlinkSync(moved, previous, process.platform === 'win32' ? 'junction' : 'dir')
    expect(fixture.query(0)).toMatchObject({ outcome: 'finite', domainComplete: true })
    expect(fixture.query(0)).not.toHaveProperty('expressionReferenceProof')
  })

  it('omits only the extension when the complete response would exceed 1 MiB', async () => {
    const fixture = await indexed(() => 'void import("./" + "peer.mjs")', { 'peer.mjs': 'export {}' })
    const proof = fixture.query(0)
    if (!('expressionReferenceProof' in proof) || !proof.expressionReferenceProof) {
      throw new Error('Missing native control extension')
    }
    const { expressionReferenceProof, ...parent } = proof
    expect(parent).toMatchObject({ outcome: 'finite', domainComplete: true, operandAlternatives: [
      { resolution: { status: 'present', candidateEnumerationComplete: true } },
    ] })
    expect(expressionReferenceProof).toMatchObject({ targetPath: 'src/peer.mjs' })

    // Supply synthetic resolution records to the serialization decision without
    // creating their paths on disk. Keep each path below the individual path budget.
    const resolutionPremiseRefs = Array.from({ length: 300 }, (_, i) => ({
      role: 'config' as const, state: 'absent' as const, contentSha256: null, path: `missing-${i}/tsconfig.json`,
    }))
    const extension = { ...expressionReferenceProof, resolutionPremiseRefs }
    const wireBytes = () => Buffer.byteLength(JSON.stringify({ ...parent, expressionReferenceProof: extension }), 'utf8')
    const limit = 1024 * 1024
    let remaining = limit - wireBytes()
    for (const premise of resolutionPremiseRefs) {
      if (remaining === 0) break
      const bytes = Math.min(remaining, 3600)
      const segments = Math.floor(bytes / 181)
      const suffixBytes = bytes % 181
      premise.path = ('界'.repeat(60) + '/').repeat(segments) +
        'x'.repeat(suffixBytes) + premise.path
      remaining -= bytes
    }
    const last = resolutionPremiseRefs.at(-1)!
    expect(wireBytes()).toBe(limit)
    expect(appendComputedReferenceWithinBudget(parent, extension)).toEqual({ ...parent, expressionReferenceProof: extension })

    last.path += 'x'
    expect(wireBytes()).toBe(limit + 1)
    expect(appendComputedReferenceWithinBudget(parent, extension)).toBe(parent)
    expect(parent).not.toHaveProperty('expressionReferenceProof')
  })

  it('preserves ordinary facts and records one typed expression per call with exact operands', async () => {
    const fixture = await indexed(() => [
      'export {}; const peer = "./peer.ts";', 'import(peer);', 'import("./peer");',
      'import("./" + "peer");', 'import(globalThis.target);',
    ].join('\n'), { 'peer.ts': 'throw new Error("target must not execute");' })
    expect(fixture.page).toMatchObject({ schemaVersion: '1.2.0', file: { capabilities: { imports: 'partial', 'dynamic-import-expressions': 'complete' } } })
    expect(fixture.expressions.map(fact => fact.operandForm)).toEqual(['qualified-string-binding', 'string-literal', 'computed', 'computed'])
    expect(fixture.expressions[0]).toMatchObject({ operandSpan: { path: fixture.path, startLine: 2, startColumn: 7, endLine: 2, endColumn: 11 } })
    expect(fixture.expressions[0]!.literalImportFactId).toBeTruthy()
    expect(fixture.expressions[1]!.literalImportFactId).toBeTruthy()
    for (const fact of fixture.expressions) expect(fact).not.toHaveProperty('sourceSpecifier')
    expect(fixture.query(0)).toMatchObject({
      outcome: 'finite', domainComplete: true,
      qualifiedPositiveWitnesses: [{ targetPath: 'src/peer.ts', targetProof: { status: 'present' } }],
    })
    expect(fixture.query(0)).not.toHaveProperty('expressionReferenceProof')
    expect(fixture.query(2)).toMatchObject({ outcome: 'finite', qualifiedPositiveWitnesses: [] })
    expect(fixture.query(3)).toMatchObject({ outcome: 'indeterminate', domainComplete: false, disjointProof: null })
    const bad = structuredClone(fixture.audit)
    bad.files.find(file => file.path === fixture.path)!.facts.find(fact => fact.kind === 'dynamic-import-expression')!.literalImportFactId = 'wrong'
    expect(() => validateSourceAuditEvidence(bad)).toThrow(/linkage/)
    expect(runCli(['lookup', '--index', fixture.out, '--audit-import-domain', fixture.expressions[0]!.id, '--page', '0', '--json']).status).not.toBe(0)
    writeFileSync(join(fixture.root, fixture.path), 'import("./changed")')
    expect(() => fixture.query(0)).toThrow(/STALE_SOURCE_EVIDENCE/)
  }, 60_000)


  it('binds decoded URL operands to the same selected source across both selectors', async () => {
    const operands = ['./pe\ter.mjs', './pe\ner.mjs', './pe\rer.mjs', './p%65er.mjs',
      './unused/%2e%2e/peer.mjs', './peer.mjs?one', './peer.mjs#two', './other.mjs']
    const fixture = await indexed(root => {
      operands.push(pathToFileURL(join(root, 'src', 'peer.mjs')).href + '?absolute')
      return [...operands, './missing.mjs'].map(value => 'void import(' + JSON.stringify(value) + ');').join('\n')
    }, {
      'peer.mjs': 'throw new Error("target must not execute");',
      'other.mjs': 'throw new Error("other must not execute");',
    })
    const parent = pathToFileURL(join(fixture.root, fixture.path)).href
    const oracle = spawnSync(process.execPath, [
      '--experimental-import-meta-resolve', '--input-type=module', '-e',
      'const [base, ...values] = process.argv.slice(1); console.log(JSON.stringify(values.map(value => import.meta.resolve(value, base))));',
      '--', parent, ...operands, './missing.mjs',
    ], { encoding: 'utf8', windowsHide: true })
    expect(oracle.status, oracle.stderr).toBe(0)
    const urls: string[] = JSON.parse(oracle.stdout)
    expect(new Set(urls.slice(4, 7)).size).toBe(3)
    for (const [i, operand] of operands.entries()) {
      const target = operand === './other.mjs' ? 'src/other.mjs' : 'src/peer.mjs'
      const oracleFile = fileURLToPath(urls[i]!)
      expect(realpathSync(oracleFile)).toBe(realpathSync(join(fixture.root, target)))
      expect(statSync(oracleFile).isFile()).toBe(true)
      const fact = fixture.expressions[i]!
      const query = fixture.query(i)
      expect(query).toMatchObject({ outcome: 'finite', disjointProof: null, operandAlternatives: [{ specifier: operand }] })
      expect(query.qualifiedPositiveWitnesses.map(w => w.targetPath)).toEqual([target])
      expect(query).not.toHaveProperty('expressionReferenceProof')
      expect(resolveAuditImportTarget(fixture.out, fact.literalImportFactId!))
        .toMatchObject({ status: 'present', candidatePaths: [target], sourceSpecifier: operand })
      expect(fixture.query(i)).toEqual(query)
    }
    expect(existsSync(fileURLToPath(urls.at(-1)!))).toBe(false)
    expect(fixture.query(operands.length)).toMatchObject({ outcome: 'disjoint-selected-domain' })

    const legacy = join(fixture.root, 'legacy')
    await runIndexCommand({ root: fixture.root, src: ['src'], out: legacy })
    const page = getSourceAuditFilePage(readSourceAuditEvidence(legacy), fixture.path, 0)
    expect(page.schemaVersion).toBe('1.1.0')
    const encoded = page.facts.find(f => f.kind === 'import' && f.sourceSpecifier === './p%65er.mjs')!
    expect(resolveAuditImportTarget(legacy, encoded.id)).toMatchObject({
      status: 'indeterminate', reasonCode: 'UNSUPPORTED_SPECIFIER_SHAPE', candidatePaths: [],
    })
  })

  it('keeps source-extension candidates separate from exact ESM reference witnesses', async () => {
    // Freeze the expected ESM spelling and selected inventory independently of Kit.
    const cases = [
      { operand: './peer', candidate: 'peer.mjs', witness: null },
      { operand: './only-source.mjs', candidate: 'only-source.mts', witness: null },
      { operand: './peer.mjs', candidate: 'peer.mjs', witness: 'peer.mjs' },
      { operand: './pe%65r.mjs', candidate: 'peer.mjs', witness: 'peer.mjs' },
      { operand: './intermediate/%2e%2e/peer.mjs', candidate: 'peer.mjs', witness: 'peer.mjs' },
      { operand: './unambiguously-absent.mjs', candidate: null, witness: null },
    ]
    const fixture = await indexed(() => cases.map(({ operand }) =>
      'void import(' + JSON.stringify(operand) + ');').join('\n'), {
      'peer.mjs': 'throw new Error("target fixture must not execute");',
      'only-source.mts': 'export const source: number = 1;',
    }, 'origin.mjs')
    const parent = pathToFileURL(join(fixture.root, fixture.path)).href
    const oracle = spawnSync(process.execPath, [
      '--experimental-import-meta-resolve', '--input-type=module', '-e',
      'const [base, ...values] = process.argv.slice(1); console.log(JSON.stringify(values.map(value => import.meta.resolve(value, base))));',
      '--', parent, ...cases.map(({ operand }) => operand),
    ], { encoding: 'utf8', windowsHide: true })
    expect(oracle.status, oracle.stderr).toBe(0)
    const urls: string[] = JSON.parse(oracle.stdout)
    for (const [i, row] of cases.entries()) {
      const physical = fileURLToPath(urls[i]!)
      if (row.witness) {
        expect(statSync(physical).isFile()).toBe(true)
        expect(realpathSync(physical)).toBe(realpathSync(join(fixture.root, 'src', row.witness)))
      } else {
        expect(existsSync(physical)).toBe(false)
      }
      const fact = fixture.expressions[i]!
      const ordinary = resolveAuditImportTarget(fixture.out, fact.literalImportFactId!)
      expect(ordinary).toMatchObject({ sourceSpecifier: row.operand, status: row.candidate ? 'present' : 'proven-missing' })
      if (row.candidate) expect(ordinary.candidatePaths).toEqual(['src/' + row.candidate])
      const result = fixture.query(i)
      expect(result).toMatchObject({
        outcome: row.candidate ? 'finite' : 'disjoint-selected-domain',
        operandAlternatives: [{ specifier: row.operand }],
      })
      expect(result.qualifiedPositiveWitnesses.map(w => w.targetPath)).toEqual(row.witness ? ['src/' + row.witness] : [])
    }
  })

  it('keeps finite operands when a particular resolution cannot qualify the target domain', async () => {
    const fixture = await indexed(() => [
      'declare const choose: boolean;',
      'void import(choose ? "./present.mjs" : "./missing.mjs");',
      'void import(choose ? "./missing.mjs" : "file://%");',
      'void import("./nested%2fpeer.mjs");',
      'void import("./missing.mjs");',
      'void import("./nested");',
    ].join('\n'), { 'present.mjs': 'export {};'})
    mkdirSync(join(fixture.root, 'src/nested'))
    writeFileSync(join(fixture.root, 'src/nested/package.json'), '{"main":"../present.mjs"}')
    expect(fixture.query(0)).toMatchObject({
      outcome: 'finite', domainComplete: true, disjointProof: null, qualifiedPositiveWitnesses: [],
      operandAlternatives: [
        { resolution: { status: 'present', candidateEnumerationComplete: true } },
        { resolution: { status: 'proven-missing', candidateEnumerationComplete: true } },
      ],
    })
    expect(fixture.query(1)).toMatchObject({
      outcome: 'finite', domainComplete: true, disjointProof: null,
      operandAlternatives: [
        { resolution: { status: 'proven-missing' } },
        { resolution: { status: 'indeterminate', candidateEnumerationComplete: false, reasonCode: 'UNSUPPORTED_SPECIFIER_SHAPE' } },
      ],
    })
    expect(fixture.query(2)).toMatchObject({ outcome: 'finite', disjointProof: null, qualifiedPositiveWitnesses: [] })
    expect(fixture.query(4)).toMatchObject({ outcome: 'finite', disjointProof: null, qualifiedPositiveWitnesses: [] })
    const absent = fixture.expressions[3]!.literalImportFactId!
    expect(fixture.query(3)).toMatchObject({ outcome: 'disjoint-selected-domain' })
    const checkIncomplete = () => {
      expect(fixture.query(3)).toMatchObject({
        outcome: 'finite', domainComplete: true, disjointProof: null,
        operandAlternatives: [{ resolution: {
          status: 'indeterminate', candidateEnumerationComplete: false, reasonCode: 'INCOMPLETE_REFERENCE_PROFILE',
        } }],
      })
      expect(resolveAuditImportTarget(fixture.out, absent)).toMatchObject({
        status: 'indeterminate', reasonCode: 'INCOMPLETE_REFERENCE_PROFILE',
      })
    }
    vi.stubEnv('NODE_OPTIONS', '--conditions=audit')
    try { checkIncomplete() } finally { vi.unstubAllEnvs() }
    writeFileSync(join(fixture.root, 'tsconfig.json'), '{"compilerOptions":{"moduleSuffixes":[".custom",""]}}')
    checkIncomplete()
  })


  it('retains independent primitive alternatives, template literals and exclusions', async () => {
    const fixture = await indexed(() => [
      'declare const choose: boolean;',
      'const prefix = "./";',
      'import(`'+'${prefix}'+'${choose ? "peer" : "missing"}`);',
      'import(`./peer`);',
      'import("./" + "definitely-absent");',
    ].join('\n'), { 'peer.ts': 'export const x = 1;' })
    expect(fixture.query(0)).toMatchObject({
      outcome: 'finite', domainComplete: true, qualifiedPositiveWitnesses: [],
      operandAlternatives: [
        { alternativeIndex: 0, specifier: './peer', resolution: { status: 'present', candidateEnumerationComplete: true } },
        { alternativeIndex: 1, specifier: './missing', resolution: { status: 'proven-missing', candidateEnumerationComplete: true } },
      ],
    })
    expect(fixture.query(1)).toMatchObject({ outcome: 'finite', operandAlternatives: [{ specifier: './peer' }] })
    expect(fixture.query(2)).toMatchObject({ outcome: 'disjoint-selected-domain', disjointProof: { rule: 'fixed-normalized-path-v1' } })
    expect(fixture.query(2)).not.toHaveProperty('expressionReferenceProof')
  })

  it('refuses shadowing, reassignment, mutated builtins, unknown CWD and the website-style runtime operand', async () => {
    const fixture = await indexed(() => [
      'import path from "node:path";',
      'import { pathToFileURL } from "node:url";',
      'const temp = getRuntimeTemp();',
      'copySource(temp, "qpdf.mjs");',
      'import(pathToFileURL(path.join(temp, "qpdf.mjs")).href);',
      'const peer = "./peer";',
      'function shadow(peer: string) { return import(peer); }',
      'const assigned = "./peer";',
      'assigned = "./other";',
      'import(assigned);',
      'import(pathToFileURL("relative.ts").href);',
    ].join('\n'))
    expect(fixture.expressions).toHaveLength(4)
    expect(fixture.expressions[0]).toMatchObject({ operandForm: 'computed', operandSpan: { startLine: 5, startColumn: 7 } })
    for (const i of [0, 1, 2, 3]) {
      const proof = fixture.query(i)
      expect(proof).toMatchObject({
        outcome: 'indeterminate', domainComplete: false, qualifiedPositiveWitnesses: [], disjointProof: null,
      })
      expect(proof).not.toHaveProperty('expressionReferenceProof')
    }
    const mutated = await indexed(() => [
      'import path from "node:path";', 'path.join = runCustom;', 'import(path.join(".", "peer"));',
    ].join('\n'))
    expect(mutated.query(0)).toMatchObject({ outcome: 'indeterminate' })
  })

  const incompleteCall = {
    outcome: 'indeterminate', domainComplete: false, reasonCode: 'INCOMPLETE_REFERENCE_PROFILE',
    operandAlternatives: [], qualifiedPositiveWitnesses: [], disjointProof: null,
  }

  it.each([
    ['shared default exports', [
      "import path from 'node:path';",
      "import alias from 'node:path';",
      "alias.join = () => 'peer.mjs';",
      "void import('./' + path.join('missing.mjs'));",
    ]],
    ['node:path without visible mutation', [
      "import path from 'node:path';",
      "void import('./' + path.join('missing.mjs'));",
    ]],
    ['bare path with computed property mutation', [
      "import path from 'path';",
      "import alias from 'node:path';",
      "alias['jo' + 'in'] = () => 'peer.mjs';",
      "void import('./' + path.join('missing.mjs'));",
    ]],
    ['synchronized named export', [
      "import path, { join as buildPath } from 'node:path';",
      "import { syncBuiltinESMExports } from 'node:module';",
      "path.join = () => 'peer.mjs';",
      "syncBuiltinESMExports();",
      "void import('./' + buildPath('missing.mjs'));",
    ]],
    ['require alias', [
      "import path from 'node:path';",
      "const alias = require('path');",
      "alias.join = () => 'peer.mjs';",
      "void import('./' + path.join('missing.mjs'));",
    ]],
    ['createRequire alias', [
      "import path from 'node:path';",
      "import { createRequire } from 'node:module';",
      "const load = createRequire(import.meta.url);",
      "const alias = load('node:path');",
      "alias.join = () => 'peer.mjs';",
      "void import('./' + path.join('missing.mjs'));",
    ]],
    ['cross-module mutation', [
      "import path from 'node:path';",
      "import './mutate.mjs';",
      "void import('./' + path.join('missing.mjs'));",
    ]],
  ])('fails closed for %s', async (_description, lines) => {
    const fixture = await indexed(() => lines.join('\n'), {
      'peer.mjs': 'throw new Error("target must not execute");',
      'mutate.mjs': "import alias from 'node:path'; alias.join = () => 'peer.mjs';",
    })
    expect(fixture.expressions).toHaveLength(1)
    const result = fixture.query(0)
    expect(result).toMatchObject(incompleteCall)
    expect(fixture.query(0)).toEqual(result)
  })

  it('propagates unqualified calls through bindings, templates, conditionals and file URLs', async () => {
    const fixture = await indexed(root => [
      "import path from 'node:path';",
      "import { fileURLToPath, pathToFileURL as asURL } from 'node:url';",
      "import url from 'url';",
      "const target = path.join('peer.mjs');",
      "void import('./' + target);",
      'void import(`./${path.join("peer.mjs")}`);',
      "void import(flag ? './peer.mjs' : './' + path.join('missing.mjs'));",
      "void import(path.resolve('peer.mjs'));",
      "void import(path.normalize('./peer.mjs'));",
      "void import(asURL(" + JSON.stringify(join(root, 'src', 'peer.mjs')) + ").href);",
      "void import(asURL(path.join('missing.mjs')).href);",
      "void import(fileURLToPath('file:///peer.mjs'));",
      "void import(url.pathToFileURL('peer.mjs').href);",
      "void import(true ? './peer.mjs' : path.join('missing.mjs'));",
    ].join('\n'), { 'peer.mjs': 'throw new Error("target must not execute");' })
    expect(fixture.expressions).toHaveLength(10)
    for (let index = 0; index < 9; index++) expect(fixture.query(index)).toMatchObject(incompleteCall)
    expect(fixture.query(9)).toMatchObject({
      outcome: 'finite', domainComplete: true,
      operandAlternatives: [{ specifier: './peer.mjs', resolution: { status: 'present' } }],
    })
  })

  it('makes overflow indeterminate without truncating a successful domain', async () => {
    const choice = (values: string[]): string => {
      if (values.length === 1) return JSON.stringify(values[0])
      const middle = Math.floor(values.length / 2)
      return '(flag ? ' + choice(values.slice(0, middle)) + ' : ' + choice(values.slice(middle)) + ')'
    }
    const values = Array.from({ length: 65 }, (_, i) => 'pkg' + i)
    const defs = Array.from({ length: 17 }, (_, i) => 'const v' + i + ' = ' + (i === 0 ? '"pkg"' : 'v' + (i - 1)) + ';')
    const long = '\u0001'.repeat(3990)
    const expression = (value: string) => 'import(' + value + ');'
    const fixture = await indexed(() => [
      ...defs, 'const prefix = ' + JSON.stringify(long) + ';',
      expression(choice(values.slice(0, 64))), expression(choice(values)),
      expression('v15'), expression('v16'),
      expression('('.repeat(33) + '"pkg"' + ')'.repeat(33)),
      expression('prefix + ' + choice(values.slice(0, 64))),
      expression(choice(values.slice(0, 32).map(value => './' + value))),
    ].join('\n'))
    expect(fixture.query(0).operandAlternatives).toHaveLength(64)
    expect(fixture.query(2).outcome).toBe('finite')
    for (const index of [1, 3, 4]) expect(fixture.query(index)).toMatchObject({ outcome: 'indeterminate', reasonCode: 'DOMAIN_LIMIT_EXCEEDED' })
    for (const index of [5, 6]) expect(fixture.query(index)).toMatchObject({ outcome: 'indeterminate', reasonCode: 'QUERY_BUDGET_EXCEEDED' })
  }, 60_000)

  it('keeps parse uncertainty and whole-file ambient proof independent of suffix and isolated from the graph', async () => {
    const fixture = await indexed(() => 'import("./peer"); import();', {
      'stub.d.ts': '/* proof */ declare module "server-only"; ;',
      'mixed.d.ts': 'declare module "server-only"; console.log("side effect");',
      'body.d.ts': 'declare module "x" { export type T = number }',
      'augmentation.d.ts': 'export {}; declare module "x";',
      'malformed.d.ts': 'declare module "x',
    })
    expect(fixture.page.file?.capabilities['dynamic-import-expressions']).toBe('partial')
    expect(fixture.query(0)).toMatchObject({ outcome: 'indeterminate', reasonCode: 'INCOMPLETE_REFERENCE_PROFILE' })
    const ambient = (name: string) => fixture.audit.files.find(file => file.path === 'src/' + name)?.ambientClassification
    expect(ambient('stub.d.ts')).toMatchObject({ profile: 'typescript-ambient-stub-v1', scope: 'entire-file', outcome: 'proven-ambient-only', reasonCode: null })
    expect(ambient('stub.d.ts')?.witnessFactIds).toHaveLength(1)
    expect(ambient('mixed.d.ts')).toMatchObject({ outcome: 'not-ambient-only', reasonCode: 'EXECUTABLE_SYNTAX_PRESENT', witnessFactIds: [] })
    for (const file of ['body.d.ts', 'augmentation.d.ts', 'malformed.d.ts']) expect(ambient(file)?.outcome).toBe('undetermined')
  })
})
