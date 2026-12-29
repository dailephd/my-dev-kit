# Commands

This is the installed CLI reference for `@dailephd/my-dev-kit`. The v1.15.0 public surface has nine command families, including core indexing and retrieval of selected test files, the v1.12.5 incremental refresh-scope selector, v1.12.6 retrieval improvements, and Android retrieval selectors and evidence described below. Package versions and artifact schema versions are separate.

`index --incremental --refresh-scope <changed-files|affected-neighborhood>` is part of the installed v1.12.5 command surface. Plain `--incremental` remains equivalent to `changed-files`. See "Incremental refresh scope (v1.12.5)" below and [ROADMAP.md](ROADMAP.md#version-1125).

**v1.12.6 release additions.** `search --query "<text>" --intent ownership` and known-symbol-boundary behavior for `source` are available in the published package. No new command, public schema major, or artifact was added.

**v1.15.0 additions.** The installed `lookup` source-audit selectors (`--audit-files`, `--audit-file`, `--audit-import-target`, `--page`) and exact-file `source --file <path> --contains <literal> --json` form extend the existing command families. Built-checkout examples below can also use the installed `my-dev-kit` command. See [lookup source-audit selectors](#source-audit-selectors-v1150-unreleased) and [exact-file occurrences](#exact-file-occurrences-v1150-unreleased).

Use [WORKFLOWS.md](WORKFLOWS.md) for ordered my-dev-kit usage and [ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md](ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md) for workflows combining Orchestrator, Lab, Observer, project tests, and coding-agent execution. This file does not redefine companion CLIs.

Detailed artifact fields, node/edge kinds, classification metadata, and compatibility contracts remain in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md). Implementation ownership is in [ARCHITECTURE.md](ARCHITECTURE.md). Maintainer npm scripts belong in [DEVELOPMENT.md](DEVELOPMENT.md), and future commands remain in [ROADMAP.md](ROADMAP.md).

## Installation

```powershell
npx @dailephd/my-dev-kit --help
npx @dailephd/my-dev-kit --version
npm install -g @dailephd/my-dev-kit
my-dev-kit --help
```

Use either the installed binary or `npx`, not both as different product surfaces. A source checkout may instead use `npm ci`, `npm run build`, and `node dist/cli.js`. Do not require a checkout for the nine public commands. Record the resolved package version for reproducibility. A local installation can determine what `npx` resolves.

The commands are `index`, `search`, `lookup`, `source`, `slice`, `view`, `data-model`, `context`, and `graph-diff`. Use `<command> --help` against the actual installation before composing commands from different versions.

Android/Compose selectors include `--android-ui` and `--test-tag`. The `compose-ui` graph view displays supported Compose evidence. Their exact arguments and limits are documented below.

## Path conventions

Run examples from the target project root unless another root is explicit. Replace placeholders before execution. One-line examples work in PowerShell and common Unix shells. Shell redirection, process management, and cleanup remain shell-specific.

- `index --root` defines the project root. Repeated `--src` paths and relative `--out` are resolved against that root.
- Retrieval commands use `--index` to locate an existing artifact directory. Most default it to `.my-dev-kit`; `data-model` requires it explicitly.
- Output paths on other commands are operational filesystem paths. Do not reuse the `index --root` rule for every command.
- Node IDs and artifact-relative paths are identities, not arbitrary absolute file paths. Discover IDs with `search` before exact lookup/source/slicing.
- `manifest.json` is the index identity and artifact registry. Do not infer available current artifacts from stray filenames left in a directory.
- Refresh the normal working index in place. Keep before/after snapshots separate and immutable when a comparison needs them.
- `source` reads the indexed project's source. A graph snapshot alone is not a complete historical source checkout. Preserve a matching checkout when retrieving historical code.

```powershell
npx @dailephd/my-dev-kit index --root . --src src --src tests --out .my-dev-kit --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --query "service" --limit 20 --json
npx @dailephd/my-dev-kit lookup --index .my-dev-kit --node "<returned-node-id>" --depth 1 --json
npx @dailephd/my-dev-kit source --index .my-dev-kit --node "<returned-source-node-id>" --format numbered
```

## Result and safety rules

my-dev-kit is local-first and read-only toward target source. It does not call an LLM, execute the target application or its tests, connect to a database, perform browser verification, or run security validation. It writes its own requested artifacts and uses supported local tools for analysis/rendering. Python parsing and Graphviz rendering are not target-program execution.

A successful command invocation is not necessarily useful or sufficient evidence. Inspect statuses, warnings, ambiguity, omissions, freshness, and adequacy. A valid empty graph, missing optional artifact, exact selector with no match, or graph difference may be a normal result. Do not convert exit 0 into a blanket feature PASS.

The top-level asynchronous error handler reports errors and sets exit code 2. Parser failures may have their own nonzero status. Do not assume every error is exit 1. `graph-diff` is reporting-only and returns success for valid comparisons with or without differences. It is not a regression gate by itself.

`--json` selects structured stdout where supported. Index progress uses stderr. Keep shell/package-manager diagnostics separate from saved JSON. Do not hand-edit generated context capsules or audits to change their meaning.

## index

Build or refresh an index and its applicable artifacts.

```powershell
npx @dailephd/my-dev-kit index --root <project-root> --src <source-root> --out <artifact-dir> --json
```

### Flags

- `--root <path>`: project root.
- `--src <path>`: required source root relative to the project root. Repeat for additional source/test roots. Supported `.test.`/`.spec.` files beneath a selected root are indexed like other supported files; `.d.ts` declaration files are excluded.
- `--language <language>`: `typescript`, `javascript`, or `python`. Kotlin and Java are discovered by extension, not `--language kotlin` or `--language java`. Rust (v1.14.0) is likewise discovered by extension; `--language rust` is not accepted.
- `--out <dir>`: output directory, default `.my-dev-kit`, relative to `--root` when not absolute.
- `--exclude <path-or-name>`: additional directory name or relative path prefix. Repeat as needed. This is not a glob expression.
- `--dry-run`: discover/report inputs without writing index artifacts.
- `--progress`: bounded progress diagnostics on stderr.
- `--call-graph`: produce conservative static call-graph evidence for supported languages.
- `--incremental`: use eligible cached per-file analysis and report reuse/fallback.
- `--refresh-scope <scope>` (v1.12.5): with `--incremental`, `changed-files` or `affected-neighborhood`. See "Incremental refresh scope (v1.12.5)" below.
- `--reset-cache`: clear internal cache metadata before running. It does not delete ordinary public artifacts by itself.
- `--json`: structured command result.

### Languages and source-root boundaries

Supported extensions are `.ts`, `.tsx`, `.js`, `.jsx`, `.cjs`, `.py`, `.kt`, `.java` and `.rs`. Python analysis requires an available supported Python interpreter. Missing interpreter evidence is reported rather than treated as successfully analyzed Python.

Kotlin and Java structural extraction is conservative and line/regular-expression based, not compiler parsing. It records supported top-level declarations, imports, and signatures. It does not create general member-symbol or type/classpath resolution, execute Gradle/Maven, or resolve dynamic calls. Kotlin/Java files do not acquire a complete call graph from `--call-graph`. Other supported languages in the same run retain their call-graph behavior.

Android detection examines project evidence under `--root`, but does not expand the user's explicitly selected structural `--src` roots. Android test evidence uses detected `test` and `androidTest` roots under its documented analyzer contract.

### Python, JavaScript/TypeScript, framework and Rust retrieval (v1.14.0)

These capabilities are included in v1.14.0. They add no command and no flag: every example below uses the existing command families (`index`, `search`, `lookup`, `source`, `slice`, `context`, `graph-diff`, `view`). Rust files (`.rs`) are discovered by extension under the selected `--src` roots; `--language rust` is not accepted.

```sh
# Index the public Rust workspace example from a source checkout (writes to examples/basic-rust-workspace/.my-dev-kit-rust-demo)
node dist/cli.js index --root examples/basic-rust-workspace --src crates/core/src --src crates/core/tests --src crates/cli/src --out .my-dev-kit-rust-demo
IDX=examples/basic-rust-workspace/.my-dev-kit-rust-demo

# Find the implementation of a same-named trait method, then inspect it
node dist/cli.js search --index $IDX --query "impl Runner for Worker run" --intent ownership --limit 5
node dist/cli.js lookup --index $IDX --node '<id from search>' --depth 1
node dist/cli.js source --index $IDX --node '<id from search>' --max-lines 20 --format numbered
node dist/cli.js slice  --index $IDX --node '<rust-impl id>' --depth 1
node dist/cli.js context --index $IDX --query "impl Runner for Worker run" --out $IDX/context.json
```

- **Identity.** Same-named members get qualified `symbolq:` IDs that embed the owner and position; always copy IDs from `search` output rather than composing them. Unqualified `symbol:<file>#<name>` IDs still work where the name is unique.
- **Selected roots.** Only files under the selected `--src` roots are read. A Cargo `Cargo.toml` is found from the selected `.rs` files; modules, `#[path]` targets and imports that point outside the selection are reported as `UNRESOLVED_SELECTED_ROOTS` and their source is never read.
- **Nodes you can look up.** `rust-package`, `rust-target`, `rust-module` and `rust-impl` nodes and `framework-route` nodes (FastAPI, Express, NestJS) are ordinary graph nodes: `lookup`, `slice` and `source --node` accept their IDs. See [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md#v1140-additive-schema).
- **Incremental and diff.** `index --incremental` rebuilds when the parser, a `Cargo.toml` or a `tsconfig.json`/`jsconfig.json` changes, and `graph-diff` compares Rust and framework nodes by exact ID. Behavior otherwise follows the incremental-refresh rules in this document.
- **Limits.** A Rust source over 65,536 bytes is not parsed. Static syntax and uniquely resolved local structure only: no macro expansion, `cfg`/feature evaluation, trait dispatch, type checking, Cargo dependency resolution, build scripts or Rust program execution, and no Rust call edges.

### Default ignored directories

Common dependency/output/cache directories are skipped, including `node_modules`, `.next`, `dist`, `build`, `coverage`, `playwright-report`, `test-results`, `output`, `out`, `.cache`, `.turbo`, `.vercel`, `.git`, `.pytest_cache`, `__pycache__`, `.venv`, `venv`, `.gradle`, `.my-dev-kit`, and directory names beginning `.my-dev-kit-`. Directory-name rules apply at nested depths too.

Use explicit source roots rather than scan an entire monorepo by default. Add project-specific exclusions, not broad exclusions that silently remove required code or tests.

### Indexing large monorepos

```powershell
npx @dailephd/my-dev-kit index --root . --src apps/web --out .my-dev-kit-web --dry-run --json
npx @dailephd/my-dev-kit index --root . --src apps/web/app --src apps/web/lib --src apps/web/prisma --out .my-dev-kit-web --call-graph --progress --json
npx @dailephd/my-dev-kit index --root . --src apps/web/tests --src apps/web/e2e --out .my-dev-kit-web-tests --json
```

Separate indexes can bound unrelated domains, but do not pretend relationships absent from an index were analyzed. Record which roots each index covers.

### Large-repo preflight warnings (v1.8.0)

Preflight reports deterministic advisories such as `large-file-count` above 5000 eligible files and `broad-source-root` when a selected source root is the project root and exceeds 1000 discovered files. These are warnings, not failure or a guarantee that a run will succeed. Inspect the counts and select narrower roots when appropriate.

### Incremental indexing (v1.8.0)

Partial rebuild reuses unchanged per-file structural analysis, reanalyzes added/changed files, drops removed files, and recomputes global import/graph relationships over the merged current set. It is not a promise to reuse every artifact.

`call-graph.json` is fully regenerated when requested during a partial rebuild. Data-model, frontend, reachability, and classification analyzers regenerate their artifacts from current merged evidence. Android evidence and configuration can invalidate reuse under their own fingerprint rules. Inspect reported fallback rather than label all output cached.

Internal `cache-metadata.json` records fingerprints and per-file reuse data. It is not a public semantic artifact or a replacement for manifest identity.

Reported cache modes are:

- `incremental-full-initial`: no usable cache, full build and cache creation.
- `incremental-full-cache-incompatible`: incompatible/unreadable cache or required prior data, full rebuild.
- `incremental-full-config-changed`: changed configuration fingerprint, full rebuild. The fingerprint covers source roots, `--exclude`, `--call-graph`, `--language`, default ignore and file-exclusion rules, and detected Android evidence. A cache written under an earlier default file-exclusion policy, such as one that dropped `.test.`/`.spec.` files, is rebuilt once on this path.
- `incremental-no-change`: reuse of existing artifacts without rewriting them.
- `incremental-partial`: eligible structural partial rebuild.
- `incremental-partial-with-artifact-fallback`: partial structural rebuild plus reported full artifact regeneration.
- `incremental-change-detected-full-rebuild`: changed inputs with unsafe partial reuse, full rebuild and explicit reason.

The result reports changed-file counts/samples where a comparable prior baseline exists. A no-change invocation leaves the existing manifest describing the earlier build that produced it. Read the invocation's `cache` result for the current action.

```powershell
npx @dailephd/my-dev-kit index --root . --src src --out .my-dev-kit --incremental --json
npx @dailephd/my-dev-kit index --root . --src src --out .my-dev-kit --reset-cache --incremental --json
```

Do not delete the baseline required by a pending comparison. Watch mode and universal artifact-specific partial reuse are not implied by incremental indexing.

### Incremental refresh scope (v1.12.5)

This subsection describes the installed v1.12.5 CLI behavior.

```powershell
node dist/cli.js index --root . --src src --out .my-dev-kit --incremental --json
node dist/cli.js index --root . --src src --out .my-dev-kit --incremental --refresh-scope changed-files --json
node dist/cli.js index --root . --src src --out .my-dev-kit --incremental --refresh-scope affected-neighborhood --json
```

- Allowed scope values: `changed-files`, `affected-neighborhood`.
- Plain `--incremental` (no `--refresh-scope`) is equivalent to explicit `--refresh-scope changed-files` — the same behavior documented above under "Incremental indexing (v1.8.0)".
- `--refresh-scope` requires `--incremental`; used without it, the command rejects the invocation. `--refresh-scope` combined with `--dry-run` is also rejected.
- `--refresh-scope affected-neighborhood` additionally forces fresh extraction of otherwise-unchanged files exactly one code-graph hop (both directions, every structurally valid retained edge kind, no neighbors-of-neighbors) from modified or removed baseline files. Modified/removed baseline files (and their baseline symbols) seed the neighborhood; added files are freshly extracted as usual but never seed a fabricated baseline. Files outside the selected neighborhood remain ordinary reused unchanged files.
- Bootstrap/full fallback: a missing or old-schema cache, a project/source-root/config mismatch, or any baseline artifact whose recorded SHA-256 no longer matches its file causes a full rebuild. Under `affected-neighborhood`, this is always a truthful `full` fallback — it never silently narrows to `changed-files` reuse. `--reset-cache` also forces this path (reported as fallback reason `cache-missing`).
- No-change behavior: when no add/change/remove is detected, the invocation is a no-op — it applies scope `none` with status `not-needed`, performs no affected-neighborhood selection, and leaves the on-disk `manifest.json` exactly as the previous build wrote it. The command result still truthfully reports the current request's `requestedScope`/`appliedScope`.
- Call-graph interaction: when `--call-graph` is requested during a partial rebuild, `call-graph.json` is always fully regenerated and reported via `partialRebuildFallbackArtifacts: ["call-graph"]`, independent of and never conflated with `incrementalRefresh.appliedScope` (a successful `affected-neighborhood` partial run can carry both at once).
- JSON result: the command result carries `incrementalRefresh` (`null` for an ordinary non-incremental index; non-null for every `--incremental` invocation) with fields `requestedScope`, `appliedScope` (`none` | `changed-files` | `affected-neighborhood` | `full`), `selectionStatus` (`not-needed` | `applied` | `fallback-full`), `fallbackReason` (a machine-readable reason code, `null` unless `fallback-full`), `seedFileCount`/`seedSymbolCount`/`affectedNodeCount`/`affectedEdgeCount` (`null` unless a trusted neighborhood was actually applied), `forcedNeighborReanalysisFileCount`, `forcedNeighborSample` (sorted, capped at 20 paths — the same bounded-sample convention as `changedFileSummary`), `freshExtractionFileCount`, and `reusedFileCount`.
- Human output: a plain-text run additionally prints a `Refresh scope: requested=... applied=... status=...` line, a `Refresh fallback reason: ...` line when applicable, extraction counts, and, when a neighborhood was applied, seed/node/edge counts.
- Manifest: `manifest.json` gains the same `incrementalRefresh` object additively, but only when an incremental invocation actually writes the index — a no-change run's on-disk manifest is untouched and therefore does not reflect the no-change request. No public artifact schema-major bump was made for this.
- `--reset-cache` composes with `--refresh-scope` exactly as with plain `--incremental`: it clears `cache-metadata.json` first, so the following run always bootstraps with a full rebuild and `fallbackReason: 'cache-missing'`.

### Artifacts and Android evidence

`manifest.json`, `symbol-index.json`, and `code-graph.json` define the normal structural index. Applicable optional/derived families include `call-graph.json`, `data-model.json`, `data-model-graph.json`, `model-view-lineage.json`, `frontend-semantic.json`, `frontend-reachability.json`, and `classification.json`. Inspect the manifest for the current run and use `data-model` when additional model/lineage generation is needed.

Android families include `android-project.json`, `android-components.json`, `android-gradle.json`, `android-manifest.json`, `android-resources.json`, `android-navigation.json`, `android-compose-semantic.json`, and `android-test-semantic.json`. Applicable analyzers project their nodes/relationships into the existing code graph. There is no separate `android-relationships.json` command prerequisite.

Static project/module/source-set, plugin/dependency declarations, manifest permissions/components/intent filters/deep links, resource definitions/references, navigation candidates, Compose facts, component roles, state-owner relationships, and test facts retain their documented uncertainty. They do not prove Gradle resolution, manifest merging, runtime resource selection, dependency injection, rendering, navigation, test execution, network/database behavior, or security posture. Binary resources are not decoded into invented text.

For complete artifact schemas, stable identities, supported fact categories, and analyzer-specific limitations, use [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md) and [ARCHITECTURE.md](ARCHITECTURE.md). These are artifact contracts, not additional CLI commands.

### Android static-analysis boundaries (v1.13.0)

The following was verified against the packaged public example (`examples/basic-android-kotlin`) with v1.13.0. The Android selectors use existing CLI command families.

Observed graph edge kinds in the example (reproduced by the commands in "Android command examples (public example)" below): `activity-hosts-composable`, `composable-references-viewmodel`, `compose-state-reads-viewmodel`, `viewmodel-uses-repository`, `repository-uses-dao`, `repository-uses-service`, `dao-uses-entity`, `room-database-exposes-dao`, and `compose-route-resolves-to-screen`. Which edge appears depends on the selector and `--depth`: a default-depth `--composable` slice reaches `viewmodel-uses-repository`, and `dao-uses-entity` and `room-database-exposes-dao` appear only at `--depth 3` from the ViewModel.

Relationships not established:

- No complete click-handler-to-state-mutation edge: the click fact and the ViewModel reference are separate, and `refreshUsers()` is not linked from the handler. `uiState` is not indexed as a class-member node.
- No database-to-entity edge from `@Database(entities = [...])`; the entity is reached through the DAO (`dao-uses-entity`).
- No link from a unit test that constructs `UserViewModel` to that class, and no resolution of an interface test double to its interface (`android-test-uses-double` links a test to its doubles only).
- Related-test expansion (`--include-tests`) is bounded and may return only some tests; use `--android-role` or `search --query` to find the rest.

Not performed: Gradle execution or dependency resolution, Android compilation or application launch, Compose rendering, runtime string-resource resolution, manifest merging or effective resource-overlay selection, runtime ViewModel dependency injection, network requests, Room query execution, instrumented or unit test execution, indexing of every Kotlin member independently, and slice traversal of arbitrary depth (`--depth` is bounded and `--include-data-flow` is a fixed edge family).

Component roles (v1.13.0 D2-D): `search --android-role` returns the nodes whose classification carries the role, and that classification is projected from `android-components.json`. For the standard class roles (Activity, Fragment, ViewModel, Service, BroadcastReceiver, ContentProvider, Worker) the component evidence is tied to each declaration: a file import alone no longer gives every class in the file a role (so `--android-role view-model` in the public example returns `UserViewModel` only, not `MainActivity` or `UserUiState`), and a Kotlin superclass declared after a multiline constructor is read by a bounded declaration-header inspection (12 lines, 1500 characters). Role detection remains top-level-only and is not a Kotlin compiler; a declaration whose header cannot be read within those bounds keeps name-suffix or import-plus-suffix evidence only. Re-index to refresh classifications produced by earlier builds.

Analyzer status: `partial` for `android-gradle` (version-less BOM-managed coordinates such as `androidx.compose.ui:ui` produce warnings) and for `classification` (per-entry warnings where no static classification evidence matched) means the artifact was produced with documented gaps. It is not by itself a correctness defect. A zero-result exact selector, or an accepted `--android-role` with no matches, is a valid `status: ok` result and does not show that the application lacks the corresponding runtime behavior.

## search

Discover files, symbols, graph evidence, and specialized static facts.

```powershell
npx @dailephd/my-dev-kit search --index .my-dev-kit --query "UserService" --limit 20 --json
```

### Flags and selectors

- `--index <dir>`: default `.my-dev-kit`.
- `--query <text>`: ranked general search.
- `--intent <relevance|ownership>` (v1.12.6): generic `--query` ranking intent. See "Ownership-oriented search (v1.12.6)" below.
- Web selectors: `--route <path>`, `--storage-key <key>`, `--ui <value>`.
- Android selectors: `--android-route <route>`, `--permission <name>`, `--resource <name>`, `--android-component <name>`, `--composable <name>`, `--test-tag <tag>`, `--android-ui <value>`.
- `--android-role <role>`: one exact supported Android classification role.
- `--limit <n>`: general/role result limit, integer 1 through 100, default 20. Do not assume this changes every specialized selector's own candidate contract.
- `--json`: structured result.

Use one selector family per request. Do not combine `--query` with a web/Android selector. `--android-role` is mutually exclusive with `--query` and every other selector. Exact selectors preserve all ambiguous candidates instead of selecting a fuzzy winner.

Android resources accept documented forms such as `string/app_name`, `@string/app_name`, or a bare name. Manifest components support exact fully qualified name, raw manifest name, or simple name. A simple name may be ambiguous. Composable selection supports its documented name/stable declaration identity. Test-tag selection uses the resolved literal, not an arbitrary Kotlin constant identifier.

```powershell
npx @dailephd/my-dev-kit search --index .my-dev-kit --route "/settings" --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --storage-key "draft.v1" --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --ui "save-button" --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --composable "HomeScreen" --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --test-tag "login_button" --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --android-role view-model --json
```

Use the installed help's closed Android role vocabulary. `compose-ui-component` is a role, not an invented `compose-screen` selector value. An accepted role with no matches can return `status: ok` and an empty result set. A missing optional artifact is not evidence that the application lacks that behavior.

General results expose IDs, kinds, scores/match reasons, paths, and supported semantic/classification/Android metadata. Ranking helps discovery. It does not grant edit authority or prove a unique owner.

Raw `search` ranks available indexed evidence by its existing relevance logic. It does not prefer production files over tests. When test roots are indexed, test files, test-declared symbols, and `describe`/`it`/`test` titles are ordinary search evidence, so a strongly matching test can rank above a production candidate. Search rank alone does not establish production edit ownership. Confirm ownership with `lookup`/`slice` relationships, classification, and `context` role-specific owner selection.

### Ownership-oriented search (v1.12.6)

This subsection documents the published v1.12.6 command surface.

```powershell
npx @dailephd/my-dev-kit search --index .my-dev-kit --query "<behavior or symbol>" --intent ownership --limit 10 --json
npx @dailephd/my-dev-kit search --index .my-dev-kit --query "<behavior or symbol>" --intent relevance --limit 10 --json
```

- `--intent relevance`: the existing relevance ranking. It is the default, so omitting `--intent` is equivalent. Output is unchanged: no `intent` field, no per-result `ownership` object.
- `--intent ownership`: an explicit, opt-in ranking of the same candidate pool for implementation-ownership discovery. The result object carries `intent: "ownership"`, and every result carries an `ownership` object. Plain-text output prints an `Intent: ownership` line and an `ownership: <tier> (<evidence kinds>)` line per result.
- Selector exclusivity: `--intent` is valid only with `--query`. It is rejected with `--route`, `--storage-key`, `--ui`, `--android-route`, `--permission`, `--resource`, `--android-component`, `--composable`, `--test-tag`, `--android-ui`, and `--android-role`. `--intent` without `--query` is rejected. An unknown value is rejected with the allowed values `relevance, ownership`. These are argument errors with exit code 2.
- Ownership tiers, in rank order: `direct-owner`, `production-candidate`, `supporting-evidence`. A result is tier-eligible as a production owner only when it is a file or symbol outside test-scoped, fixture, generated, and docs-only paths and is not classified `test-only`, `docs-only`, or `generated-do-not-edit`. Test-scoped paths include conventional test files and directories and the Android `src/test` and `src/androidTest` source sets (matched as whole path segments, so a production file or symbol that merely contains `androidTest` in its name stays eligible). Ineligible results (tests, fixtures, generated files, docs) are kept and reported as `supporting-evidence`; ownership mode never removes them.
- Provenance: each `ownership.evidence[]` entry has a `kind` and `sourceId`. Direct kinds are `direct-symbol-name`, `classified-primary-edit`, and `production-lexical-match`. Recovery kinds are `indexed-file-dependency`, `resolved-relative-import`, and `same-file-symbol`, which also carry `seedPath`, `targetPath`, and (for imports) the original `specifier`.
- Lexical score and match reasons are preserved: `ownership.lexicalScore` always equals the result `score`, and `matchReasons` is not modified. Ownership adjustments are the tier and tie-breaking order only; no new lexical weights are introduced.
- Grounded one-hop owner recovery: a lexically matching seed file (typically a strongly matching test or usage file) may promote a production file it directly depends on, using only the indexed file-dependency graph, `imports`/`depends-on` file edges, and the file's own relative import specifiers resolved against the indexed path inventory, including NodeNext `./x.js` to `./x.ts`/`./x.tsx` resolution. Recovery is exactly one hop. A recovered file that had no lexical match appears with `score: 0` and no match reasons. Recovered relationships are computed at query time and are not persisted as graph edges.
- Deterministic caps and uncertainty: recovery examines at most 20 seed files, at most 16 recovered files per seed, and at most 128 recovered files overall. When a cap omits supported candidates, the result `warnings` carries an `Ownership recovery is bounded and not exhaustive: ...` message. `--limit` is applied after tiering, so recovery can use the complete relevant pool. When several production owners remain plausible, all stay in the results; ownership mode does not select a unique winner.
- Rankings do not authorize editing. `direct-owner` is static, conservative evidence, not an edit decision. Inspect the exact source, relationships, and closest tests before editing.

Ordinary relevance search is unchanged by this feature. Ownership mode uses no embeddings, no LLM, no network, and no second search engine.

## lookup

Inspect an exact graph node or a supported exact fact selector.

```powershell
npx @dailephd/my-dev-kit lookup --index .my-dev-kit --node "<node-id>" --depth 1 --resolve-classification --json
```

### Flags

- `--index <dir>`: default `.my-dev-kit`.
- `--node <node-id>`: exact graph identity.
- Alternative web selectors: `--route <path>`, `--storage-key <key>`, `--ui <value>`.
- Alternative Android selector: `--android-component <name>`.
- `--depth <n>`: graph traversal depth, default 1.
- `--resolve-classification`: resolve the full available classification entry for node lookup.
- `--direct-external-reference-proof` opts into an additive proof with `--audit-import-target <fact-id> --json` on schema 1.2.0. Batch and stream import-target items opt in with `directExternalReferenceProof: true`.
- `--audit-files`, `--audit-file <relative-path>`, `--audit-import-target <fact-id>` and `--page <n>` (v1.15.0): source-audit selectors, described in [Source-audit selectors](#source-audit-selectors-v1150-unreleased).
- `--json`: structured result.

Do not combine a fact selector with `--node`. Do not assume every `search` selector is also a `lookup` flag. For example, find a composable/resource/test fact with `search`, then pass its exact returned node ID to `lookup`.

Node lookup reports the node, incoming/outgoing edges, neighbors, and available semantic/classification/Android metadata. Component lookup reports explicit found/not-found/ambiguous outcomes and related manifest/source evidence. Preserve ambiguous candidates. Neither a classification role nor a unique textual label proves runtime ownership.

<a id="source-audit-selectors-v1150-unreleased"></a>

### Source-audit selectors (v1.15.0)

Available in v1.15.0. These selectors read the managed `source-audit-evidence.json` artifact that `index` registers in `manifest.json`; see [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md#source-audit-evidencejson-v1150-unreleased) for the artifact and [CONTRACTS.md](CONTRACTS.md#v1150-source-evidence-contracts-unreleased) for the contract.

```powershell
node dist/cli.js lookup --index .my-dev-kit --audit-files --page 0 --json
node dist/cli.js lookup --index .my-dev-kit --audit-file src/service.ts --page 0 --json
node dist/cli.js lookup --index .my-dev-kit --audit-import-target "<import-fact-id>" --json
```

Arguments and exclusivity:

- `--audit-files`: page through the recorded selected-file inventory. `--audit-file <relative-path>`: page through the recorded facts of one exact selected file. `--audit-import-target <fact-id>`: existence proof for one recorded `import` fact. Use exactly one; combining them, or combining any with `--node`, `--route`, `--storage-key`, `--ui`, `--android-component` or `--resolve-classification`, is rejected.
- All three require `--json`. Without it the command fails; there is no plain-text audit format.
- `--page <n>` is valid only with `--audit-files` or `--audit-file`, is zero-based, defaults to `0`, and must be a nonnegative integer. It is rejected with `--audit-import-target` and when no audit selector is present.
- `--audit-file` takes a canonical, forward-slash, project-root-relative selected path. Absolute paths, `..` traversal, backslashes and non-canonical forms are rejected with `INVALID_AUDIT_PATH`.

#### Supplemental Playwright modifier proof (KIT-FACTS-02)

```text
my-dev-kit lookup --index <index-dir> --audit-file <relative-path> --page 0 --test-modifier-proof --json
```

`--test-modifier-proof` requires `--audit-file`, `--json`, effective page zero, and a source-audit artifact using schema `1.2.0`. Page zero is the default when `--page` is omitted. Incompatible options and a nonzero page fail with `INVALID_TEST_MODIFIER_PROOF_SELECTOR`. An unsupported artifact schema fails with `INVALID_TEST_MODIFIER_PROOF_SCHEMA`.

Only explicit `--index` and `--page` may accompany the required selector, JSON flag, and proof flag. The request requires a selected, hash-bearing JavaScript or TypeScript file at most 200,000 bytes with a UTF-8 path of at most 4,096 bytes, with parsed or partial source analysis. An eligible request can still return a legacy-shaped page if the runner or proof cannot be qualified. The extension can report complete or partial coverage. Conditional calls are recorded as syntax and their runtime guards remain unevaluated.

Unnegotiated page-zero requests retain the legacy shape under both artifact schemas. A closed legacy page reader must omit the flag and the batch/stream item property. Facts and pagination stay in the existing contract. See the [proof boundary](CONTRACTS.md#kit-facts-02-proof-boundary).

Pagination:

- The inventory page size is 64 files and the fact page size is 128 facts. The page envelope reports `pageIndex`, `pageSize`, `totalItems`, `totalPages`, `nextPageIndex` and `snapshotId`. `nextPageIndex` is `null` on the terminal page.
- An inventory or file with no items has `totalPages` of 1; page 0 is then a valid empty terminal page. A page beyond the terminal page is an error (`INVALID_AUDIT_PAGE`), not an empty page.
- `--audit-file` for a path that is not in the selected inventory returns a successful result with `status: "not-selected"`, `file: null` and no facts. An unselected path is not evidence that the file does not exist or is clean.
- Inventory pages include the `coverage` object. A complete selected inventory does not mean every file was fully parsed or semantically resolved; read each file's `status` and capability statuses.

Prerequisites and freshness:

- The index must have been written by a build that registers `sourceAuditEvidence` in `manifest.json`. A missing, unregistered, hash-mismatched or invalid artifact fails closed (`AUDIT_EVIDENCE_UNAVAILABLE` or `AUDIT_EVIDENCE_INVALID`); an index from an earlier version is not silently upgraded. Re-run `index`.
- Source containment is authoritative: paths are checked against the indexed project root, and a selected file that changed, was deleted or replaced, or escapes the root through a symlink is rejected as stale (`STALE_SOURCE_EVIDENCE`) rather than reported from old evidence.

`--audit-import-target <fact-id>` returns one JSON object with `status`, `reasonCode`, `candidatePaths`, `selectionComplete`, `originFile`, `sourceSpecifier`, `importFactId` and `snapshotId`. Take the fact ID from `--audit-file` output; do not construct it. `status` is one of:

- `present`: at least one existing eligible candidate is in the selected inventory. This proves candidate existence, not a unique semantic import binding: several candidates can exist, and for Java and Kotlin the resolver may report only one of several source-set candidates, so `candidatePaths` can be incomplete. The recorded fact's own `importResolution` keeps its meaning.
- `proven-missing`: every supported candidate was enumerated, all lie inside the selected roots in a complete, explicit selection, and none exists on disk (checked with a read-only `lstat`). It is never claimed from a partial or unverifiable scope.
- `outside-selected-roots`: a candidate lies outside the selected source roots. This is not proof that the file is missing.
- `indeterminate`: existence could not be established (external or configured specifiers, unsupported shapes, non-enumerable Java/Kotlin/Rust/Python candidates, incomplete selection, unreadable candidates, or a candidate that exists but was not selected). This is not proof that the file is missing.

Exit codes and errors: argument errors and evidence failures exit with code 2. Successful results are JSON on stdout. Failures print a code-prefixed plain-text message such as `INVALID_AUDIT_PAGE: ...`, `AUDIT_FACT_NOT_FOUND`, `AUDIT_FACT_NOT_IMPORT` or `STALE_SOURCE_EVIDENCE`; no JSON error object is guaranteed, so consumers must not parse failures as JSON. Nothing is written to the index or to the target source.

### Bounded audit batches (v1.16.0)

Use one command family per request file.

```text
my-dev-kit lookup --index <index-dir> --audit-batch-file <absolute-json-path> --json
my-dev-kit source --index <index-dir> --audit-batch-file <absolute-json-path> --json
```

The request object has schemaVersion "1.0.0", mode "audit-batch-request", family "lookup" or "source", expectedSnapshotId, selectionFingerprint, and requests. Both identity values come from the selected source-audit artifact. The request file must be valid UTF-8, at most 64 KiB, and a regular file at a canonical absolute path with no symlink or junction hops. Its real parent directory is the caller-owned input directory. The batch selector requires --json and excludes all single selectors, format options, and --out.

Submit 1–32 requests. Each item has an id of 1–64 printable ASCII characters, excluding spaces, a selector, and the fields for that selector. IDs are unique within the batch. Unknown fields are rejected.

| Family | selector | Fields and defaults |
| --- | --- | --- |
| lookup | audit-files | page (0) |
| lookup | audit-file | path, page (0), optional testModifierProof (true) |
| lookup | audit-import-target | factId |
| lookup | audit-import-domain | factId (requires artifact schema 1.2.0) |
| source | exact-file-occurrence | path, literal, context (3) |
| source | exact-file-byte-occurrence | path, needleHex (requires artifact schema 1.2.0) |
| source | line-range | path, start, end, maxLines (160) |

Use canonical forward-slash project-relative paths. Pages are zero-based and line ranges are one-based and inclusive. Batches reuse the authenticated artifact within the invocation. Each live read retains its own containment, source identity, and freshness checks. A batched line range additionally verifies that the exact bytes used to render the range match the snapshot.

Batch and stream clients request the supplemental proof per item with `"testModifierProof": true` on a page-zero `audit-file` request. Omit the property for legacy behavior. Other values, selectors, or page positions are invalid input (`INVALID_AUDIT_BATCH`). An explicit request against an artifact other than schema `1.2.0` returns the item error `INVALID_TEST_MODIFIER_PROOF_SCHEMA`. Request the extension on the item itself. The top-level batch and stream selectors do not accept the standalone proof flag. If the supplemental proof would exceed the response budget, the transport can return the legacy page when it fits.

The response envelope has schemaVersion "1.0.0", mode "audit-batch", family, snapshotId, selectionFingerprint, inputSha256 (the exact request file digest), requestedCount, returnedCount, complete, and ordered results. Each result echoes id and selector. An item with status "ok" carries its original selector JSON in response. An item with status "error" has error.code and error.exitCode and carries no evidence. Expect known standalone error codes where available, with UNSAFE_SOURCE and COMMAND_ERROR for errors without a standalone code.

Any item error makes complete false and sets exit 2. Invalid input, artifact or identity errors, and output over 8 MiB fail globally with exit 2 and no response envelope. Accept a usable batch only after verifying the exit, the complete JSON envelope, the identities and counts, and the ordered IDs and selectors. Envelope completeness describes delivery of the requested responses. Per-item paging, proof and coverage fields retain their original meaning, including partial, truncated or indeterminate evidence.

### Finite audit streams (v1.16.0)

Use an absolute index directory. The stream accepts the existing batch selectors for its command family.

```text
my-dev-kit lookup --index <absolute-index-dir> --audit-stream --json
my-dev-kit source --index <absolute-index-dir> --audit-stream --json
```

Send one UTF-8 JSON record terminated by LF, then read its response before sending the next record. The first request authenticates the session index and returns its snapshot and selection identity. Compare both identities on every response before using its proof.

```json
{"schemaVersion":"1.0.0","requestId":"frame-1","requests":[{"id":"page-0","selector":"audit-files","page":0}]}
```

Frame IDs use 1–64 printable ASCII characters excluding spaces, and are unique within one process. Each input record contains 1–32 existing batch items. Item IDs are unique within their frame. The input limit is 64 KiB excluding LF, and the output limit is 8 MiB including LF and the stream envelope.

Every response carries schemaVersion "1.0.0", requestId and status. A complete response embeds the existing batch envelope in batch. Its inputSha256 authenticates the exact bytes of the input record excluding LF, including any trailing CR. An incomplete response embeds an incomplete batch envelope or an error with code and fatal. Do not use any item from an incomplete frame as evidence. If an input has no valid ID, requestId is null.

Submit at most 8,192 frames. Close stdin to finish. An incomplete frame makes the final exit code 2. A typed item failure or response overflow can be followed by an independent frame. Framing, duplicate ID, index identity and read failures are fatal. Partial lines at EOF are rejected. In the v1.16.5 development correction, 60 seconds awaiting the next frame after a completed response retires the process without an extra response when no partial input is buffered. The exit code still reflects any prior incomplete response. A timeout before the first request or with partial input is fatal. The 30-second output limit and 100-minute session deadline still apply. A frame in a synchronous proof reader is checked before its response is emitted. Use a caller-owned process timeout and require the terminating LF before consuming a frame.

The session reauthenticates the manifest and registered source-audit artifact for each frame and rejects index changes. Parsed static metadata can be reused only after that check. Source ranges use their current symbol and classification data. Each live query retains its original freshness, containment, source-byte and proof checks.

## source

Retrieve bounded current source corresponding to indexed identity or a supported source selector.

### Primary modes

```powershell
npx @dailephd/my-dev-kit source --index .my-dev-kit --node "<source-node-id>" --format numbered
npx @dailephd/my-dev-kit source --index .my-dev-kit --file src/editor.tsx --symbol EditorShell --format numbered
npx @dailephd/my-dev-kit source --index .my-dev-kit --file src/editor.tsx --start 20 --end 80 --format numbered
npx @dailephd/my-dev-kit source --index .my-dev-kit --contains "save-button" --path src --context 5 --format json
npx @dailephd/my-dev-kit source --index .my-dev-kit --react-region "<indexed-region-name>" --format numbered
```

### Flags

- `--index <dir>`: default `.my-dev-kit`.
- `--node <node-id>`: source-capable graph node.
- `--file <path>` with `--symbol <name>`: exact symbol in a file.
- `--file <path>` with `--start <n>` and `--end <n>`: bounded numbered range.
- `--contains <string>`: exact text matches across indexed source files, including test files indexed beneath a selected `--src` root. Files outside the indexed roots are not searched. With `--file <path>` and `--json` (v1.15.0) it instead searches exactly one selected file; see [Exact-file occurrences](#exact-file-occurrences-v1150-unreleased).
- `--context <n>`: bounded context around exact matches. Use installed help for its documented default and maximum.
- `--path <prefix>`: indexed source-path prefix filter for `--contains` (for example `--path tests` or a specific test file path).
- `--react-region <region>`: indexed React component/hook/JSX/prop-type region name, not a new arbitrary region taxonomy.
- Web selectors: `--route <path>`, `--storage-key <key>`, `--ui <value>`.
- Android selectors: `--android-route <route>`, `--resource <name>`, `--composable <name>`, `--android-ui <value>`, `--test-tag <tag>`.
- `--max-lines <n>`: maximum returned lines, default 160.
- `--continue-from <n>`: continue a file from an explicit line, requires `--file`.
- `--continue`: continue the preview window for `--node` or `--file --symbol`.
- `--include-imports`: include local import declarations.
- `--include-local-types`: include local type/interface/enum definitions.
- `--include-props`: include prop types.
- `--include-local-components`: include locally rendered child components.
- `--include-local-deps`: include supported local types, props, constants, and helpers.
- `--expand-to-local-dependencies`: alias for `--include-local-deps`.
- `--include-local-component-tree`: bounded local React component-tree bundle for symbol mode.
- `--prop <name>`: highlight a prop within that local-component-tree output.
- `--include-compose-tree`: bounded Compose child-composable bundle, requires `--composable`.
- `--max-bundle-lines <n>`: total bundle line cap, default 300.
- `--max-blocks <n>`: bundle block cap, default 20.
- `--format <json|plain|numbered>`: output format.
- `--out <path>`: write the selected output.
- `--json`: alias for JSON format.

Select one coherent source mode. Do not combine unrelated web/Android selectors or invent source flags from another command. `--android-component` and `--permission` are not direct `source` selectors in this surface. Retrieve a supported exact node instead. Paths remain contained by the indexed project root.

<a id="exact-file-occurrences-v1150-unreleased"></a>

### Exact-file occurrences (v1.15.0)

Available in v1.15.0. It reuses the existing `source` family and `--contains`; it is distinct from the cross-file `source --contains <literal>` above, which is unchanged.

```powershell
node dist/cli.js source --index .my-dev-kit --file tests/one.test.ts --contains "seed.json" --context 2 --json
```

- `--file <relative-path> --contains <literal> --json` is the exact-file form. `--json` is required. `--out` and `--path` are rejected. The value must be non-empty and must not contain a line break. `--context` is the context-line count (default 3, maximum 40; a negative value is rejected).
- The path must be an exactly selected file of the index's source-audit inventory: canonical, forward-slash and root-relative. An unselected, unknown, deleted, traversing or symlink-escaping path is rejected rather than answered; so is a file whose live content no longer matches the recorded hash (`STALE_SOURCE_EVIDENCE`). It never falls back to cross-file search.
- Matching is a literal substring search over the file's UTF-8 text, not a regular expression. Comments and ordinary string literals count as raw occurrences; an occurrence is not automatically a syntactic reference or a semantic use. The query applies no Lab audit policy and produces no findings or severities.
- Limits: at most 200000 bytes of the file are scanned, at most 200 matches are returned, and at most 40 context lines per match.
- The result (`mode: "exact-file-occurrence"`) reports `snapshotId`, `filePath`, `value`, `scannedBytes`, `complete`, `reasonCode`, `matchCount`, `returnedMatches`, `truncated` and `matches` (`line`, `column`, `windowStart`, `windowEnd`, `content`).
- `complete: true` means the recorded content hash matched the live bytes, the whole file was valid UTF-8 within the scan limit, and the match list was not capped. Only then is a zero-match result valid evidence of absence. `complete: false` carries a `reasonCode` (`CONTENT_HASH_UNAVAILABLE`, `FILE_NOT_VALID_UTF8`, `FILE_EXCEEDS_SCAN_LIMIT` or `MATCHES_TRUNCATED`) and does not establish absence: unhashed, oversized, invalid or truncated content never produces complete-absence evidence, though matches already found are still reported.
- Errors exit with code 2 and a code-prefixed plain-text message; no JSON error object is guaranteed. Nothing is written to the index or to the target source.

### Source continuation and local dependency expansion (v1.4.0)

```powershell
npx @dailephd/my-dev-kit source --index .my-dev-kit --file src/editor.tsx --symbol EditorShell --continue --format numbered
npx @dailephd/my-dev-kit source --index .my-dev-kit --file src/editor.tsx --continue-from 161 --max-lines 160 --format numbered
npx @dailephd/my-dev-kit source --index .my-dev-kit --file src/editor.tsx --symbol EditorShell --include-local-deps --max-bundle-lines 300 --max-blocks 20 --format json
```

Inspect `continuationCursor` and its next line/`eof`/`symbolBoundaryKnown`/`reason` rather than assume complete symbol coverage. Numbered output can report continuation/EOF markers. In the published v1.12.5 package, symbol end bounds are not universally compiler-exact. An incomplete preview is not permission to infer missing code.

### Known and unknown symbol boundaries (v1.12.6)

This subsection documents the published v1.12.6 behavior.

`source --file <path> --symbol <name>` and the symbol-node form `source --node symbol:<path>#<name>` use one boundary contract.

- Known boundary: the index symbol record carries a valid inclusive `endLine` (an integer at or after the declaration `line` and within the indexed file). The initial window is the whole symbol when it fits within `--max-lines`; the historical 20-line preview is not applied. The result reports `symbolBoundaryKnown: true` on any continuation cursor.
- Oversized known symbol: only `--max-lines` lines are returned, with a cursor of `reason: "window-capped"`. `--continue`, and `--continue-from <n>` with `--file` plus `--symbol`, return further windows that stop at the recorded symbol end and never include the following declaration.
- Completed known symbol: when the whole symbol has been returned, no `continuationCursor` is emitted. Asking to continue past a known end (`--continue` for a symbol whose first window already reached its end, or `--continue-from` beyond the end) returns an empty, terminal result with a warning that retrieval is complete, not content from the next declaration. `--continue` always resumes from the end of the first window; use `--continue-from <n>` to walk further windows of a symbol larger than two windows. A `--continue-from` before the symbol start is rejected.
- Unknown boundary: Kotlin and Java generic symbols, symbols from an index written by an earlier version (no `endLine`), symbols in a file the parser reported errors for, and any malformed or out-of-range `endLine` keep the conservative initial preview of at most 20 lines, `symbolBoundaryKnown: false`, and continuation `reason: "symbol-end-unknown"`. Use `--continue`, `--continue-from`, or explicit `--start`/`--end` ranges as before.
- Staleness: if the indexed `endLine` exceeds the current file's line count, the command fails with a stale index/source mismatch error and asks for a re-index rather than reporting a false complete symbol.
- `--max-lines` remains an absolute bound on returned lines.
- Source bundles: the bundle flags (`--include-local-types`, `--include-props`, `--include-local-components`, `--include-local-deps`, `--expand-to-local-dependencies`) consume the same validated `endLine`. A generic symbol with a trusted end is returned as exactly its declaration, capped at `--max-lines`, and never includes the following declaration. A completed known symbol is not marked truncated and `continuationCursors` is an empty array; a known symbol larger than `--max-lines` returns a capped, truncated first window and a `window-capped` cursor that stays inside the symbol. Expanded local types, helpers, and constants use the exact end when one is trusted. Without a trusted end (Kotlin, Java, old indexes, malformed values) the bundle keeps its labeled bounded preview and cursor, with the lower-confidence next-symbol heuristic for expansions; frontend-semantic ranges apply when no trusted generic end exists. A trusted end beyond the current file fails as a stale index.
- Unchanged: line-range retrieval, `--contains`, React-region, local-component-tree, and Android artifact-backed source modes keep their own existing boundary evidence.

There is no stateful cursor-token API. A continuation is expressed with the existing `--continue` and `--continue-from` options plus the cursor fields in the JSON result.

Local expansion is direct, same-file evidence, not cross-file dependency closure or runtime tracing. Follow cross-file graph candidates with separate source calls. Bundle metadata and omission/cap warnings remain visible. Record a justified whole-file fallback when the bounded path cannot establish a required invariant.

### Local React tree, prop and event context

```powershell
npx @dailephd/my-dev-kit source --index .my-dev-kit --file src/editor.tsx --symbol EditorShell --include-local-component-tree --prop onSave --max-bundle-lines 300 --format json
npx @dailephd/my-dev-kit slice --index .my-dev-kit --node "<react-component-node-id>" --include-prop-flow --include-event-handlers --depth 2 --json
```

The source bundle follows supported local component relationships. It is not a universal inter-file React tree, a guarantee that a component renders, or a standalone `trace-props`/`trace-events` command. Use exact source and tests for dynamic cases.

### Android source and Compose tree

```powershell
npx @dailephd/my-dev-kit source --index .my-dev-kit --composable "HomeScreen" --include-compose-tree --max-bundle-lines 200 --format json
npx @dailephd/my-dev-kit source --index .my-dev-kit --android-route "home" --format numbered
npx @dailephd/my-dev-kit source --index .my-dev-kit --resource "string/app_name" --format numbered
```

Exact selector ambiguity remains explicit. A resource or route may resolve to more than one candidate. The Compose tree is bounded and root-first. It does not execute Compose, navigation, ViewModel scoping, resource selection, or test actions.

## slice

Build a bounded neighborhood or a supported specialized fact slice.

```powershell
npx @dailephd/my-dev-kit slice --index .my-dev-kit --node "<node-id>" --depth 2 --direction both --json
```

### Flags

- `--index <dir>`: default `.my-dev-kit`.
- `--node <node-id>`: exact focus node.
- Web selectors: `--route <path>`, `--storage-key <key>`, `--ui <value>`.
- Android selectors: `--android-route <route>`, `--android-component <name>`, `--composable <name>`.
- `--depth <n>`: graph depth, default 1.
- `--direction <both|incoming|outgoing>`: default `both` for graph traversal.
- `--include-prop-flow`: supported local React prop-flow edges.
- `--include-event-handlers`: supported local React event-flow edges.
- `--include-tests`: test references for web reachability, or bounded related Android test evidence for supported graph/Android selection.
- `--include-storage`: storage facts in a web reachability slice.
- `--include-ui`: UI facts in a web reachability slice.
- `--include-viewmodel`: directly resolved ViewModel candidates, requires `--composable`.
- `--include-navigation`: navigation-call/route candidates, requires `--composable`.
- `--include-data-flow`: the fixed Android ownership/data-flow edge family for `--node`, `--composable`, `--android-route`, or `--android-component`.
- `--out <path>`: output path for the normal graph-slice write path.
- `--json`: structured stdout.

### Selector boundaries

Do not combine `--node` with a specialized focus selector. `--include-storage` and `--include-ui` belong to web reachability selection. `--include-viewmodel` and `--include-navigation` require a composable.

**`--include-data-flow` is Android-specific.** It is rejected with web `--route`, `--storage-key`, and `--ui`. Do not document it as universal web API/service/Prisma tracing. Use actual static edges and bounded source to investigate missing web relationships.

Specialized web reachability results come from their own artifact contract rather than an arbitrary code-graph traversal. Do not assume generic graph options or `--out` control every specialized branch. Capture JSON stdout explicitly when a specialized command does not persist an output itself.

### Web reachability

```powershell
npx @dailephd/my-dev-kit slice --index .my-dev-kit --route "/settings" --include-storage --include-ui --include-tests --json
npx @dailephd/my-dev-kit slice --index .my-dev-kit --storage-key "draft.v1" --include-ui --include-tests --json
```

Route/storage/UI facts and referenced tests are static candidates. They do not prove that the route is visited, a storage condition holds, a UI target is visible, or a test passed. Missing dynamic relationships must not be treated as safe exclusion from regression testing.

### Android-role search and data-flow slicing (v1.12.0)

```powershell
npx @dailephd/my-dev-kit search --index .my-dev-kit --android-role view-model --json
npx @dailephd/my-dev-kit slice --index .my-dev-kit --composable "HomeScreen" --include-viewmodel --include-navigation --depth 2 --json
npx @dailephd/my-dev-kit slice --index .my-dev-kit --node "<viewmodel-node-id>" --include-data-flow --include-tests --depth 2 --json
```

The Android data-flow allowlist covers existing Activity/Compose/ViewModel/Repository/DAO/Entity/Retrofit/Room-database/route-to-screen relationships within depth bounds. Related tests expand bounded file/class/method/fact evidence for reached supported production nodes. Inspect `androidDataFlow` and `androidTests` summaries when present.

This remains static analysis. No dependency injection, database query, Retrofit request, test execution, or complete coverage is established.

### Android command examples (public example)

These commands span `index`, `search`, `lookup`, `slice`, `source`, `context`, and `view`; each was run against `examples/basic-android-kotlin` with a source-checkout build (`node dist/cli.js`, the same surface as the published package). Run them from the repository root. `IDX` stands for `examples/basic-android-kotlin/.my-dev-kit`.

```powershell
node dist/cli.js index --root examples/basic-android-kotlin --src app/src/main --src app/src/test --src app/src/androidTest --out .my-dev-kit --json
node dist/cli.js search --index IDX --composable UserHomeScreen --json
node dist/cli.js search --index IDX --test-tag refresh_users_button --json
node dist/cli.js search --index IDX --android-component MainActivity --json
node dist/cli.js lookup --index IDX --android-component MainActivity --json
node dist/cli.js source --index IDX --android-route settings --format numbered
node dist/cli.js source --index IDX --resource string/user_screen_title --format numbered
node dist/cli.js slice --index IDX --android-route settings --json
node dist/cli.js slice --index IDX --composable UserHomeScreen --include-data-flow --json
node dist/cli.js slice --index IDX --node "symbol:app/src/main/kotlin/com/example/kitdemo/UserViewModel.kt#UserViewModel" --include-data-flow --depth 3 --json
node dist/cli.js slice --index IDX --node "symbol:app/src/main/kotlin/com/example/kitdemo/data/UserRepository.kt#UserRepository" --depth 1 --json
node dist/cli.js slice --index IDX --composable UserHomeScreen --include-tests --json
node dist/cli.js search --index IDX --android-role android-unit-test --json
node dist/cli.js source --index IDX --file app/src/main/kotlin/com/example/kitdemo/data/UserDao.kt --start 1 --end 12 --format numbered
node dist/cli.js source --index IDX --file app/src/main/kotlin/com/example/kitdemo/UserHomeScreen.kt --continue-from 10 --max-lines 10 --format numbered
node dist/cli.js context --index IDX --role architecture --query "Locate the owner for changing the UserHomeScreen layout" --out IDX/home-architecture.json --json
node dist/cli.js view --index IDX --graph compose-navigation --format dot --out IDX/compose-navigation.dot --json
```

Expected results for the example:

- `--composable UserHomeScreen` returns one `android-composable` result with `matchKind: composable-name`. `--test-tag refresh_users_button` returns one `android-compose-fact` (`resolved-test-tag`) in `UserHomeScreen.kt`. `--android-component MainActivity` returns the manifest component with `sourceClassCandidates` pointing to the `MainActivity` symbol.
- Route and resource retrieval return `AppNavigation.kt` (`composable("settings")`) and `strings.xml` (the `user_screen_title` definition). The route slice has a `compose-navigation-targets-route` edge and a `compose-route-resolves-to-screen` edge.
- `--include-data-flow` is limited by `--depth` and reports `androidDataFlow` with `truncated: false` for these inputs; the ViewModel depth-3 slice reaches the DAO, entity, and Room database edges.
- The repository slice at depth 1 returns `repository-uses-dao` and `repository-uses-service`.
- `--include-tests` adds `androidTests` and the instrumented test's methods; `--android-role android-unit-test` returns the five `UserViewModelTest` nodes under `app/src/test`.
- A `source` window ends with a `[CONTINUE: ... from line N (reason: ...)]` marker when capped; pass N to `--continue-from`.
- Selector behavior with no match: `search --composable NoSuchScreen` and `search --android-role generated-file` return an empty result list (`status: ok`) and exit 0, `lookup --android-component NoSuchActivity` returns `status: not-found`, and `source --android-route nosuchroute` prints `Status: not-found`. In this example every exact selector above resolves to one candidate, so no exact-selector ambiguity occurs; the free-text `search --query UserViewModel` returns the production class and its test with the same score, which is the ambiguity to resolve by path and classification.

Take node IDs from `search` output. Identity forms such as `symbol:<path>#<Name>`, `android-compose-declaration:<path>#<Name>`, and `android-test-method:<path>#<Class>.<method>` are name-based. IDs that embed a position (`::testtag#0@L23`, the `#1` route ordinal, `strings.xml#value:1`, the manifest `:0` ordinal) can change when the source changes, so do not copy them into long-lived notes. There is no `trace-state` command, no arbitrary Kotlin-member selector, no `compose-screen` role, no manifest-merging option, and no unlimited slice traversal.

## view

Render a selected graph artifact as DOT, SVG, or PNG.

```powershell
npx @dailephd/my-dev-kit view --index .my-dev-kit --graph code --format dot --out .my-dev-kit/code.dot --json
```

### Flags and graph selections

- `--index <dir>`: default `.my-dev-kit`.
- `--graph <selection>`: default `code`.
- `--format <dot|svg|png>`: default `dot`.
- `--out <path>`: default a `graph.<format>` file under the index.
- `--edge-style <semantic|labeled|minimal>`: default `semantic`.
- `--allow-dot-fallback`: write DOT if Graphviz is unavailable for a requested SVG/PNG.
- `--json`: report artifact/output paths, actual/requested format, node/edge counts, Graphviz/fallback use, and warnings.

Graph selections are exactly:

```text
code
data-model
model-view-lineage
react-component
react-flow
react-prop-event-flow
frontend-test
route
browser-storage
ui-reachability
android-module
android-manifest
android-navigation
compose-ui
compose-navigation
android-test
```

Use explicit distinct output paths when generating several views, otherwise the common default filename can be overwritten.

DOT needs no Graphviz. SVG/PNG require it unless fallback is enabled. Read the returned actual format and output path rather than assume a requested `.svg` was produced. Fallback can change the output extension to `.dot`.

```powershell
npx @dailephd/my-dev-kit view --index .my-dev-kit --graph react-prop-event-flow --format dot --out .my-dev-kit/react-flow.dot --json
npx @dailephd/my-dev-kit view --index .my-dev-kit --graph model-view-lineage --format svg --allow-dot-fallback --out .my-dev-kit/lineage.svg --json
npx @dailephd/my-dev-kit view --index .my-dev-kit --graph compose-navigation --format dot --out .my-dev-kit/compose-navigation.dot --json
```

Compose/Android views filter already-projected graph evidence. Empty applicable views can be valid. `compose-navigation` follows the supported composable/click/navigation/route/screen chain without adding unrelated facts. `android-test` distinguishes static test hierarchy and production references. A rendered graph is not application/browser rendering, causal explanation, or coverage proof.

## data-model

Generate/inspect data-model artifacts or build conservative model-to-view lineage.

```powershell
npx @dailephd/my-dev-kit data-model --index .my-dev-kit --json
npx @dailephd/my-dev-kit data-model --index .my-dev-kit --entity User --json
npx @dailephd/my-dev-kit data-model --index .my-dev-kit --field User.email --json
npx @dailephd/my-dev-kit data-model --index .my-dev-kit --trace-view User --json
npx @dailephd/my-dev-kit data-model --index .my-dev-kit --field User.email --trace-view --json
```

### Flags

- `--index <dir>`: required existing index.
- `--out <dir>`: generated artifact directory, default the index. In entity/field inspection it also selects the artifact directory read by that mode.
- `--entity <name-or-id>`: exact entity inspection.
- `--field <entity.field>`: exact field inspection.
- `--trace-view [entity]`: lineage generation for a specified entity or selected field.
- `--json`: structured output.

Do not combine `--entity` with `--field` or with `--trace-view`. Generation writes model artifacts. Trace mode writes `model-view-lineage.json` and its supported registration/output evidence. This command is read-only toward application source but is not necessarily read-only toward the index directory. Preserve immutable snapshots before generating additional artifacts inside them.

Supported static lineage follows explicit model identity through direct transformations, view-model/prop assignments, and JSX rendered fields. It does not connect to a database, validate a migration, prove route-aware reachability, inspect browser state, or guarantee complete application-wide data flow. Keep canonical entities, projections, UI state, and persistence representations distinct.

## context

Use `context --request request.json --out capsule.json --audit-out audit.json`
with a `test-implementation` request to opt into responsibility-specific
evidence. Supply `testResponsibilityRefs` as string IDs and assign exact
selectors to each ID in `responsibilityGrounding`. See the
[context contract](CONTRACTS.md#ecosystem-responsibility-boundary) for selector
validation and evidence limits. To attribute a concrete launcher lane, use a
test script selector such as
`{"manifest":"package.json","script":"test:browser:lane","args":["smoke"]}`.
This records a static command witness without invoking the lane.

Generate a bounded context capsule and optional matching retrieval audit for a task-like query. Modes adjust ranking. Roles add stage-specific evidence responsibilities. They are independent dimensions.

```powershell
npx @dailephd/my-dev-kit context --index .my-dev-kit --query "Locate the owner and contracts for changing saved drafts" --mode feature-add --role architecture --out .my-dev-kit/architecture-context.json --audit-out .my-dev-kit/architecture-audit.json --json
npx @dailephd/my-dev-kit context --request context-request.json --json
```

### Flags

- `--index <dir>`: default `.my-dev-kit` unless supplied through structured input.
- `--query <text>`: task query, or use the structured request's query.
- `--out <path>`: capsule path, or structured request `output`.
- `--audit-out <path>`: audit path, or structured request `auditOutput`.
- `--mode <general|feature-add|subsystem>`: default `general`.
- `--role <architecture|implementation|test-implementation>`: optional stage role.
- `--request <path>`: structured `ContextRequest` JSON.
- `--max-candidate-files <n>`: positive retained-candidate-file cap.
- `--max-source-slices <n>`: positive source-slice cap.
- `--max-graph-nodes <n>`: positive graph-node cap.
- `--max-graph-edges <n>`: positive graph-edge cap.
- `--no-source`: suppress source-slice/bundle selection, not graph/metadata evidence.
- `--json`: structured command output.

Query interpretation: for lexical candidate discovery, `context` may drop the bare lowercase low-information connector words `a`, `to`, `in`, and `the` from a multiword natural-language query, so that incidental substring matches on those words cannot dominate owner selection. The original query is preserved in the capsule, and the query actually searched is recorded in `queryPlan.searchQueries` and in the audit `run-search` step.

Android task intent (v1.13.0 D2 correction): the internal Android intent model used by `context` ranking ignores layer terms inside exclusion clauses (`without`, `except`, `excluding`, `preserving`, `do not`, `don't`, `must not`, `should not`, `but not`) and dependency clauses (`from`, `using`, `via`, `through`, `calling`), each ending at punctuation, `but`, `then`, `instead`, `so`, `while`, or a new marker, or after 8 words. Those terms remain in the lexical query and in candidate, graph, and dependency evidence. Bare `layout` and `presentation` are UI terms, and only when no intent term matched does a CamelCase identifier ending in `Screen`, `ViewModel`, `Repository`, `Dao`, or `Entity` imply its layer. There is no new option or request field. Query sensitivity and genuine multi-owner ambiguity remain; see [WORKFLOWS.md](WORKFLOWS.md#d2-context-owner-selection-is-unresolved). Quoted phrases, paths, routes, identifiers, capitalized words, single-term queries, and queries made only of connector words are never altered. This applies only to `context`; the public `search` command keeps its existing tokenizer and ranking.

### Structured requests and role boundaries

Use schema `1.0.0` and the exact current fields defined in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md). A small architecture request is:

```json
{
  "schemaVersion": "1.0.0",
  "role": "architecture",
  "query": "Locate the owner, extension point, contracts and tests for saved drafts",
  "index": ".my-dev-kit",
  "mode": "feature-add",
  "requestedEvidenceKinds": ["owner", "dependencies", "contracts", "closest-tests"],
  "output": ".my-dev-kit/architecture-context.json",
  "auditOutput": ".my-dev-kit/architecture-audit.json"
}
```

Structured input supports the documented root/index, focus files/symbols, changed files/symbols, coherent before/after index pair, upstream artifact references, test responsibility IDs, evidence kinds, limits, and output fields. Use only the actual schema. The CLI is not a one-flag-per-field interface. Explicit CLI/request disagreements follow normalization/validation and must not be assumed to silently override one another.

For test work, derive changed surfaces from actual edits or matching index differences, not a stale planned file list. `testResponsibilityRefs` contains string IDs. Responsibility criticality stays with the planner/consumer contract rather than being fabricated as extra producer fields.

### Context capsule and retrieval audit

The capsule identifies the request/index, ranking/focus, retained candidates, graph/source evidence, metadata summaries, warnings, and adequacy. It is not a raw graph or whole-source dump. Use `source` for the exact code needed after selection.

Role-aware evidence includes selected owners/contracts/tests, evidence groups, requested/applied limits, condition coverage, required/optional omission, full-file fallback information, freshness, responsibility mapping, and provenance. The audit records steps and the same material readiness/identity summaries. Generated capsule/audit parity is checked before successful writes. Do not repair a contradiction by editing either artifact manually.

Inspect `contextAdequacy`, `roleAdequacy`, `roleConditionCoverage`, freshness, unresolved evidence, and `truncation.requiredEvidenceLost` where applicable. Optional or redundant truncation does not automatically block. A required witness lost to allocation, a missing required condition, stale evidence, or a material conflict does.

Freshness is derived from the provided and active index identities. A directory named current, a reused version number, or two identical index paths is not an independent proof that the source worktree has not changed. Refresh required evidence against actual current source.

### v1.12.1 evidence limits and required witnesses

Architecture/implementation evidence groups distinguish per-group limits, final required-witness loss, optional omissions, and no-candidate absence. Do not treat every capped group as a required failure, and do not ignore the loss of a required condition merely because another group is populated. Inspect requested and applied limits plus condition coverage rather than only overall candidate count.

### v1.12.3 context and test-responsibility corrections

Role readiness distinguishes an early focus-source retrieval limitation from a genuinely missing role requirement. The implementation may recover from a narrowly supported base source-selection failure when the actual role conditions independently hold. This is not permission to relabel arbitrary insufficient output as sufficient.

Structure-aware Python contract evidence is not restricted to suggestive filenames alone. Test-responsibility mapping distinguishes behavior/test/expected-result evidence from execution-command metadata under the current contract. Consult the detailed fields and retained diagnostics in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md), and inspect the actual generated result rather than assume every Python project is now fully understood.

### Android-aware context ownership

No new Android context flag is needed. Supported intent/evidence can favor the Compose owner for UI work, ViewModel for linked state work, and Repository for data-loading work. Reported conflicts can include generated/test primary targets and ambiguous/unresolved ownership. `test-implementation` still requires current changed-production evidence and appropriate responsibility mapping.

This Android policy is not a universal web architecture policy. A frontend fact or unique candidate is not automatically a safe edit owner. Preserve unresolved alternatives and verify source contracts.

### Orchestrator and Lab integration

Orchestrator does not automatically run my-dev-kit. A coding agent supplies the generated raw evidence and the required supplemental packet/report through the consumer's exact current contract. These are not new native context stages. Producer adequacy, Orchestrator readiness, actual test results, and Lab findings remain separate authorities.

Do not assume Lab's fixed context-integrity smoke accepts an arbitrary capsule/run directory. Use the [ecosystem guide](ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md) for validated command boundaries and explicitly manual/library integrations.

## graph-diff

Compare two existing index directories without running `index` or modifying either input.

```powershell
npx @dailephd/my-dev-kit graph-diff --before .my-dev-kit-before --after .my-dev-kit-after --json
```

Flags are exactly `--before <index-dir>`, `--after <index-dir>`, and `--json`. Both indexes are required. There is no `--out`, `--fail-on-change`, or source-edit mode in this command. Use appropriate shell redirection to save JSON.

The result reports added/removed/changed graph nodes and edges, supported symbol-index changes, manifest/analyzer metadata changes, classification changes where available, and warnings. Comparison uses existing stable identities, not fuzzy rename inference. A rename or incompatible identity may appear as removal/addition. It does not enumerate and recursively diff every arbitrary file in the directory.

In v1.15.0, a manifest-registered API relationship
artifact on either side also produces the optional `apiRelationshipImpact` section.
It validates persisted snapshot integrity and source-universe identity, reports
bounded observed contract/relationship changes and directly associated potential
impacts, and preserves unresolved/unsupported evidence. Each collection is capped
at 64 with explicit counts and incomplete/truncated qualifications. Neither artifact
registered leaves the original output shape intact. One-sided or untrustworthy
evidence does not establish additions/removals. This section certifies no runtime
compatibility or breakage; see [CONTRACTS.md](CONTRACTS.md#kit-api-01-contract-oriented-graph-diff-evidence-v1150-unreleased).

Exit 0 means a valid comparison, including one with differences. Graph equality is not runtime equivalence. Dependency upgrades, configuration, dynamic behavior, or omitted source roots can change behavior without a useful graph delta. Use Git differences, project tests, and runtime evidence as required.

## Cross-tool command composition

The [ecosystem workflow guide](ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md) is the sole home for cross-repository recipes. This section defines how to use this command reference without importing foreign syntax.

The command-by-command compatibility audit is in [section 9.15 of the ecosystem guide](ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md#915-command-surface-compatibility-map). It distinguishes direct file/CLI handoffs, programmatic adapters, manual synthesis, complementary evidence, and look-alike artifacts that are **not** directly compatible. Use that classification before wiring my-dev-kit output into another ecosystem tool.

- Use my-dev-kit for static evidence. Use the target project's commands for builds, databases, test execution, browser actions, and application startup.
- Use `my-dev-kit-orchestrator` for its own eight-command lifecycle. `DIRECT_IMPLEMENTATION` and `FULL_STAGE_CONTEXT` are workflow policies, not its `--mode` values.
- Use installed `my-dev-kit-lab security validate` and `my-dev-kit-lab audit` where supported. Put its global `--workspace` before the command. Do not run Lab's source-checkout npm aliases in the target project.
- Use `my-frontend-observer` for its own local browser observations and evaluations. Its current package is `@dailephd/my-frontend-observer`, while the executable remains `my-frontend-observer`. Observer 0.8.1 provides the project workflow `init`, `capture baseline`, and `check baseline --json`. Bounded-context/correction functions also remain library APIs. Do not invent additional CLI subcommands for those functions.
- Do not pipe unrelated JSON artifacts together without a documented consumer. Runtime/static correlation needs explicit candidate evidence, not equal-looking names.
- Preserve semantic results. A graph-diff difference, partial observation, incomparable comparison, or not-evaluated fidelity result can accompany exit 0. Observer project `check` distinguishes PASS, FAIL, REVIEW_REQUIRED, and BLOCKED. Comparison alone remains REVIEW_REQUIRED. Required acceptance must inspect the actual result.
- A complete full-stack task requires real backend/client/UI wiring, applicable use-case tests, protected behavior, and final-state runtime evidence. None of these is established by a context command alone.

Companion syntax and limitations are linked from the ecosystem guide. There is no requirement to find or synchronize private local ecosystem `.txt` files.

## Development and unsupported surfaces

`npm run build`, `npm test`, `npm run typecheck`, `npm run docs:check`, `npm run verify`, and `npm run benchmark:retrieval` are source-checkout maintainer commands. They are not extra installed CLI commands. In the reviewed package, `verify` runs typecheck/build/docs checks and does not replace `npm test`.

The v1.7 retrieval-regression suite is maintainer tooling. The `benchmark:retrieval:android` script is available from a source checkout; it is not an installed CLI command. See [DEVELOPMENT.md](DEVELOPMENT.md#v1130-android-retrieval-regression-suite).

There is no current standalone `refs`, `trace-props`, `trace-events`, web/full-stack execution, watch, deployment, browser-observation, security, or automatic workflow command in my-dev-kit. Use supported `source --contains`, local component-tree/flow options, and companion tools where appropriate. Future plugin/retrieval API work remains roadmap scope, not installed behavior.

### Source-checkout security tests

Run `npm run test:security` from the Kit source checkout with development dependencies installed. This runs Vitest against `tests/security`. It is a contributor script.

### Private external Lab qualification

From the Kit implementation checkout, use the private driver with an approved distribution and Kit-owned destinations.

```text
node scripts/qualification/externalLabReadiness.mjs prepare --archive <lab-tgz> --out <new-evidence-dir>
node scripts/qualification/externalLabReadiness.mjs run --qualification <qualification.json> --target <independent-subject-dir> --candidate <40-character-lowercase-commit-sha> --check <security|code-rot> --out <new-evidence-dir>
node scripts/qualification/externalLabReadiness.mjs verify --run <run.json> --out <new-evidence-dir>
```

Each operation requires its listed flag-value pairs exactly once. The driver has no help operation. `run` reopens the private `validation-subject-admission.json` from the configured evidence root. Candidate preparation supplies this record separately. See the [validation workflow](WORKFLOWS.md#private-external-lab-qualification) for ownership and prerequisites.

## Troubleshooting

**Missing index manifest:** run `index` with the correct root/output or point `--index` at the existing matching directory.

**Missing optional analyzer artifact:** verify applicability, interpreter/tool availability, source roots, and manifest warnings. Do not invent evidence or assume target behavior is absent.

**Unknown or ambiguous identity:** discover current IDs with `search`, inspect candidates, and narrow exact selection. Do not pick an arbitrary winner.

**Stale or wrong-root context:** regenerate from the correct current index and request, then refresh downstream evidence. Do not rewrite readiness fields.

**Source preview incomplete:** use cursor/continuation, same-file expansion, or explicit bounded ranges. Preserve uncertainty and report a justified fallback.

**Graphviz unavailable:** use DOT, or `--allow-dot-fallback` and inspect actual output format/path.

**Unexpected zero-match or empty graph:** check the semantic result and required scope. A valid empty result is not proof of sufficient context or successful application behavior.

**Workflow needs a missing command:** verify the command's actual owner and installation. Record unsupported/manual/library-only boundaries in the ecosystem feedback report rather than invent a flag or secretly require a source checkout.

## Coordinated source-evidence commands in v1.16.0

The following selectors are provided in v1.16.0.
`index --source-audit-schema 1.2.0` selects the extended artifact; the
default is `1.1.0`. The artifact, inventory and file fact pages use the
selected artifact schema. Validate the other response families independently:

| Command | Response schema |
| --- | --- |
| `lookup --audit-import-target <fact-id> --json` | 1.1.0 |
| `lookup --audit-import-domain <fact-id> --json` | 1.0.0 |
| `source --file <path> --contains <text> --json` | 1.1.0 |
| `source --file <path> --contains-bytes-hex <hex> --json` | 1.0.0 |

Use the same managed index for inventory, file facts and proofs. Pass the
authenticated import-expression fact ID to the domain selector and the literal
import fact ID to the ordinary target selector. The domain selector excludes
other lookup modes and paging. The byte selector requires one exact selected
file and excludes other source modes. See [the proof contract](CONTRACTS.md#coordinated-r3-import-evidence).

On schema `1.2.0`, the ordinary target selector also accepts an authenticated
immediate re-export fact ID. With an admitted NodeNext configuration and ESM
origin, `sourceReferenceProof` can qualify an explicit relative reference such
as `./utility.js` to the selected `utility.ts` source. The proof captures the
applicable configuration and package metadata. NodeNext coverage excludes
extensionless and directory-index references, package fallback and runtime
destinations. See [configured ordinary references](CONTRACTS.md#configured-ordinary-references).

The byte needle is even-length hexadecimal for 1 to 4,096 bytes. The
selector scans at most 200,000 bytes in that file and returns up to 200
overlapping match offsets. Read the scan, count and match-completeness
fields before interpreting an empty or capped response. This selector
requires an index produced with `--source-audit-schema 1.2.0`.

## KIT-FACTS-03 lookup commands (v1.16.4)

The v1.16.5 development correction uses the same selectors, flags and response members. A qualified destination query can return an open bound alongside authenticated physical observations. See the [corrected candidate-family contract](CONTRACTS.md#configured-candidate-family-correction-v1165-development).

Use an authenticated source-audit artifact built with `index --source-audit-schema 1.2.0`. Each command below is a separate `lookup --index <dir> --json` request. File supplements require effective page zero, including when the page is omitted. Batch and stream use the same selector, `factId` for import lookups or `path` for exact-file lookups, and the listed property set to literal `true`. Keep supplements in separate items.

| Selector | Standalone opt-in | Batch/stream property |
| --- | --- | --- |
| `audit-import-target` | `--audit-import-target <fact-id>` `--package-reference-proof` | `packageReferenceProof` |
| `audit-import-target` | `--audit-import-target <fact-id>` `--resource-reference-proof` | `resourceReferenceProof` |
| `audit-import-domain` | `--audit-import-domain <fact-id>` `--destination-domain-proof` | `destinationDomainProof` |
| `audit-file` | `--audit-file <path>` `--declaration-completeness-proof` | `declarationCompletenessProof` |
| `audit-file` | `--audit-file <path>` `--test-modifier-chain-proof` | `testModifierChainProof` |
| `audit-file` | `--audit-file <path>` `--powershell-reference-origin-proof` | `powerShellReferenceOriginProof` |

PowerShell requires an exactly selected `.ps1` path. For proof meanings and limits, see [KIT-FACTS-03 evidence contracts](CONTRACTS.md#kit-facts-03-evidence-contracts-v1164).

The existing 8 MiB serialized UTF-8 output budget includes the batch envelope and, for streams, the frame wrapper and terminating LF. The six FACTS03 supplements and the legacy optional `testModifierProof` share deterministic all-or-none fallback. When ordinary responses fit and the expanded set exceeds the budget, the transport omits generated negotiated supplements across the response set and preserves ordinary item order, count, status, identity, and existing FACTS02 evidence. Ordinary overflow still produces `AUDIT_BATCH_OUTPUT_LIMIT`. Stream overflow remains nonfatal and marks the session incomplete. A complete envelope describes ordinary delivery. An omitted supplement is unavailable evidence and cannot discharge a mandatory obligation. Reacquire it with a smaller authenticated batch or a standalone lookup. Send each LF-terminated stream request only after reading the preceding response. This uses the existing envelopes.
