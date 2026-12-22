# Development

This document describes how to work with the my-dev-kit source repository.

For public CLI usage, see COMMANDS.md.
For release steps, see RELEASE.md.
For CI behavior, see CI_CD.md.

## Prerequisites

Required:

- Node.js 18 or later (CI, the Rust qualification and release-equivalent validation use Node.js 24.x)
- npm

No Rust toolchain is required for the v1.14.0 Rust support.

Required only for Python indexing tests or manual Python indexing:

- Python 3.8 or later
- python or python3 available on PATH

Optional:

- Graphviz, required only when manually testing SVG or PNG graph rendering

DOT graph output does not require Graphviz.

## Setup

Install dependencies from the repository root:

    npm ci

Build the CLI:

    npm run build

Check the built CLI:

    node dist/cli.js --help
    node dist/cli.js --version

## Development mode

For development without rebuilding after every source change, run the CLI through tsx:

    npm run dev -- <command> <args>

Examples:

    npm run dev -- --help
    npm run dev -- index --root examples/basic-ts --src src --out .my-dev-kit-dev --json
    npm run dev -- search --index examples/basic-ts/.my-dev-kit-dev --query user --json

The development command runs src/cli.ts directly.

## v1.7.0 retrieval regression suite

v1.7.0 is adding a maintainer-facing retrieval regression suite for
`my-dev-kit`'s own retrieval behavior. It is local, deterministic, and
fixture-config-based.

Run it with:

```sh
npm run benchmark:retrieval
```

This runs directly from TypeScript source via `tsx` (no build step
required, the same mechanism `npm run dev` already uses). It loads
`benchmarks/retrieval/v1.7/core.json`, validates the config, and for each
non-skipped task: resolves the task's fixture and source roots, builds a
fresh local index under `.my-dev-kit/retrieval-regression/tasks/<task-id>/index/`
(never inside the fixture itself), runs the real v1.6 `context` command
against that index as a subprocess, and captures the resulting
`context-capsule.json`, `retrieval-audit-record.json`, and a
`task-execution.json` execution record. Suite-level
`retrieval-regression-report.json`/`.txt` are written summarizing every
task's status, assertion results, metrics, and verdict (never raw
capsule/audit/graph/source content).

As of Batch 3, each executed task's generated capsule and audit record are
evaluated against that task's configured `expectations` (candidate
files/nodes, focus, selected graph, source evidence, semantic/
classification summaries, artifact references, conflicts, mode effects,
audit steps, no-raw-content, cap compliance, and context adequacy - see
`src/retrievalRegression/assertions.ts`). A task's verdict is `REGRESSION`
when a required assertion fails, `BLOCKED` when execution or a required
assertion could not be evaluated (missing/unreadable evidence), and `PASS`
otherwise; the suite verdict follows the same precedence
(`BLOCKED` > `REGRESSION` > `PASS`). Deterministic suite metrics
(`src/retrievalRegression/metrics.ts`) report task/assertion counts and
per-category pass rates (`null` when a category has no applicable
assertions, never a fabricated rate).

`npm run benchmark:retrieval` passes `--fail-on-regression`, so it now
exits nonzero if the suite regresses or is blocked. Without that flag, the
runner still writes a `REGRESSION`/`BLOCKED` report but exits 0 (an
infra-level failure - invalid config, or a failure to write the report -
always exits nonzero regardless of the flag). `--max-failures <n>` stops
running remaining tasks once `n` blocked/regressed tasks have accumulated,
recording the rest as `planned` with a clear reason and setting
`options.maxFailuresReached` in the report.

The maintained core suite now runs fourteen deterministic tasks: the six
original context tasks (data-model feature-add, subsystem mode, no-source
metadata retrieval, React/TSX component retrieval, no-false-conflict
behavior, and an ambiguous service query) plus eight v1.12.6 search/source
command tasks (two `search` tasks and six `source` tasks over
`tests/fixtures/retrieval-v1126/`). A task may carry an additive optional
`execution` block (`context`, `search`, or `source`) and, for search/source
tasks, a `commandResult` expectation; tasks without `execution` run the
original context path. Task and suite verdict behavior (`BLOCKED` >
`REGRESSION` > `PASS`) is unchanged. Coverage is representative rather than
exhaustive.

`benchmark:retrieval` remains separate from `npm run verify`. Although the
suite is deterministic and makes no network or LLM calls, it starts
multiple indexing/context subprocesses and the broader test suite has
shown unrelated heavy CLI timeout flakiness. Run it as a distinct
maintainer/pre-release local check.

It is not a public CLI command (there is no `retrieval-benchmark`,
`context-benchmark`, or `retrieval-regression` command registered in
`src/cli.ts`), it is not wired into `npm run verify` or CI, and it does
not call an LLM, make network requests, execute user application code, or
edit source files.

This suite is separate from release and security validation. `my-dev-kit`
owns retrieval regression checks; `my-dev-kit-lab` continues to own
release-readiness, dependency/package, and security validation workflows.

## v1.13.0 Android retrieval regression suite

The v1.7.0 section above is the historical description of the core suite when
it shipped; lookup and slice execution were added later and are described
here as the historical v1.13.0 release baseline. Nothing in
this section is a public CLI command or part of the published package.

Two configurations share the one runner in `src/retrievalRegression/`:

- **Core suite.** Configuration `benchmarks/retrieval/v1.7/core.json`, command
  `npm run benchmark:retrieval`, fourteen tasks (the original context tasks
  plus the v1.12.6 search and source tasks).
- **Android suite.** Configuration `benchmarks/retrieval/v1.13/android.json`
  (suite id `android-v1.13`), command `npm run benchmark:retrieval:android`,
  twelve tasks `android-v113-a01` through `a12` over Android fixtures. The
  per-task descriptions, fixtures, and known limitations are in
  `benchmarks/retrieval/v1.13/README.md`.

What the runner supports:

- Five execution kinds per task: `context` (the default when `execution` is
  omitted), `search`, `source`, `lookup`, and `slice`. The shipped Android
  configuration uses `context`, `source`, and `slice`; the shipped task
  configurations do not currently use `lookup`, which is covered by the
  runner's tests.
- Fixture resolution is relative to the configuration file and unchanged:
  checked-in fixtures under `tests/fixtures/` are never modified. Each task
  builds its own index under `<out>/tasks/<task-id>/index/`, never inside the
  fixture.
- Typed `commandResult` assertions for `lookup` and `slice`: expected status
  (`found`/`ok`, `ambiguous`, `not-found`), required nodes, node kinds, and
  edges (kind, or exact `source`/`kind`/`target`), connected-path assertions
  that must hold inside one returned graph, forbidden nodes and edges,
  `maxNodes`/`maxEdges` bounds, data-flow truncation, and related Android test
  evidence. Ambiguous and not-found outcomes are first-class expected results,
  not errors.
- Boundedness: each task has caps, slice depth in the shipped Android suite is
  at most 3, and results are ordered and independent of timestamps and
  temporary paths.

Verdicts and reports:

- `PASS`: every required assertion held. `REGRESSION`: a required expectation
  was evaluated and failed. `BLOCKED`: judgment could not be attempted (command
  failure, unreadable or malformed output, or missing requested evidence). At
  suite level `BLOCKED` outranks `REGRESSION`, which outranks `PASS`. Optional
  (`required: false`) assertions can only warn.
- Both scripts pass `--fail-on-regression`, so a regression or blocked task
  exits nonzero.
- Each run writes `<out>/retrieval-regression-report.json` and `.txt` plus a
  `tasks/<task-id>/` directory per task (for `context` tasks the capsule and
  audit record, and a `task-execution.json` record). The npm scripts write to
  `.my-dev-kit/retrieval-regression` (core) and
  `.my-dev-kit/retrieval-regression-android` (Android). These directories are
  generated and ignored.
- The npm scripts hard-code `--out`. To keep earlier results, call the runner
  directly with a different output directory instead of overwriting the
  default one, for example:

```sh
npx tsx src/retrievalRegression/runRetrievalRegression.ts --config benchmarks/retrieval/v1.13/android.json --out .my-dev-kit/retrieval-regression-<name> --fail-on-regression
```

A benchmark `PASS` means the asserted static evidence is still produced for
the fixture. It is not Android runtime testing: Gradle, an emulator,
instrumentation, and application or test execution are never involved, and a
pass says nothing about whether a device runs a screen or a test passes. The
Android suite also does not assert source-set classification beyond the
`src/test` versus `src/androidTest` paths in node IDs.

Public Android example validation is separate from the benchmarks:
`tests/integration/androidV113Batch4PublicExample.spec.ts` indexes
`examples/basic-android-kotlin` and checks the evidence and commands its README
shows. Check packaging with `npm pack --dry-run --json`: the eighteen example
files (`README.md`, the three Gradle `.kts` files, and `app/src`) are
allowlisted in `package.json` `files`, while `benchmarks/`, `tests/`, and
reports are not packaged. The benchmark README and configuration remain
maintainer-only.

## v1.14.0 language, framework and Rust validation

v1.14.0 adds Python, JavaScript/TypeScript, framework and Rust support. Develop and validate it with Node.js 24.x (the version CI uses). **No Rust toolchain, Cargo or `rustc` is needed**: Rust files are parsed as text and `Cargo.toml` is read by an in-process TOML parser.

### Rust parser asset lifecycle

- The Rust grammar is a pinned, prebuilt WebAssembly file, `src/languages/rust/assets/tree-sitter-rust-orchard.wasm`, with its license beside it. It is loaded through the existing `web-tree-sitter` dependency; nothing is downloaded or compiled at run time.
- `src/languages/rust/parser.ts` verifies the file's SHA-256 before use and refuses to parse on a mismatch, so replacing the grammar is a deliberate change that must update the pinned checksum and the licensed asset together.
- The build copies the grammar and license to `dist/assets/`, and both are in the npm package. Parser limits are 65,536 bytes per source file, one second per parse and 512 MiB of resident memory.

### Validation commands

In addition to the checks in "Full validation", run the three retrieval-regression configurations (each passes `--fail-on-regression`) and the installed-package qualification:

    npx tsx src/retrievalRegression/runRetrievalRegression.ts --config benchmarks/retrieval/v1.7/core.json --out <output-dir> --fail-on-regression
    npx tsx src/retrievalRegression/runRetrievalRegression.ts --config benchmarks/retrieval/v1.13/android.json --out <output-dir> --fail-on-regression
    npx tsx src/retrievalRegression/runRetrievalRegression.ts --config benchmarks/retrieval/v1.14/rust.json --out <output-dir> --fail-on-regression
    node scripts/qualification/v114RustMatrix.mjs

`scripts/qualification/v114RustMatrix.mjs` requires a clean Git checkout. It packs the repository, installs the tarball into a separate consumer project with no development tools and no Rust toolchain, then runs the installed CLI against the Rust fixtures, the pinned licensed corpus and the source-containment cases while blocking process and network access. It also checks the exact npm file inventory (60 files, including the eight public Rust example files), the grammar hash and the parser memory bound. Its outputs go under `.my-dev-kit-workflow/`.

### Test-output allocator

v1.14.0 tests write generated fixtures and indexes through `tests/helpers/v114OutputRoot.ts` (`allocateV114OutputDir(suite)`), which returns a new unique directory for each suite and never reuses an older task's directory. By default the root is `.my-dev-kit-workflow/tmp/test-runs/v114/`. To place output elsewhere, set `MY_DEV_KIT_TEST_OUTPUT_ROOT` for the test process only, to an absolute path inside the repository:

    # bash (Git Bash on Windows uses pwd -W)
    export MY_DEV_KIT_TEST_OUTPUT_ROOT="$(pwd)/.my-dev-kit-workflow/tmp/my-task/tests"
    npm run test -- --maxWorkers=2 --reporter=dot

    # PowerShell
    $env:MY_DEV_KIT_TEST_OUTPUT_ROOT = "$PWD\.my-dev-kit-workflow\tmp\my-task\tests"
    npm run test -- --maxWorkers=2 --reporter=dot

The allocator rejects a relative path, a path outside the repository, a symlink escape and a path under an earlier v1.14.0 task directory. Set the variable per run; do not commit it. The installed-package qualification script keeps its own fixed output directory.

<a id="v1150-api-relationship-qualification-unreleased"></a>

## v1.15.0 API relationship qualification

The source-checkout entrypoint is
`scripts/qualification/v115ApiRelationshipQualification.mjs`. From the repository
root, its supported invocation is:

```sh
node --import tsx scripts/qualification/v115ApiRelationshipQualification.mjs --out .my-dev-kit-workflow/tmp/v115-kit-api-01/batch4-qualification
```

The default is the historical Batch 4 output root. Release preparation may set
`MY_DEV_KIT_API_QUALIFICATION_OUTPUT_ROOT` to
`.my-dev-kit-workflow/tmp/v115-kit-api-01/release-preparation/runtime/qualification`
and pass that same path to `--out`. Other overrides and reparse redirection
are rejected. This is not a generic output-directory option or installed CLI command. Run it only with authority to
write that task's evidence. It retains prior measurements in runtime history,
checks source hashes against independently authored expected facts, and uses
the existing indexer, authenticated reader, bounded lookup and graph-diff.
Generated evidence, indexes, caches and logs remain ignored and uncommitted.

The six measured profiles cover endpoints, exact request matching, React event
associations, explicit schema references, conservative model references and
scoped direct potential impacts. Precision is TP/(TP+FP), recall TP/(TP+FN);
zero denominators are reported as null. Negative, uncertain and unsupported
populations remain distinct. Results describe small synthetic fixture
populations, not universal accuracy or real-project prevalence. Returned-impact
recall includes omissions caused by the documented 64-record cap; truthful
truncation is not itself a demonstrated correctness defect. Detailed accepted
metrics remain in the local canonical Batch 4 report.

Focused validation uses the existing Vitest discovery:

```sh
npm test -- --no-cache --maxWorkers=6 tests/qualification/apiRelationshipQualification.spec.ts tests/symbol-index/apiRelationshipEvidenceTypes.test.ts tests/indexing/buildApiRelationshipEvidence.test.ts tests/indexing/apiRelationshipCrossLayerIntegration.test.ts tests/lookup/apiRelationshipLookup.test.ts tests/graph-diff/apiRelationshipImpact.spec.ts
```

These implementation checks are separate from standardized pre-release
readiness, installed-package acceptance and publication gates. `npm run verify`
runs typecheck, build and documentation checks; it does not run this qualification,
benchmarks or the canonical full test suite. Documentation-only reconciliation
can inherit accepted functional evidence for unchanged source while recording
that no new full canonical run occurred.

## Build

Build the distributable CLI:

    npm run build

Build output:

- dist/cli.js

The build uses tsup with the repository tsup configuration.

The built CLI should start with the Node shebang:

    #!/usr/bin/env node

## Type checking

Run TypeScript type checking:

    npm run typecheck

This runs tsc without emitting compiled files.

## Tests

Run the full test suite:

    npm run test

Tests are located in tests/ and are organized by subsystem.

Main test areas:

- CLI behavior
- indexing
- lookup
- source retrieval
- graph slicing
- graph viewing
- search
- security boundaries
- language adapters

Most integration tests invoke the CLI as a child process against fixture projects in examples/. Unit tests call exported functions directly.

## Full validation

Complete validation requires both commands, in order, before release-related changes or package publishing:

    npm run test
    npm run verify

`npm test` runs the complete Vitest suite. `npm run verify` runs the remaining non-test verification gates (typecheck, build, docs check) and intentionally excludes the test suite, so running both does not execute the suite twice. `npm run verify` on its own is not a substitute for `npm test`.

If a more explicit validation sequence is needed, run:

    npm run typecheck
    npm run test
    npm run build
    npm run docs:check

### v1.10.1 context validation

Responsibility-specific coverage lives in
`tests/context/contextResponsibilityGrounding.spec.ts`. Its generated
repository fixtures exercise independent calculation, workflow, and environment
owners alongside legacy output, exact test corroboration, source containment,
retained assertion evidence, required truncation, and capsule/audit parity.


Use the repository's existing scripts and focused suites to validate the v1.10.1 context surface:

```sh
npm ci
npm run typecheck
npm test
npm run test:security
npm run build
npm run docs:check
npm run verify
npm run benchmark:retrieval
npm pack --dry-run
npm run dev -- --help
npm run dev -- context --help
npx vitest run tests/context
npx vitest run tests/graph-diff
npx vitest run tests/indexing
```

The context suites cover request-file normalization and validation, all three roles, role/mode independence, providers and stable ranking, before/after changed surfaces, evidence groups, responsibility mapping, role adequacy, freshness, caps, truncation, full-file fallback, compatibility, determinism, and cross-platform paths.

For the v1.10.3 corrective patch, keep these regression suites in the focused context run:

- `tests/context/contextEvidenceGroups.spec.ts` — structurally grounded neutral owners, false-owner exclusions, and deterministic owner ordering.
- `tests/context/contextRequiredAllocation.spec.ts` — required-first reservations, deterministic spillover, finite aggregate bounds, genuine required truncation, diagnostics, adequacy, legacy compatibility, and determinism.
- `tests/context/contextResponsibilityDuplicates.spec.ts` — duplicate and unknown/unmapped observability, first-occurrence mapping order, capsule/audit parity, and deterministic request handling.
- `tests/context/contextDirectedEvidence.spec.ts` — canonical file graph identity, dependency/caller direction, deduplication, and symbol/file parity.
- `tests/context/contextV1103IntegrationMatrix.spec.ts` — end-to-end producer coverage for the repository-owned historical context cases represented by permanent fixtures.

For the v1.10.4 condition-aware correction, the directly owned regression suites are:

- `tests/context/contextRoleConditionCoverage.spec.ts` — stable condition definitions, retained witness identities, coverage, determinism, and shared capsule/audit serialization.
- `tests/context/contextConditionAwareTruncation.spec.ts` — required-versus-optional omission classification, count invariants, actual last-witness loss, no-candidate distinction, compatibility overflow, and conservative fallback.
- `tests/context/contextRoleAdequacy.spec.ts` — optional-only truncation, genuine condition loss, missing candidates, stale context, critical responsibility failures, and fail-closed missing/empty current coverage.
- `tests/context/rawEvidenceParity.spec.ts` — current agreement, legacy both-absent compatibility, one-sided absence, and deterministic actionable mismatches.
- `tests/context/contextBatch1FalseNegativeRegression.spec.ts` — portable hash-verified real-world allocation/adequacy regression plus historical and negative controls.

Do not depend on transient external fixture paths. Permanent regressions belong in repository-owned tests or fixtures, and generated capsule, audit, index, benchmark, and temporary request outputs must remain ignored and uncommitted.

### v1.11.0 Compose and Android-test validation

The v1.11.0 owners live under `src/android/`, with retrieval integration in `src/commands/`, `src/lookup/`, `src/source/`, and `src/graph/`. When changing these analyzers or their documentation, keep these focused suites together:

- `tests/android/composeSemanticFacts.spec.ts` and `composeClickNavigationFacts.spec.ts` - declaration ownership, state/effects/ViewModels/UI markers, click/navigation facts, unresolved evidence, and deterministic IDs/order
- `tests/android/composeGraphProjection.spec.ts` and `composeRetrieval.spec.ts` - compact node/edge projection, exact/ambiguous candidate preservation, selector conflicts, and non-Android compatibility
- `tests/cli/composeRetrievalCommands.spec.ts` and `tests/context/composeContextIntegration.spec.ts` - public source/slice/search/lookup selectors, Compose-tree bundles, generic context, and old-index behavior
- `tests/android/androidTestSemantic.spec.ts` and `tests/cli/androidTestSemanticCommands.spec.ts` - Kotlin/Java unit/instrumented discovery, JUnit/Compose/Espresso/Robolectric facts, assertions/routes/test doubles, generic retrieval/context/graph-diff, and incremental/full equivalence
- `tests/index/androidComposeSemanticIncremental.spec.ts` and related cache-metadata coverage - analyzer registration, managed stale-artifact removal, invalidation, old-manifest compatibility, and full/incremental equivalence
- `tests/view/androidGraphViews.spec.ts` - bounded/deterministic `compose-ui`, `compose-navigation`, and `android-test` projections, edge styles, empty/old-index compatibility, and existing-view preservation

Use the existing fixtures under `tests/fixtures/compose-retrieval/` and `tests/fixtures/android-test-semantic/`. They are test fixtures, not public examples. The analyzers must remain local/read-only and must not acquire Gradle, Android SDK, emulator, runtime test, network, or security-validation dependencies.

Smoke-test the legacy command, each role, structured request input, JSON parsing, capsule and audit output, before/after indexes, missing evidence, a tiny budget, and stale or unknown context. The CLI reports deterministic character budgets rather than exact model-token counts. Focused context validation uses Vitest directly; there is no separate npm script for each scenario.

### v1.12.0 Android architecture, data-flow, and context-ownership validation

The v1.12.0 owners live under `src/classification/` (Android category/risk classification), `src/android/` (component dependency facts, Compose state ownership, the Android-role search selector, the Android data-flow edge allowlist, and the related-tests expansion helper), `src/context/` (`androidContextIntent.ts`, `androidContextOwnerPolicy.ts`, and the Android integration points in `roleCandidates.ts`/`evidenceGroups.ts`/`conflictDetection.ts`), `src/indexing/runIndexCommand.ts` (final classification-entry ordering), and `src/symbol-index/builder.ts` (final `symbol-index.json` file ordering). When changing these, keep these focused suites together:

- `tests/integration/androidV112Batch1Classification.spec.ts` through `androidV112Batch4ComposeOwnership.spec.ts` - project/module classification, the complete Android category vocabulary and risk labels, component-dependency facts, and Compose state-ownership/Activity-hosting classification
- `tests/integration/androidV112Batch5DataFlowSearch.spec.ts` - `search --android-role`, `slice --include-data-flow`, and the Android-aware `slice --include-tests` extension
- `tests/context/androidContextIntent.spec.ts`, `androidContextOwnerPolicy.spec.ts`, `androidWrongLayerConflicts.spec.ts`, `androidContextIntegration.spec.ts`, and `androidContextCorrection.spec.ts` - Android intent normalization, owner eligibility, all six wrong-layer conflict kinds, and end-to-end named-screen/generated/test-only owner selection through the real `context` command
- `tests/integration/androidV112Batch7IntegrationGate.spec.ts` - full-versus-incremental artifact equivalence, no-change stability, a representative Android dependency mutation with `graph-diff` verification, and three-run artifact determinism, all over the canonical combined-app fixture

Use `tests/fixtures/android-retrieval/combined-app` as the representative fixture for full-pipeline scenarios, and `tests/fixtures/android-test-semantic/basic-app` when Android test evidence (unit/instrumented tests referencing a ViewModel) is required. Full-versus-incremental and determinism comparisons normalize only documented volatile fields (timestamps, output paths) - never node/edge/classification-entry ordering, which must remain stable by construction.

### v1.12.4 core test-file indexing validation

Source discovery (`src/indexing/discoverSourceFiles.ts`, `DEFAULT_FILE_EXCLUDE_PATTERNS`) and the incremental configuration fingerprint (`src/indexing/cacheMetadata.ts`, assembled in `src/indexing/runIndexCommand.ts`) own test-file admission. When changing either one, keep these focused suites together:

- `tests/index/testFileCoreIndexing.spec.ts` - `.test.`/`.spec.` admission beneath selected roots, the `.d.ts`/`--exclude`/ignored-directory boundaries, exact `source --contains --path`, `file:<path>` nodes, `lookup`, `slice`, `search`, legacy-cache config-changed rebuild, frontend-test semantic uniqueness, and context test-infrastructure compatibility
- `tests/index/cacheMetadata.spec.ts` and `tests/index/incrementalIndexing.spec.ts` - fingerprint coverage of the default file-exclusion policy and incremental behavior
- `tests/data-model/sourceDiscovery.spec.ts` and `tests/context/testInfrastructureDiscoveryResolver.spec.ts` - unchanged downstream discovery consumers

### v1.12.5 affected-neighborhood incremental refresh validation

Trusted-baseline identity (`src/indexing/trustedBaseline.ts`, cache schema `1.2.0` in `src/indexing/cacheMetadata.ts`), the pure affected-neighborhood selector (`src/indexing/affectedNeighborhood.ts`), forced unchanged-neighbor re-extraction (`src/indexing/partialRebuild.ts`), and the public `--refresh-scope` orchestration/evidence contract (`src/indexing/runIndexCommand.ts`, `src/indexing/incrementalRefreshTypes.ts`) own this capability. When changing any of these, keep these focused suites together:

- `tests/index/incrementalRefreshScope.spec.ts` - the real-CLI `--refresh-scope` contract: accepted forms, invalid-combination rejection, `null`/manifest-additive `incrementalRefresh` behavior, human output, full/changed-files/affected-neighborhood convergence on equivalent final semantic artifacts (symbol-index, code-graph, classification, data-model, data-model-graph, frontend-semantic, frontend-reachability), and every full-fallback reason
- `tests/index/affectedNeighborhoodRefresh.spec.ts` - `loadTrustedBaseline` and `selectAffectedNeighborhood` unit coverage: baseline identity/hash verification, seeding, one-hop bidirectional geometry, current-file mapping, and fail-closed unsafe conditions
- `tests/index/partialRebuild.spec.ts` and `tests/index/cacheMetadata.spec.ts` - forced-reextraction-path validation and cache schema `1.2.0`/`baselineArtifacts` coverage
- `tests/index/incrementalIndexing.spec.ts` - unchanged v1.8.0 incremental behavior stays green alongside the new scope

## Local CLI smoke test

**Output safety:** Use the sample index directories only if they do not already exist. The cleanup commands below are authorized only for outputs created by these smoke tests and verified disposable; preserve pre-existing ignored/generated data.

After building, run a basic TypeScript smoke test:

    node dist/cli.js index --root examples/basic-ts --src src --out .my-dev-kit-dev --call-graph --json
    node dist/cli.js search --index examples/basic-ts/.my-dev-kit-dev --query user --limit 5 --json
    node dist/cli.js lookup --index examples/basic-ts/.my-dev-kit-dev --node file:src/index.ts --depth 1 --json
    node dist/cli.js view --index examples/basic-ts/.my-dev-kit-dev --format dot --out examples/basic-ts/.my-dev-kit-dev/graph.dot --edge-style semantic --json

Run a Python smoke test when Python is available:

    node dist/cli.js index --root examples/basic-python --src src --language python --out .my-dev-kit-dev --json
    node dist/cli.js search --index examples/basic-python/.my-dev-kit-dev --query greet --limit 5 --json

Clean up local smoke-test artifacts:

    node -e "require('fs').rmSync('examples/basic-ts/.my-dev-kit-dev', { recursive: true, force: true })"
    node -e "require('fs').rmSync('examples/basic-python/.my-dev-kit-dev', { recursive: true, force: true })"

## Local tarball testing

**Output safety:** Verify that the sample index directories and isolated install prefix do not already exist before using these commands. Remove only outputs created by this test run, after checking their contents; never overwrite or clean pre-existing ignored files.

Use local tarball testing to verify installed-package behavior before publishing.

Build and pack the package:

    npm run build
    npm pack

Install the tarball into an isolated project-local prefix so an existing global
installation cannot shadow the candidate:

    npm install --prefix .my-dev-kit-tarball-install --no-save ./dailephd-my-dev-kit-<version>.tgz

Invoke the installed package's exact Node entry point for every check:

    node .my-dev-kit-tarball-install/node_modules/@dailephd/my-dev-kit/dist/cli.js --help
    node .my-dev-kit-tarball-install/node_modules/@dailephd/my-dev-kit/dist/cli.js --version

Run an installed CLI smoke test:

    node .my-dev-kit-tarball-install/node_modules/@dailephd/my-dev-kit/dist/cli.js index --root examples/basic-ts --src src --out .my-dev-kit-release --call-graph --json
    node .my-dev-kit-tarball-install/node_modules/@dailephd/my-dev-kit/dist/cli.js search --index examples/basic-ts/.my-dev-kit-release --query user --limit 5 --json
    node .my-dev-kit-tarball-install/node_modules/@dailephd/my-dev-kit/dist/cli.js view --index examples/basic-ts/.my-dev-kit-release --format dot --out examples/basic-ts/.my-dev-kit-release/graph.dot --edge-style semantic --json

Clean up smoke-test artifacts:

    node -e "require('fs').rmSync('examples/basic-ts/.my-dev-kit-release', { recursive: true, force: true })"

Remove the isolated install after testing:

    node -e "require('fs').rmSync('.my-dev-kit-tarball-install', { recursive: true, force: true })"

## npm scripts

Common scripts:

- npm run build
  Builds src/cli.ts into dist/cli.js.

- npm run dev -- <args>
  Runs the CLI from source through tsx.

- npm run typecheck
  Runs TypeScript type checking without emitting files.

- npm run test
  Runs all tests with Vitest. This is the canonical complete test suite.

- npm run verify
  Runs the non-test verification chain (typecheck, build, docs check). It excludes the test suite; run npm run test separately for complete validation.

- npm run clean
  Removes dist/.

## Source layout

Main source directories:

- src/cli.ts
  CLI entry point.

- src/commands/
  One command module per public CLI command.

- src/indexing/
  Index orchestration, source discovery, artifact writing, and artifact loading.

- src/languages/
  Language adapter registry and language-specific adapters.

- src/languages/typescript/
  TypeScript, TSX, JavaScript, and JSX indexing support.

- src/languages/python/
  Python indexing support through Python AST extraction.

- src/symbol-index/
  Per-file symbol table construction.

- src/graph/
  Code graph types, graph slicing support, DOT generation, and Graphviz rendering.

- src/lookup/
  Node lookup, source target resolution, source slicing, and traversal behavior.

- src/search/
  Deterministic keyword search over index artifacts.

- src/source/
  Source output rendering.

- src/io/
  Shared file-system and JSON I/O helpers.

- src/version.ts
  CLI version constant.

## Test layout

Main test directories:

- tests/cli/
  Command registration and CLI behavior.

- tests/index/
  Indexing, manifest writing, artifact writing, and source discovery.

- tests/lookup/
  Lookup behavior, source retrieval, source rendering, and graph slice behavior.

- tests/view/
  DOT generation and graph view behavior.

- tests/search/
  Search behavior and search ranking.

- tests/security/
  Security boundary regression tests.

- tests/android/
  Android/Gradle detection and Gradle-evidence parsing (`src/android/`). Fixtures live under
  `tests/fixtures/android-gradle/`, one directory per scenario (Groovy vs. Kotlin DSL, multi-module,
  build types/product flavors, `gradle/libs.versions.toml` version catalogs, source-set overrides,
  dynamic/unsupported Gradle expressions, and a non-Android Gradle project). Deterministic-output
  tests build the same fixture twice and assert byte-identical results (module/plugin/dependency/
  warning ordering must never depend on file-system enumeration order). Incremental Gradle behavior
  (unchanged/changed/deleted settings, build, and version-catalog files; stale-artifact cleanup;
  full vs. incremental equivalence) is covered in `tests/index/androidGradleIncremental.spec.ts`,
  which drives the real CLI (`--incremental`) against a copied fixture rather than calling the
  parser directly. `tests/android/parseAndroidManifest.spec.ts` and `tests/android/androidManifestProject.spec.ts`
  cover the bounded XML parser (`src/android/xml/parseXml.ts`) and `android-manifest.json` assembly
  directly (namespace-prefix handling, malformed XML, resource-reference/placeholder classification,
  component-name resolution). Fixtures live under `tests/fixtures/android-manifest/`: a basic
  launcher-activity app, a component-complete app (activity/activity-alias/service/receiver/provider),
  a multi-source-set app (duplicate declarations across `main`/`debug`, asserting no merge), a
  custom-manifest-path app (Gradle `manifest.srcFile(...)` override), a malformed-XML app, and an
  Android module with zero manifest files. Deep-link and FileProvider/network-security fixtures are
  covered inline in `parseAndroidManifest.spec.ts` rather than as separate fixture directories, since
  they only need a single manifest file, not a full Gradle project tree. Deterministic-output tests
  build the same fixture twice and assert byte-identical results. Incremental manifest behavior
  (unchanged/added/changed/deleted manifests, namespace changes, custom-path changes, stale-artifact
  cleanup, full vs. incremental equivalence) is covered in `tests/index/androidManifestIncremental.spec.ts`,
  mirroring the Batch 1 Gradle incremental test's real-CLI-driven approach. `tests/android/androidResourceParsers.spec.ts`
  and `tests/android/androidResourceProject.spec.ts` cover qualifier parsing (`values-es-rUS-night-v31`
  style directory names), value-resource parsing (strings/colors/styles/arrays/plurals/attrs/styleables),
  layout parsing (declared IDs, ID/theme-attribute references, `<include>`, `<fragment>`), generic/
  drawable/menu/navigation XML file definitions, FileProvider `<paths>` parsing, and
  `<network-security-config>` parsing, plus resource-reference classification and candidate-target
  enumeration (never a single resolved winner). Fixtures live under `tests/fixtures/android-resources/`:
  a basic app with qualified `values`/`values-es`/`values-night` directories, a layout, a drawable, a
  mipmap placeholder, FileProvider paths, and network-security config; a custom-resource-directory app
  (Gradle `res.srcDirs(...)` override); a malformed-values-XML app; and an Android module with zero
  resource directories. When changing the shared XML parser for resource needs, always re-run
  `tests/android/parseAndroidManifest.spec.ts` too — it is the Batch 2 regression guard and must keep
  passing unchanged. Incremental resource behavior (unchanged/added/changed/deleted values and layouts,
  qualified-directory add/delete, binary-resource content changes, specialized-XML changes,
  custom-directory-path changes, stale-artifact cleanup, full vs. incremental equivalence) is covered in
  `tests/index/androidResourcesIncremental.spec.ts`. `tests/android/androidNavigationXml.spec.ts` and
  `tests/android/androidNavigationProject.spec.ts` cover XML navigation-graph parsing (root/nested
  graphs, fragment/activity/dialog/custom destinations, actions with candidate destination/popUpTo
  enumeration, arguments, deep links, includes with multi-candidate resolution, malformed XML) and the
  merged XML+Compose artifact; `tests/android/composeNavigationRoutes.spec.ts` covers the bounded static
  Compose route extractor directly (string routes, `route=` named argument, same-file `const val`
  resolution, dynamic-expression non-invention, direct-screen-candidate boundaries including the
  ambiguous-`if`/`else` case, `NavHost`/`navigation(...)` builder forms). Fixtures live under
  `tests/fixtures/android-navigation/`: a basic app with an XML nav graph plus a Kotlin file using
  `NavHost`/`composable`/local-const routes, a malformed-navigation-XML app, and an Android module with
  zero navigation evidence. When changing the shared XML parser for navigation needs, always re-run
  `tests/android/parseAndroidManifest.spec.ts` (Batch 2) and `tests/android/androidResourceParsers.spec.ts`
  (Batch 3) too — both are regression guards and must keep passing unchanged; likewise re-run the Kotlin
  adapter's own test suite if the Compose route extractor's bounded raw-text scan is ever merged into
  the Kotlin structural indexer rather than kept as an independent re-read (it currently is independent,
  by design, to avoid touching `symbol-index.json`/`KotlinAdapter` at all). Incremental navigation
  behavior (XML add/edit/delete, Compose-route add/edit/delete via the normal Kotlin changed-file path,
  qualified/custom-directory changes, stale-artifact cleanup, full vs. incremental equivalence) is
  covered in `tests/index/androidNavigationIncremental.spec.ts`. `tests/android/androidArtifactRelationships.spec.ts`
  covers `buildAndroidArtifactRelationships` directly against a full-pipeline fixture build (module/
  source-set union, manifest-component-to-class resolution including `activity-alias`/`targetActivity`
  and duplicate-candidate non-fuzzy matching, intent-filter/permission edges, resource-defined-in-file
  and `R.type.name` source-reference extraction including comment/string false-positive avoidance,
  navigation destination/action/include candidate enumeration, Compose-route-to-screen resolution,
  exact deep-link matching including placeholder/prefix rejection, and byte-identical determinism
  across repeated runs). It does not exercise the CLI or `--incremental` — that lives in
  `tests/index/androidRelationshipsIncremental.spec.ts`, which mirrors the Batch 1-4 incremental
  tests' real-CLI-driven approach but asserts against `code-graph.json`'s Android node/edge subset
  and the `android-relationships` analyzer entry in `manifest.json` rather than a dedicated artifact
  file, since Batch 5 adds no new artifact. `tests/graph-diff/androidGraphDiffCompatibility.spec.ts`'s
  module-type-change test was updated in Batch 5 (not a regression) to expect exactly one changed
  `android-module` node, since `android-project.json`'s module type is now projected onto
  `code-graph.json` — before Batch 5 that same edit produced zero node changes.
- `tests/android/androidRetrieval.spec.ts` (v1.10.0 Batch 6) unit-tests the shared resolver
  (`src/android/androidRetrieval.ts`) directly against a real indexed fixture: exact-match route/
  permission/resource/component resolution, `resolveAndroidSelectorMode`'s mutual-exclusivity
  contract, missing-index error behavior, search/lookup result-builder determinism, and stale
  retrieval after a route rename/permission removal plus full-vs-incremental result equivalence.
  `tests/cli/androidRetrievalCommands.spec.ts` drives the real CLI for every new selector/view
  (`search --android-route|--permission|--resource|--android-component`, `lookup --android-component`,
  `source --android-route|--resource`, `slice --android-route|--android-component`,
  `view --graph android-module|android-manifest|android-navigation`, and `context` Android-query
  integration) against `tests/fixtures/android-retrieval/combined-app/` — a single combined fixture
  with two components sharing a simple class name in different packages (ambiguity coverage), a
  resource defined in both `values/` and `values-es/` (qualifier-ambiguity coverage), a bare
  resource name shared by a `drawable` and a `mipmap` (type-ambiguity coverage), a binary PNG
  resource (binary non-decode coverage), and an exact manifest-to-navigation deep-link match. It
  also covers missing-Android-evidence and non-Android-project compatibility (existing `--query`
  search, existing `--graph code`/other views, and the new Android selectors all degrading
  honestly — empty results/graphs at exit 0, never a crash). When extending Batch 5's relationship
  edge kinds or Batch 6's resolver matching rules, re-run both files together, since the CLI test
  file's ambiguity/candidate-count assertions depend on the resolver's exact-match semantics.
- `tests/integration/` (v1.10.0 Batch 7) holds the combined-integration gate that validates the
  complete v1.10.0 Android pipeline end to end (source → Batch 1-4 artifacts → Batch 5 relationships
  → Batch 6 retrieval/views/context) as one coherent capability, rather than one batch at a time.
  It reuses **the same canonical fixture** `tests/fixtures/android-retrieval/combined-app/` Batch 6
  established (per Batch 7's explicit no-duplicate-fixture decision), extended with a second
  (`:core`) library module, a Groovy build file alongside the existing Kotlin DSL one, product
  flavors/a flavor dimension/a version-catalog alias/one intentionally-dynamic dependency
  expression, a debug-source-set-only permission, an activity-alias with resolved `targetActivity`
  evidence, `uses-permission-sdk-23`/`uses-feature`/application-and-component metadata, an exact
  deep-link candidate plus a host-mismatched non-matching one, a manifest component with no
  matching source class, night-mode-qualified color duplicates, styles/arrays/plurals/styleable
  resources, a nested navigation graph, a dialog/custom destination, an action with `popUpTo` and
  one referencing a missing target, an included graph, and Compose evidence covering every
  supported builder (`composable`/`navigation`/`dialog`) plus a direct type-safe route
  (`composable<HomeRoute>()`), a local-const route, a dynamic unresolved route, and an ambiguous
  conditional-content route. When adding fixture evidence, prefer extending this one fixture over
  creating a new one, and keep additions self-contained (no Gradle/Android-SDK/network dependency)
  so `tests/integration/androidV110CombinedFixture.spec.ts`'s fixture-integrity assertions and the
  other four suites' exact candidate-count assertions stay accurate — a fixture edit that changes
  match counts requires updating those counts in the same commit (Batch 7 hit exactly this while
  extending the fixture: two pre-existing Batch 6 tests in `tests/android/androidRetrieval.spec.ts`
  and `tests/cli/androidRetrievalCommands.spec.ts` had hardcoded counts/permission-removal string
  replacements that no longer matched the richer fixture, and were updated in place).
  `tests/integration/androidV110Artifacts.spec.ts` covers full artifact generation, cross-artifact
  ID continuity (module/source-set/manifest/resource/navigation IDs matching `androidEntityId` on
  the corresponding `code-graph.json` node), the full Batch 5 relationship-family matrix, and a
  graph-compactness check (no nested-object `androidMetadata` values, i.e. no embedded artifact
  fragment). `tests/integration/androidV110Retrieval.spec.ts` exercises every Batch 6 selector,
  lookup, source, slice, and the three graph views end to end, plus two dedicated closures Batch 6
  explicitly deferred: activity-alias public retrieval (search/lookup/slice all resolve the alias
  to its exact `targetActivity` source class) and direct type-safe Compose route retrieval.
  `tests/integration/androidV110Incremental.spec.ts` covers a representative incremental/stale
  matrix plus two more dedicated Batch 6 closures — resource-deletion and component-rename stale
  retrieval — each verified against both an incremental re-index and a clean full re-index of the
  same modified fixture for equivalence, plus a determinism gate (two clean full indexes compared
  byte-for-byte after normalizing `createdAt`/`projectRoot`). `tests/integration/androidV110GraphDiff.spec.ts`
  covers `graph-diff` against bounded Android changes (added permission, changed action target,
  added Compose route) and the missing/malformed-index gate (non-Android project compatibility,
  malformed `android-manifest.json` not silently ignored and not auto-mutated). Full versus
  incremental and determinism comparisons always normalize only `createdAt`/`projectRoot` — never
  broadly strip fields to force equality. None of the five suites require Gradle, an Android SDK,
  or network access; they only exercise the existing indexer/CLI against local fixture files.

Security tests cover:

- path traversal protection
- artifact path validation
- malformed artifact handling
- DOT escaping
- output path behavior
- traversal depth limits
- output size limits

## Example projects

The examples directory contains fixture projects used by tests, documentation, and smoke checks.

Included examples:

- examples/basic-ts/
  TypeScript example project.

- examples/basic-python/
  Python example project.

- examples/basic-android-kotlin/
  Public Android/Kotlin/Compose static retrieval example packaged in v1.13.0. It is a public example, not an internal test fixture; the Android fixtures under tests/fixtures/ remain internal.

- examples/basic-rust-workspace/
  Public two-crate Rust workspace for static retrieval. Part of the v1.14.0 package inventory (eight explicit files in the package `files` allowlist); it is never built or run.

The package may include selected example source folders for public smoke tests. Development-only generated artifacts under examples should not be committed or published.

## Generated files

Common generated directories and files:

- dist/
  Build output. Included in the npm package.

- examples/basic-ts/.my-dev-kit-*/
  Local or CI index artifacts. Not committed.

- examples/basic-python/.my-dev-kit-*/
  Local or CI index artifacts. Not committed.

- *.tgz
  Local npm package tarballs. Not committed.

Generated index artifacts should be treated as disposable unless a specific test fixture intentionally requires one.

## Package contents

The published npm package should include:

- dist/
- README.md
- LICENSE
- CHANGELOG.md
- public documentation files
- public examples intended for users (v1.14.0 includes the eight `examples/basic-rust-workspace/` files, for a 60-file inventory)
- package.json

The published npm package should not include:

- src/
- tests/
- node_modules/
- generated index artifacts
- local smoke-test folders
- alpha-import/
- private planning notes
- temporary migration files

Use npm pack --dry-run to inspect package contents before publishing.

## Python development notes

Python indexing uses a subprocess and AST extraction scripts.

The adapter checks for:

- python
- python3

Python files are parsed but not executed.

When Python is not available, Python indexing may be skipped with a warning depending on the command path. TypeScript and JavaScript indexing should continue to work independently.

## Graphviz development notes

DOT output is generated directly and does not require Graphviz.

SVG and PNG rendering require the Graphviz dot executable.

Use DOT output for cross-platform CI smoke tests:

    node dist/cli.js view --index examples/basic-ts/.my-dev-kit-dev --format dot --out examples/basic-ts/.my-dev-kit-dev/graph.dot

Use SVG or PNG manually when Graphviz is installed:

    node dist/cli.js view --index examples/basic-ts/.my-dev-kit-dev --format svg --out examples/basic-ts/.my-dev-kit-dev/graph.svg
    node dist/cli.js view --index examples/basic-ts/.my-dev-kit-dev --format png --out examples/basic-ts/.my-dev-kit-dev/graph.png

## Release preparation

Before publishing a release:

    npm ci
    npm run test
    npm run verify
    npm pack --dry-run

Then follow RELEASE.md.

Do not publish from an unverified working tree.
