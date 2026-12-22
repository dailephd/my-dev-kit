import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = path.resolve(__dirname, '..', '..')
const workflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8')

describe('cross-platform CI workflow contract', () => {
  it('runs Linux, macOS, and Windows on the supported Node 24 matrix', () => {
    expect(workflow).toContain('os: [ubuntu-latest, macos-latest, windows-latest]')
    expect(workflow).toContain('node-version: [24.x]')
    expect(workflow).not.toMatch(/\b22\.x\b/)
    expect(workflow).not.toMatch(/\b20\.x\b/)
    expect(workflow).toContain('fail-fast: false')
  })

  it('pins the three Node 24 action releases', () => {
    expect(workflow.match(/^\s*uses: actions\/.*$/gm)?.map(line => line.trim())).toEqual([
      'uses: actions/checkout@08c6903cd8c0fde910a37f88322edcfb5dd907a8 # v5.0.0',
      'uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0',
      'uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6.0.0',
    ])
  })

  it('keeps workflow triggers, validation inputs and Rust evidence collection', () => {
    expect(workflow).toMatch(/on:\r?\n  push:\r?\n    branches:\r?\n      - main\r?\n      - 'release\/\*\*'\r?\n      - 'fix\/\*\*'\r?\n      - 'audit\/\*\*'\r?\n  pull_request:/)
    expect(workflow).toContain('Prepare B15 task environment')
    expect(workflow).toContain('.my-dev-kit-workflow/b15-tmp')
    expect(workflow).toContain('npm_config_cache=')
    expect(workflow).toContain('cache: npm')
    expect(workflow).toContain('npm run test -- --maxWorkers=2 --reporter=dot')
    expect(workflow).toContain('tests/retrievalRegression/rustCorpusV114.spec.ts --maxWorkers=2 --reporter=dot')
    expect(workflow).toContain('run: npm run test:security')
    for (const config of ['v1.7/core', 'v1.13/android', 'v1.14/rust']) {
      expect(workflow).toContain('benchmarks/retrieval/' + config + '.json')
    }
    expect(workflow).toContain('run: node scripts/qualification/v114RustMatrix.mjs')
    expect(workflow).toMatch(/Upload Rust qualification evidence\r?\n\s+if: always\(\)/)
    expect(workflow).toContain('name: v114-b15-rust-qualification-${{ matrix.os }}')
    expect(workflow).toContain('include-hidden-files: true')
    expect(workflow).toContain('if-no-files-found: error')
    for (const artifact of [
      'packed-consumer/run-*/evidence/qualification.json',
      'packed-consumer/run-*/evidence/*.exit.json',
      'packed-consumer/run-*/evidence/*-resources.json',
      'tests/run-*/rust-rss.jsonl',
    ]) expect(workflow).toContain('.my-dev-kit-workflow/tmp/v1.14.0-b15-20261021/' + artifact)
  })

  it('uses verify as the sole owner of typecheck and build', () => {
    expect(workflow).toContain('run: npm run verify')
    expect(workflow).toContain('run: npm run test')
    expect(workflow).not.toContain('run: npm run typecheck')
    expect(workflow).not.toContain('run: npm run build')
  })

  it('keeps packaging and representative CLI smoke coverage cross-platform', () => {
    expect(workflow).toContain('run: npm pack --dry-run --ignore-scripts --json')
    expect(workflow).toContain('node dist/cli.js --version')
    expect(workflow).toContain('node dist/cli.js index ')
    expect(workflow).toContain('node dist/cli.js search ')
    expect(workflow).toContain('node dist/cli.js source ')
    expect(workflow).toContain('node dist/cli.js context ')
    expect(workflow).toContain('node dist/cli.js view ')
  })
})
