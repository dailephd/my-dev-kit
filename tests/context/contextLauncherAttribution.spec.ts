import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContextCapsule, ContextRequest, ResponsibilityGrounding } from '../../src/context/types.js'
import { findRawEvidenceParityIssues } from '../../src/context/rawEvidenceParity.js'
import { runCli } from '../lookup/testCli.js'

const root = mkdtempSync(join(tmpdir(), 'kit-launcher-'))
const index = join(root, 'index')
const lane = 'scripts/lane.ts'
const transition = 'nested/scripts/transition.cts'
const browser = 'test/e2e/provider.spec.ts'
const lifecycle = 'nested/test/e2e/lifecycle.spec.ts'
const windowsBridge = 'windows ? ["/d", "/s", "/c", ["npm", ...argv].join(" ")] : argv'
const providerSource = `
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
writeFileSync("launcher-executed.txt", "retrieval must never execute this")
const COMMON = ["provider"]
export const LANES = [{ name:"alpha", spec:[...COMMON,"secondary"] }, {name:"beta",spec:["other"]}]
function forward(argv: string[]) {
  const windows = process.platform === "win32"
  return spawnSync(windows ? process.env.ComSpec ?? "cmd.exe" : "npm", ${windowsBridge}).status ?? 1
}
function getLane(name: string) {
  const lane = LANES.find(value => value.name === name)
  if (!lane) throw new Error("Unknown lane")
  return lane
}
function main(argument: string[]) {
  const [name,...rest] = argument
  const lane = getLane(name ?? "")
  const built = forward(["run","build"])
  if (built !== 0) return built
  const spec = lane.spec.map(value => \`\${value}.spec.ts\`)
  return forward(["run","test:browser","--",...spec,...rest])
}
if(process.argv[1]?.replace(/\\\\/g,"/").endsWith("scripts/lane.ts")) process.exitCode = main(process.argv.slice(2))
`
const lifecycleSource = `
import { spawnSync as start } from 'node:child_process'
export interface Journey { id: string }
function execute(command: string, argv: string[], cwd: string) {
 const windows = process.platform === "win32" && command === "npm"
 const result = start(windows ? process.env.ComSpec ?? "cmd.exe" : command, ${windowsBridge}, {cwd})
 if (result.error) throw result.error
 if (result.status !== 0) throw new Error("child failed")
}
function main() {
 const project = process.cwd()
 try {
  execute("npm",["run","check:browser","--","lifecycle.spec.ts","--project=desktop-chromium"],project)
 } finally { console.log("retained artifacts") }
}
main()
`
const check = 'nested/test/e2e/proof.test.ts'
const checkOwner = 'nested/scripts/validator.ts'
function write(relative: string, content: string) {
  const absolute = join(root, relative)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, content)
}

beforeAll(() => {
  write(lane, providerSource)
  write(transition, lifecycleSource)
  write('nested/scripts/absolute.cts', lifecycleSource.replace('process.cwd()', '"/nested"'))
  write('nested/scripts/chdir.cts', lifecycleSource.replace('const project = process.cwd()', 'process.chdir("/outside"); const project = process.cwd()'))
  write(browser, 'import {test,expect} from "@playwright/test"; import {LANES} from "../../scripts/lane"; test("provider",()=>expect(LANES).toHaveLength(2));')
  write(lifecycle, 'import {test,expect} from "@playwright/test"; import type {Journey} from "../../scripts/transition"; test("lifecycle",()=>expect({id:"ok"} as Journey).toEqual({id:"ok"}));')
  write(checkOwner, 'export function valid(value: string): boolean { return value === "ok" }')
  write(check,'import { test } from "node:test"; import assert from "node:assert/strict"; import { valid } from "../../scripts/validator"; test("verification",()=>assert.equal(valid("ok"),true));')
  write('scripts/dynamic.ts', 'import {spawnSync} from "node:child_process"; export interface Plan {name:string}; spawnSync("npm", ["run", "test:browser", "--", process.env.TEST_SPEC]);')
  write('scripts/dead.ts', 'import {spawnSync} from "node:child_process"; export interface Plan {name:string}; if(false) spawnSync("npm", ["run", "test:browser", "--", "negative.spec.ts"]);')
  write('scripts/wrong-cwd.ts', lifecycleSource.replace('process.cwd()', '"unowned"').replace('lifecycle.spec.ts','negative.spec.ts'))
  write('scripts/conditional.ts', 'import {spawnSync} from "node:child_process"; export interface Plan {name:string}; function run(){ if(process.env.SKIP) return 0; return spawnSync("npm", ["run", "test:browser", "--", "negative.spec.ts"]); }; run()')
  write('scripts/changed.ts', 'import {spawnSync} from "node:child_process"; export interface Plan {name:string}; const args = ["run","test:browser","--","negative.spec.ts"]; const ignored = (args[3] = "other.spec.ts"); spawnSync("npm", args);')
  write('scripts/shell.ts', 'import {spawnSync} from "node:child_process"; export interface Plan {name:string}; spawnSync("npm", ["run","test:browser","--","negative.spec.ts"], {shell:true});')
  write('test/e2e/negative.spec.ts', 'import {test,expect} from "@playwright/test"; import type {Plan} from "../../scripts/dynamic"; import "../../scripts/dead"; import "../../scripts/conditional"; import "../../scripts/changed"; import "../../scripts/shell"; import "../../scripts/wrong-cwd"; test("negative",()=>expect({name:"n"} as Plan).toBeTruthy());')
  write('package.json', JSON.stringify({scripts: {
    'test:browser':'playwright test', 'check:browser':'playwright test', 'test:direct':'playwright test test/e2e/provider.spec.ts',
    'test:lane':'tsx scripts/lane.ts', 'test:missing':'tsx scripts/missing.ts', 'test:escape':'tsx ../outside.ts',
    'test:root-transition':'tsx nested/scripts/transition.cts', 'test:compose':'playwright test test/e2e/provider.spec.ts && npm run test:prefix', 'test:multiline':'playwright test\ntest/e2e/provider.spec.ts', 'test:dynamic':'tsx scripts/dynamic.ts',
    'test:dead':'tsx scripts/dead.ts', 'test:conditional':'tsx scripts/conditional.ts', 'test:changed':'tsx scripts/changed.ts', 'test:shell':'tsx scripts/shell.ts', 'test:wrong-cwd':'tsx scripts/wrong-cwd.ts', 'test:prefix':'npm --prefix nested run test:transition',
    'test:cycle':'npm run test:cycle-next', 'test:cycle-next':'npm run test:cycle',
  }}))
  write('nested/package.json', JSON.stringify({scripts:{
    'test:transition':'tsx scripts/transition.cts', 'test:absolute':'tsx scripts/absolute.cts', 'test:chdir':'tsx scripts/chdir.cts', 'check:browser':'npm run test:browser --',
    'test:browser':'playwright test', 'test:assertions':'tsx test/e2e/proof.test.ts',
  }}))
  const result = runCli(['index','--root',root,'--src','scripts','--src','test','--src','nested','--out',index])
  expect(result.status, result.stderr).toBe(0)
})
afterAll(() => rmSync(root, {recursive:true,force:true}))

const laneGrounding: ResponsibilityGrounding = {
  responsibilityId:'lane', focusFiles:[lane], contractSymbols:[`symbol:${lane}#LANES`], testFiles:[browser],
}
const transitionGrounding: ResponsibilityGrounding = {
  responsibilityId:'transition', focusFiles:[transition], contractSymbols:[`symbol:${transition}#Journey`], testFiles:[lifecycle],
}
function context(declarations: ResponsibilityGrounding[], limits?: ContextRequest['limits'], grounded = true) {
  const request: ContextRequest = {
    schemaVersion:'1.0.0', index, role:'test-implementation', query:'launcher static test',
    changedFiles:[lane,transition], testResponsibilityRefs:declarations.map(d=>d.responsibilityId),
    requestedEvidenceKinds:['test-commands','responsibility-mappings'], limits,
    ...(grounded ? {responsibilityGrounding:declarations} : {}),
  }
  write('request.json',JSON.stringify(request))
  const output = join(root,'capsule.json'), audit = join(root,'audit.json')
  const run = runCli(['context','--request',join(root,'request.json'),'--out',output,'--audit-out',audit])
  expect(run.status,run.stderr).toBe(0)
  const capsule: ContextCapsule = JSON.parse(readFileSync(output,'utf8'))
  expect(findRawEvidenceParityIssues(capsule,JSON.parse(readFileSync(audit,'utf8')))).toEqual([])
  return capsule
}

describe('grounded launcher attribution', () => {
  it('follows a package prefix and launcher-mediated exact Playwright scope', () => {
    expect(context([{...transitionGrounding,testScripts:['test:prefix']}]).responsibilityMappings!.mappings[0]).toMatchObject({
      mappingStatus:'mapped', testCommands:[{id:'npm run test:prefix'}],
    })
  })

  it('attributes the concrete provider lane without running its launcher and rejects unrelated lanes', () => {
    const script = {manifest:'package.json',script:'test:lane',args:['alpha']}
    const mapping = context([
      {...laneGrounding,testScripts:[script]},
      {...transitionGrounding,testScripts:[{manifest:'nested/package.json',script:'test:transition'}]},
    ]).responsibilityMappings!.mappings
    expect(mapping[0]).toMatchObject({mappingStatus:'mapped',testCommands:[{
      id:'npm run test:lane -- alpha', commandEvidence:{
        framework:null,testFiles:[browser],invocation:[
          {packageJsonPath:'package.json', script:'test:lane', args:['alpha'],workingDirectory:'.',launcher:{path:lane}},
          {packageJsonPath:'package.json', script:'test:browser',args:['provider.spec.ts','secondary.spec.ts']},
        ],
      },
    }]})
    expect(mapping[1]).toMatchObject({mappingStatus:'mapped',testCommands:[{
      id:'npm --prefix nested run test:transition',commandEvidence:{
        testFiles:[lifecycle],invocation:[
          {packageJsonPath:'nested/package.json',script:'test:transition',workingDirectory:'nested',launcher:{path:transition}},
          {packageJsonPath:'nested/package.json',script:'check:browser',workingDirectory:'nested'},
          {packageJsonPath:'nested/package.json',script:'test:browser',args:['lifecycle.spec.ts','--project=desktop-chromium']},
        ],
      },
    }]})
    expect(existsSync(join(root,'launcher-executed.txt'))).toBe(false)
    const wrong = context([{...laneGrounding,testScripts:[
      {...script,args:['beta']},{...script,args:['unknown']},
    ]}]).responsibilityMappings!.mappings[0]
    expect(wrong.mappingStatus).toBe('partially-mapped')
    expect(wrong.testCommands).toEqual([])
  })

  it('attributes assertions owned by a selected node:test launcher', () => {
    const mapping = context([{
      responsibilityId:'verify', focusFiles:[checkOwner], contractSymbols:[`symbol:${checkOwner}#valid`],
      testFiles:[check], testScripts:[{manifest:'nested/package.json',script:'test:assertions'}],
    }]).responsibilityMappings!.mappings[0]
    expect(mapping).toMatchObject({mappingStatus:'mapped',testCommands:[{
      commandEvidence:{testFiles:[check], invocation:[{workingDirectory:'nested',launcher:{path:check}}]},
    }]})
    expect(mapping.oracleEvidence).toHaveLength(1)
  })

  it('does not borrow commands and rejects unknown, escaping, cyclic, or wrong-package scripts', () => {
    const [left,right] = context([
      {...laneGrounding,testScripts:['test:prefix','test:missing','test:escape','test:cycle','test:compose','test:multiline','not-present',
        {manifest:'missing/package.json',script:'test:transition'}]},
      {...transitionGrounding,testScripts:['test:root-transition','test:direct']},
    ]).responsibilityMappings!.mappings
    expect(left.testCommands).toEqual([])
    expect(left.unresolvedReasons.filter(reason=>reason.startsWith('test script not corroborated'))).toHaveLength(8)
    expect(right.mappingStatus).toBe('partially-mapped')
    expect(right.testCommands).toEqual([])
  })

  it('keeps dynamic, unreachable, mutated, alternate-shell and wrong cwd evidence unresolved', () => {
    const dynamic = 'scripts/dynamic.ts'
    const mapping = context([{
      responsibilityId:'negative',
      focusFiles:[dynamic,'scripts/dead.ts','scripts/conditional.ts','scripts/changed.ts','scripts/shell.ts','scripts/wrong-cwd.ts'],
      contractSymbols:[`symbol:${dynamic}#Plan`], testFiles:['test/e2e/negative.spec.ts'],
      testScripts:['test:dynamic','test:dead','test:conditional','test:changed','test:shell','test:wrong-cwd'],
    }]).responsibilityMappings!.mappings[0]
    expect(mapping.testCommands).toEqual([])
    expect(mapping.proposedOrExistingTestFiles).toHaveLength(1)
    expect(mapping.mappingStatus).toBe('partially-mapped')
  })

  it('rejects a literal absolute cwd and a runtime change of working directory', () => {
    const mapping = context([{
      ...transitionGrounding,
      focusFiles: [transition, 'nested/scripts/absolute.cts', 'nested/scripts/chdir.cts'],
      testScripts: ['test:absolute', 'test:chdir'].map(script => ({ manifest: 'nested/package.json', script })),
    }]).responsibilityMappings!.mappings[0]
    expect(mapping.proposedOrExistingTestFiles).toHaveLength(1)
    expect(mapping.testCommands).toEqual([])
    expect(mapping.mappingStatus).toBe('partially-mapped')
  })

  it('blocks physical escapes and mutated indexed launchers', () => {
    const requestEligible = {...laneGrounding,testScripts:[{manifest:'package.json',script:'test:lane',args:['alpha']}]}
    const file = join(root,lane)
    const bytes = readFileSync(file)
    write(lane, providerSource + '\n// unindexed change')
    function rejected(message: string) {
      write('unsafe.json',JSON.stringify({
        schemaVersion:'1.0.0',index,role:'test-implementation',query:'unsafe launcher',
        changedFiles:[lane],testResponsibilityRefs:['lane'],responsibilityGrounding:[requestEligible],
      }))
      const run = runCli(['context','--request',join(root,'unsafe.json'),'--out',join(root,'unsafe-capsule.json')])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain(message)
      expect(existsSync(join(root,'unsafe-capsule.json'))).toBe(false)
    }
    try { rejected('changed after it was indexed') } finally { writeFileSync(file,bytes) }

    const outside = mkdtempSync(join(tmpdir(),'kit-launcher-outside-'))
    const original = join(root,'scripts')
    const saved = join(root,'scripts-before-link')
    renameSync(original,saved)
    try {
      writeFileSync(join(outside,'lane.ts'),bytes)
      symlinkSync(outside,original,process.platform === 'win32' ? 'junction' : 'dir')
      rejected('outside the indexed project root')
    } finally {
      if (existsSync(original)) rmSync(original,{force:true,recursive:true})
      renameSync(saved,original)
      rmSync(outside,{force:true,recursive:true})
    }
  })

  it('retains legacy direct runner semantics and reports dropped required mappings', () => {
    const laneRequest = {...laneGrounding,testScripts:['test:direct']}
    const legacy = context([laneRequest],undefined,false)
    expect(legacy.request.responsibilityGrounding).toBeUndefined()
    expect(context([laneRequest]).responsibilityMappings!.mappings[0].testCommands[0].id).toBe('npm run test:direct')
    const cut = context([laneRequest,{...transitionGrounding,testScripts:['test:prefix']}],{responsibilityMappings:1})
    expect(cut.truncation?.requiredEvidenceLost).toBe(true)
  })
})
