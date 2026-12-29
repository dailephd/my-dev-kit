# Security

This document describes the security model, boundaries, and relevant safeguards for my-dev-kit.

For command flags, see [COMMANDS.md](COMMANDS.md). For architecture details, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Security model

my-dev-kit is a local, offline CLI tool. It reads source files and JSON artifact files from the local filesystem and writes local output files. It does not:

- make network requests
- call external services or LLMs
- execute arbitrary code from indexed projects
- connect to databases
- spawn shells to interpret user input as code
- modify indexed source files

The main attack surface is:

- crafted JSON artifact files such as `manifest.json`, `data-model.json`, `data-model-graph.json`, or `model-view-lineage.json`
- malicious file paths embedded in artifacts that could try to escape the intended project or artifact directory
- DOT output injection through graph labels and IDs
- the Graphviz `dot` subprocess invocation for SVG or PNG rendering only

## Boundaries enforced

### Source retrieval path containment

`source` enforces that source file reads stay within `manifest.projectRoot`. Paths that escape the indexed project root are rejected before file I/O occurs.

### Index artifact path containment

`readIndexManifest` resolves artifact paths recorded in `manifest.json` relative to the selected index directory and validates that each resolved path stays inside that directory. Crafted traversal values such as `../../outside.json` are rejected before the file is opened.

### Data-model artifact path containment

`dataModelArtifactPaths.ts` resolves:

- `data-model.json`
- `data-model-graph.json`

relative to the selected output or artifact directory and validates that the resolved paths stay inside that directory.

The `data-model` reader and writer use these helpers for all data-model artifact I/O.

### Model-view-lineage artifact path containment

`modelViewLineageArtifactPaths.ts` resolves:

- `model-view-lineage.json`

relative to the selected output or artifact directory and validates that the resolved path stays inside that directory.

The lineage reader and writer use this helper for all lineage artifact I/O.

### Read-only source access

my-dev-kit does not modify project source files.

Source reads are used by:

- `index`, for language-aware static extraction
- `source`, for bounded source retrieval
- `data-model`, for conservative TypeScript or TSX extraction from indexed files
- `trace-view`, for conservative same-project lineage evidence
- the Android Compose and Android-test semantic analyzers, for bounded static reads under indexed Kotlin roots and Android-project-discovered `test`/`androidTest` roots

These reads are bounded by the indexed project root or the selected artifact directory.

### No runtime execution

The tool uses static parsing and artifact processing. It does not execute indexed TypeScript, JavaScript, JSX, TSX, or Python application code.

Python indexing uses a Python subprocess with static `ast` parsing and does not import or execute user modules. Rust indexing in v1.14.0 is likewise static; see "Rust and v1.14.0 static-analysis security notes" below.

The data-model and lineage layers also use static analysis only. They do not execute user code, connect to databases, or evaluate runtime framework behavior.

### DOT output escaping

The graph view layer quotes node IDs, labels, and edge labels before emitting DOT content. This prevents DOT syntax injection through artifact data.

### Graphviz subprocess isolation

When SVG or PNG rendering is requested, Graphviz is invoked with `shell: false` and validated format arguments. DOT content is passed through stdin.

### Traversal and output limits

Bounded operations remain enforced:

- `lookup` depth: 0 through 3
- `slice` depth: 0 through 3
- `search` limit: 1 through 100
- `source` line-range enforcement through `--max-lines`

These limits reduce runaway traversal and oversized output for local analysis flows.

## Semantic analyzer and data-model security notes

The v1.1.0 semantic integration, data-model, and lineage features keep the same security posture as the rest of the CLI:

- no source modification
- no database connections
- no network calls
- no LLM calls
- no Graphviz requirement for `data-model` or `trace-view`
- no runtime React rendering claims
- no runtime database behavior claims

The TypeScript model analyzer runs as part of the `index` command. It reads only indexed TypeScript and TSX source files within the bounds of the indexed project root. The same path containment rules that apply to `source` and `data-model` apply to analyzer source reads.

Semantic artifact paths recorded in `manifest.json` under `semanticArtifacts` are resolved relative to the artifact directory and validated for path containment before use.

Managed artifact refresh removes only files from within the artifact directory that were produced by a prior index run. It does not remove arbitrary files outside the artifact directory.

Warnings are used instead of broad inference when static evidence is incomplete.

### Classification security notes (v1.5.0)

The `classification` analyzer keeps the same security posture as the other semantic analyzers: it runs as part of `index`, reads only already-indexed project files, performs no runtime execution, and never claims database or browser behavior. `classification.json` is a detailed artifact written to the artifact directory and is subject to the same artifact path containment as `data-model.json` and other semantic artifacts. Low-confidence classifications are marked `possible`/`unknown` with an explanatory warning rather than silently rounded to a higher-confidence category.

### Context capsule and retrieval audit security notes (v1.6.0)

The implemented-unreleased FACTS02 audit lookups verify the indexed origin and the contained configuration, candidate, and wrapper premises they use. Stale, unsupported, or out-of-profile evidence can withhold a proof. These lookups make bounded static observations and leave runtime execution and general package routing outside the profile. See the [source-audit contracts](CONTRACTS.md#kit-facts-02-proof-boundary).

The `context` command reads only artifacts already present in the selected index directory and writes bounded output to `--out` (and, when requested, `--audit-out`). Both output paths are resolved and validated the same way other artifact writes are — writes stay confined to the location the caller specifies; `context` does not write to `manifest.projectRoot` or any location outside the paths the caller passed. A context capsule never embeds a raw graph or artifact dump; all included evidence is bounded, capped, and reason-tagged, which limits how much source or structural detail a single capsule can expose relative to the underlying index.

### Graph-diff security notes (v1.8.0)

`graph-diff --before <dir> --after <dir>` opens both index directories strictly read-only: it never runs `index` and never writes to either input directory. Artifact reads from each directory go through the same manifest-relative path containment used elsewhere (`readIndexManifest`/`resolveArtifactPath`); a crafted `manifest.json` in either `--before` or `--after` cannot cause a read outside that directory.

### Affected-neighborhood trusted-baseline security notes (v1.12.5)

`index --incremental --refresh-scope affected-neighborhood` treats the previous index's `cache-metadata.json`, `manifest.json`, and manifest-referenced `symbol-index.json`/`code-graph.json` as untrusted input, the same posture `graph-diff` already applies to artifacts it reads. `loadTrustedBaseline` (`src/indexing/trustedBaseline.ts`) resolves manifest-referenced artifact paths through the existing containment check (`isInsideRoot`) before reading them — a manifest-referenced path that escapes the index directory is rejected rather than read. It then hashes the exact on-disk manifest, symbol-index, and code-graph bytes and compares them against the SHA-256 identities cache schema `1.2.0` recorded when that baseline was written; a mismatch (a mixed, tampered, or independently edited artifact) is treated as untrustworthy. Any missing, unreadable, schema-incompatible, or hash-mismatched evidence fails closed to a full rebuild rather than being silently trusted or partially used as a graph seed source. This adds a stronger trust check ahead of an existing internal code path; it does not add network access, subprocess execution, or a new artifact write surface.

### Rust and v1.14.0 static-analysis security notes

These notes apply to Rust support in v1.14.0; v1.13.0 does not index Rust.

- **No target execution.** Rust sources and `Cargo.toml` files are parsed as text: the grammar is a packaged WebAssembly file whose SHA-256 is checked before use, and TOML is parsed in process. `cargo`, `rustc`, `rust-analyzer`, `build.rs`, procedural or ordinary macros, Rust binaries and tests, and package managers are never run, and nothing is downloaded. Python is parsed by `ast` in an isolated subprocess without importing modules; JavaScript, TypeScript, configuration files and framework code (FastAPI, Django, SQLAlchemy, Express, NestJS, Next.js) are likewise only read.
- **Selected inventory and real paths.** Only files under the roots chosen with `--src` are read. A `mod` file, a literal `#[path]` target, a Cargo manifest, a configured import alias target or a symlink is accepted only if it is in the selected inventory and its real path stays inside the project. Otherwise it is reported as unresolved and its bytes are never read, indexed, searched or returned by `source`; this covers `..` traversal, absolute paths, symlink and junction escapes and unselected workspaces. On POSIX a backslash is an ordinary file-name character, so a name containing one is neither treated as a separator nor allowed to escape.
- **Resource bounds.** A Rust source file larger than 65,536 bytes is refused, a parse is limited to one second, and the parser refuses to continue if the process exceeds 512 MiB resident memory. Cargo manifests are limited to 1 MiB and 512 manifests per index; module, diagnostic and edge counts are capped, with truncation reported rather than silent.
- **Nothing is fabricated.** Conditional (`cfg`), macro-generated, unsupported, malformed and missing Rust source is reported as such; an unresolved module gets no file edge and no relationship is inferred from a similar file name.
- **Static evidence is not runtime truth.** Framework routes, decorators, guards, test associations and model facts are source syntax. They do not show that a route is reachable, a user is authenticated, dependency injection succeeds, a test ran or passed, or a database exists.

### Android, Kotlin, and Java security notes (v1.9.0)

Android project detection (`android-project.json`) uses file existence and conservative text-substring evidence only. Per the detector's own design boundary: it "executes Gradle" — never; "resolves dependencies" — never; "parses Kotlin/Java symbols" — never. It never invokes the Gradle wrapper, a Gradle daemon, or any build tooling, and it never executes arbitrary Groovy/Kotlin-DSL code found in `build.gradle(.kts)`/`settings.gradle(.kts)` files — those files are read as plain text with regex-based substring matching, not parsed or evaluated as code.

The Kotlin (`.kt`) and Java (`.java`) language adapters extract top-level declarations using conservative, deterministic, line/regex-based parsing — not the Kotlin compiler, not `javac`, and not any JVM execution. They are subject to the same `--src` source-root path containment as the TypeScript, JavaScript, and Python adapters: only files under a requested `--src` root are read, and Batch 1's detected Android Kotlin/Java source roots are informational only and never expand or override `--src`.

Android component-role detection (`android-components.json`) reads only symbol data already present in `symbolIndex` from the same indexing run, with one bounded exception: Retrofit-service detection re-reads the already-indexed source file up to a fixed 400-line cap to inspect HTTP-method annotations on interface methods. This re-read is bounded, confined to files already inside the indexed project root, and does not follow any path derived from artifact content.

None of the v1.9.0 Android/Kotlin/Java work executes Gradle, `javac`, the Kotlin compiler, an Android build, an emulator, or any Android runtime; it does not inspect APK/AAB files and does not perform Android security validation.

The v1.11.0 Compose and Android-test analyzers keep the same posture. They read Kotlin/Java source as text, never evaluate Gradle scripts, never load application classes, and never start JUnit, Compose, Espresso, Robolectric, an Activity, an application, or an emulator/device. `android-compose-semantic.json` and `android-test-semantic.json` contain static source evidence only; their projected graph nodes do not prove UI visibility, click/navigation behavior, test execution, assertion success, dependency injection, or coverage. The three new graph views read `code-graph.json` only and use the existing escaped DOT/isolated Graphviz path.

### Android architecture and context-ownership security notes (v1.12.0)

The v1.12.0 implementation keeps the same posture as every earlier Android batch. Android classification categories, edit guidance, and risk labels (including `manifest-security-risk`, `wrong-layer-risk`, `resource-contract-risk`, `navigation-contract-risk`, `generated-build-file-risk`, `emulator-validation-required`, and `instrumented-test-required`) are advisory static signals derived from already-indexed source and existing artifacts — they are not a security finding, a vulnerability determination, or a substitute for manual or tool-based security review. No component-dependency fact, Compose state-ownership fact, or context-selected owner implies that a dependency is actually injected at runtime, that a database query or network call executes, that a permission is enforced, or that an exported component is reachable. The Android-role search selector, the bounded data-flow/related-test slice traversal, and the Android-aware `context` owner-selection/conflict-detection logic read only already-produced local index artifacts; none of them execute Gradle, Kotlin, Compose, JUnit, or an Android runtime, and none perform APK/AAB inspection, dependency-injection resolution, or Android security validation. `my-dev-kit-lab` remains the sole owner of Android security and release-risk validation.

## User responsibilities for private repositories

Index, data-model, and lineage artifacts can contain sensitive structural metadata such as:

- relative file paths
- symbol names
- entity names
- field names
- component names
- transformation names
- static evidence paths and line references

Treat these artifacts with the same access controls as the indexed source code.

When working with private repositories:

- keep artifact directories inside the project or another approved local workspace
- avoid committing generated artifacts unless intentional
- avoid publishing artifacts unless they are explicitly meant to be shared

## Security test coverage

Security tests in `tests/security/` cover:

- path traversal rejection
- malformed artifact handling
- DOT escaping
- output path behavior
- graph traversal limits
- selected-inventory and real-path source containment, including symlink and junction escapes and POSIX backslash file names (v1.14.0)
- Rust parser size, time and memory bounds and the no-execution, no-network guards (v1.14.0)

The data-model and lineage suites also cover:

- data-model artifact path containment
- lineage artifact path containment
- malformed data-model and lineage artifacts
- conservative handling of unsupported static patterns

## External validator trust boundary

The private release qualification driver executes an authenticated trusted tool. The independently owned subject requires independent Git metadata. Shared object alternates, foreign Git metadata, escaping junctions and hardlinked mutable files are rejected. The admitted Lab runtime and Kit-owned working and output roots are separate from the development checkouts.

The current workstation boundary uses Node filesystem permissions where inherited. The driver supplies a dedicated workspace, a minimized environment, and a closed list of expected subject output roots. Lab 0.11.1 requires native file-descriptor operations such as `fsync` for durable audit receipts. Node blocks those operations under its permission model even with expanded filesystem allowlists. The native validator is blocked on the workstation pending qualification in an independently isolated Windows environment.

The retained C1 probe executions used a profile without Node filesystem permissions. They record the actual native exit and pre/post observations. Observed unauthorized mutation invalidates qualification. OS-level native write confinement is **NOT_ESTABLISHED**. Pre/post observations can miss writes outside the inspected resources and changes reverted before inspection.

Each new production candidate has a create-only admission and an independent subject selected by its full commit SHA. The original candidate retains its original admission and subject. Verification resolves the admission from the recorded candidate and compares the retained admission bytes and inspected subject with the run record.

## Reporting

This is a local open-source CLI tool with no external services. If you discover a security issue, open an issue in the project repository with a description of the finding and a reproduction case.
## Hosted Windows external Lab qualification

The dedicated qualification workflow runs the published Lab 0.11.1 on a fresh GitHub-hosted `windows-2025` VM with resolved Node 24.x. It verifies the published distribution and the installed Windows dependency closure, then admits a synthetic Node CLI subject with independent Git metadata. The native CLI writes both report formats and its original audit receipt in the hosted workspace.

The adapter corroborates the job assignment through the authenticated Actions API. The validator child receives an explicit environment and has no repository token supplied to it. Network access and native filesystem operations inside the VM are available. Workstation native write confinement and filesystem confinement within the VM are both unestablished. The workstation driver continues to block new native Lab 0.11.1 execution.

The independent verifier uses authenticated run, job, runner image and artifact metadata plus the retained artifact bytes. It validates the original reports and terminal receipt after the VM is decommissioned. The synthetic run qualified the hosted execution route. Candidate readiness uses the same installed validator on an independent subject built from the exact readiness commit and tree.

The candidate evidence records the raw security verdict, native exits, report and receipt authentication, and observed subject immutability. A complete receipt can document an incomplete audit. Readiness evaluates security and code-rot dispositions against the final candidate. Filesystem confinement inside the hosted VM remains unestablished.
