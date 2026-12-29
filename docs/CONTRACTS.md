# Contracts

This document maps my-dev-kit's stable cross-cutting contracts to their current
implementation and detailed owners. It is deliberately not a second copy of
every JSON schema or command flag.

This is a repository-level maintainer and ecosystem contract document. It is
not part of the installed-user documentation surface, and normal use of the
published `@dailephd/my-dev-kit` CLI does not depend on this file being present
in the npm package.

## CLI command contract

The public executable exposes nine command families: `index`, `search`,
`lookup`, `source`, `slice`, `view`, `data-model`, `context`, and `graph-diff`.
Command registration is owned by `src/cli.ts` and modules under `src/commands/`.
Exact arguments, mutual exclusions, defaults, output formats, side effects, and
stable exit behavior are defined in [COMMANDS.md](COMMANDS.md). Operational
compositions are defined in [WORKFLOWS.md](WORKFLOWS.md).

Compatibility expectation: additive flags and selectors preserve existing
invocations unless a documented versioned compatibility decision says otherwise.
Read-only commands may write an explicitly requested output artifact, but they
must not edit indexed project source.

## Index identity and artifact registry contract

`manifest.json` is the identity and artifact registry for one index directory.
It records artifact kind/schema, creation time, normalized project and source
roots, languages, call-graph setting, artifact paths, analyzer status, counts,
warnings, and errors. Consumers use the manifest rather than infer the current
artifact set from filenames left on disk.

`index` owns managed refresh. Conditional artifacts are registered only when
their analyzer produces applicable evidence, and managed stale artifacts from a
previous run are removed. Internal incremental cache metadata is not a public
replacement for manifest identity. Detailed relationships are defined in
[GRAPH_SCHEMA.md](GRAPH_SCHEMA.md). Producer flow is in
[ARCHITECTURE.md](ARCHITECTURE.md).

**v1.12.5:** `index --incremental` gains an additive `--refresh-scope <changed-files|affected-neighborhood>` selector; plain `--incremental` remains equivalent to `--refresh-scope changed-files`. `manifest.json` remains the primary identity/registry authority. Internal `cache-metadata.json` (schema `1.2.0`) additionally carries SHA-256 identity of the manifest and manifest-referenced symbol-index/code-graph artifacts to strengthen incremental baseline trust, but this stays internal bookkeeping — it does not replace or bypass manifest authority, and it is never registered in `manifest.json`'s `artifacts` map. `manifest.json` gains an additive optional `incrementalRefresh` field (present only when an incremental invocation actually writes the index) carrying requested-versus-applied scope, selection status, fallback reason, and fresh/reused evidence; the command result carries the same object, `null` for an ordinary non-incremental index. Untrustworthy, missing, or mismatched baseline evidence fails closed to a full rebuild, reported truthfully rather than silently narrowed to `changed-files` reuse. A no-change incremental invocation leaves the on-disk manifest untouched; only the command result reflects the current no-change request. See [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md) for the exact `incrementalRefresh` shape and [COMMANDS.md](COMMANDS.md) for CLI syntax.

## Graph and schema compatibility

Stable artifact kinds, schema versions, node IDs, node/edge kinds, semantic and
classification references, graph slices, search results, and Android/frontend/
data-model artifacts are specified in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md). That
document remains the detailed schema reference.

Compatibility is artifact-specific. Additive fields can evolve within the
documented compatible schema family. Consumers must not fabricate fields absent
from older artifacts. Stable IDs and normalized repository-relative paths are
part of interoperability between indexing, retrieval, diffing, and downstream
evidence consumers.

### v1.14.0 qualified identity and Rust compatibility contract

Available in v1.14.0. The [v1.14.0 Rust subtrack](ROADMAP.md#rust-language-intelligence--v1140-subtrack) added qualified declaration identity so that same-named associated methods in different modules, traits and `impl` blocks no longer collide. The existing `symbol-index.json`, `code-graph.json`, context capsule, source continuation, incremental-cache and graph-diff contracts are reused; persisted schema versions advance from the published v1.13.0 (symbol index `2` → `3`, code graph `1.0.0` → `1.1.0`, internal cache `1.2.0` → `1.3.0`). Users upgrading from v1.13.0 should rebuild their index with v1.14.0 (`index`, without `--incremental`) before relying on exact qualified ownership, particularly when an older index contains duplicate graph node IDs: such an index can make `search`, `lookup` and `slice` fail with an ambiguous-node-identity error until it is rebuilt. Many operations on a v1.13.0 index still work, so this is not a claim that every older index is unreadable. The exact additive shapes are in the [graph schema](GRAPH_SCHEMA.md#v1140-additive-schema).

- **Legacy IDs are preserved.** A declaration whose simple name is unique in its file keeps `symbol:<file>#<simpleName>`. Only a declaration that would otherwise collide, or a member with an owner, receives a `symbolq:<encoded file>#<encoded owner key>#<name>#<ordinal>` ID. Older readers still resolve every pre-existing ID; other languages' graph IDs were not rekeyed.
- **Owner keys are physical.** A Rust `impl` is identified by its type, optional trait and its position in the file, so two `impl` blocks, or a trait declaration and its implementation, stay independently addressable and a physical `impl` is a graph node of its own.
- **Resolution states are explicit.** Rust structure and relationship nodes carry one of `RESOLVED`, `AMBIGUOUS`, `UNRESOLVED_EXTERNAL`, `UNRESOLVED_SELECTED_ROOTS`, `CONDITIONAL`, `UNSUPPORTED_SYNTAX` or `MALFORMED`. Only a unique target inside the selected source roots is `RESOLVED`; ambiguous names report bounded candidates and are never silently picked.
- **Static evidence only.** Neither Cargo manifest parsing nor observed `cfg`, `use`, macro or trait syntax proves compiler resolution, selected features, test success or target execution. Direct-call inference (optional batch R7) is deferred and no `calls` edges are produced for Rust.
- **Selected roots and containment.** Only files in the user-selected `--src` roots are read. Source, `mod` and `#[path]` targets, Cargo manifests and symlinks are checked against the selected inventory and their real path; a target outside it is reported unresolved and its bytes are never read or returned. This also covers file names containing a backslash on POSIX.
- **Trust before reuse.** An incremental refresh requires a trusted baseline and equal parser, Cargo and configuration fingerprints; otherwise it falls back to a truthful full rebuild. Full and incremental graphs agree after timestamp normalization.
- **Bounds.** A Rust source over 65,536 bytes, a parse over one second or a process over 512 MiB resident memory is refused; diagnostics are bounded.
- **CLI.** No Rust-specific flag exists. Rust is detected by the `.rs` extension; `--language rust` is not accepted.

### v1.14.0 configured TypeScript/JavaScript import-resolution contract

Available in v1.14.0. The [configured-import correction](ROADMAP.md#configured-typescriptjavascript-import-resolution--v1140-correction) resolves supported project-local `tsconfig.json`/`jsconfig.json` `compilerOptions.paths` aliases into the **existing** index-time `symbolIndex.graph.fileDeps` entries, which the code graph projects as ordinary file `imports`/`depends-on` edges. It adds no second graph, command or artifact field. The TypeScript adapter and `src/symbol-index/builder.ts` own production (resolver in `src/languages/typescript/configuredImportResolver.ts`); the relative-only helper shared with ownership search and test discovery is a separate query-time consumer.

An alias edge requires an applicable, safely read in-repository config, a supported literal mapping (exact or single wildcard, ordered targets, longest-prefix specificity) and a **unique selected indexed file** as its target. A mapping such as `@/*` → `./src/*` works without `baseUrl`; the target is then relative to the config that defines the mapping, and the closest nested config applies. Local `extends` chains are followed to a bounded depth. Ambiguous, excluded, external, missing, oversized, unreadable or symlink-escaping targets produce no edge and bounded diagnostics. Config selection, inheritance and content changes participate in the incremental fingerprint so stale edges disappear and full and partial indexes agree. Target configuration and source are never executed.

## Context request contract

The type owner is `ContextRequest` in `src/context/types.ts`, with loading,
validation, CLI/request-file reconciliation, and normalization owned by
`src/context/contextRequestNormalization.ts`. A request carries a schema version
and query and may specify role, index/root, mode, focus and changed surfaces,
before/after indexes, upstream artifact references, test-responsibility IDs,
requested evidence kinds, bounded limits, and output paths.

The supported roles are `architecture`, `implementation`, and
`test-implementation`. Role is distinct from legacy context modes. Invalid or
conflicting structured input fails rather than being silently guessed.

There is no new public role, flag, or requested-evidence-kind value as of
v1.12.3. The existing `test-commands` requested-evidence-kind value gains
sharper required-vs-supplemental semantics; see "Responsibility mapping and
test-command evidence" below.

## Context capsule and retrieval-audit contracts

`ContextCapsule` and `RetrievalAuditRecord` are schema-major-1 contracts owned by
`src/context/types.ts`. Their builders/writers are owned by
`src/context/contextCapsule.ts` and `src/context/retrievalAuditRecord.ts`.

The capsule carries bounded evidence selected for downstream use: request and
index identity, limits, required/optional/dropped context, query plan,
candidates, focus, graph/source selection, retention, warnings, and adequacy.
The query plan keeps the original and normalized query; `searchQueries` holds
the effective lexical query, which differs from the normalized query only when
`context` suppressed the low-information connector words `a`, `to`, `in`, and
`the` from a multiword request (never from quoted, path, route, identifier, or
single-term input). This does not change `search` behavior or any schema field.
Role-aware output adds responsibility mapping, freshness, budget/truncation,
evidence origin, and role-condition coverage.

The audit records how retrieval reached that result: steps, fallbacks,
full-file-read recommendations, matching identity/readiness summaries, and the
same material boundedness and adequacy evidence. Capsule/audit fields that
describe the same readiness and identity state must agree. Consumers report
contradictions rather than silently resolving them. Detailed fields are defined
in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md).

As of v1.12.3, this parity requirement is protected by an integrated regression
covering role adequacy, responsibility mappings, `missingConditions`/
`blockingConditions`, and truncation together, so these representations cannot
silently disagree (see "Adequacy, freshness, boundedness, and evidence origin").

## Adequacy, freshness, boundedness, and evidence origin

Nonempty output is not automatically adequate. Role-specific adequacy evaluates
the evidence conditions required for the requested role. Missing candidates,
unresolved evidence, allocation-caused final-witness loss, and optional or
redundant truncation remain distinguishable.

As of v1.12.3, final role adequacy is derived from the role's actual required
conditions rather than from an unconditional downgrade the moment an early,
non-material base-retrieval or helper-classification step reports a failure
(for example, an unsuitable top-ranked focus producing no source slice). When
independently retained evidence satisfies the required owner, contract,
source/evidence, and freshness conditions for the role, the role can still be
reported sufficient. Genuinely missing required evidence, unresolved material
conflict, and loss of the final required witness through truncation remain
blocking exactly as before. `--no-source` remains supported, and legacy
no-role behavior is unchanged.

Freshness is `fresh`, `stale`, or `unknown` from supplied and active index
identities. An existing index is not automatically fresh. Applied limits,
selected/omitted evidence, truncation causes, fallback recommendations, and
evidence origin are explicit output rather than hidden implementation details.

## Structure-aware contract evidence

Implementation-contract discovery (the mechanism that identifies contract,
validator, result-shape, case-definition, error, or schema owners for the
`architecture`/`implementation` roles) is owned by the same candidate/evidence
pipeline as other role evidence (`src/context/roleCandidates.ts` and related
evidence-group modules). As of v1.12.3, a neutral filename (for example a
Python `result.py` or `cases.py`) is not excluded from contract eligibility
merely because it lacks a filename hint such as `type`, `schema`, `valid`,
`constant`, or `error`; grounded structural evidence (indexed symbols, graph
relationships, classification/evidence-group information, source evidence) can
independently establish a legitimate neutral-named owner. Filename hints remain
supporting evidence, not the sole gate. A neutral filename alone, with no
supporting structural evidence, still does not establish contract ownership,
and unrelated neutral files and misleading filename-only candidates remain
excluded. Candidate ordering and ambiguity handling remain deterministic.

## Responsibility mapping and test-command evidence

Test-responsibility mapping (the `test-implementation` role's mapping from a
requested `testResponsibilityRefs` entry to grounded evidence) is owned by
`src/context/responsibilityMapping.ts` and consumed through the same
capsule/audit contracts described above. As of v1.12.3, the mapping
distinguishes two evidence tiers:

- **Core evidence**, required for every mapping regardless of request content:
  grounded production-symbol evidence, contract/validator/error evidence,
  related or proposed test evidence, and oracle/assertion/expected-result
  evidence. A responsibility missing any genuinely required core evidence
  remains partially mapped or unmapped, and critical responsibilities keep the
  existing fail-closed behavior.
- **Supplemental evidence**, currently the discovered test-execution command
  (`testInfrastructure.testCommands`, owned by
  `src/context/testInfrastructureDiscovery.ts`, including bounded static
  discovery from `package.json` scripts and a repository `Makefile` `test`
  target). A core-complete responsibility with no discovered command is still
  reported sufficiently mapped, with an explicit warning that no test command
  was discovered, unless the request's `requestedEvidenceKinds` explicitly
  includes `test-commands` — in that case grounded command evidence becomes
  required for that request. A discovered command's provenance is preserved
  and never fabricated, and command-derived evidence (including a command's
  exit-code outcome) cannot substitute for missing core oracle/assertion
  evidence.

This distinction prevents supplemental execution metadata from silently
gating core responsibility readiness while preserving fail-closed behavior for
genuinely missing core evidence or an explicit `test-commands` request.

Historical limitation (v1.12.3 through the published v1.15.0): the shared
test-file classifier did not recognize Python `test_*.py` / `*_test.py` naming
as related-test evidence, so Python tests were absent from `selectedTests` and
responsibility mappings stayed partial. That limitation was corrected in the v1.15.1 package (KIT-PYTEST-01, below), not in v1.15.0. Current `package.json` metadata is `1.15.1`; release-channel verification remains separate from metadata.

<a id="python-test-discovery-kit-pytest-01-unreleased"></a>

### Python related-test discovery (KIT-PYTEST-01, v1.15.1)

**Status: implemented in v1.15.1; not part of `@dailephd/my-dev-kit@1.15.0`.** The change lives only in
`src/context/testInfrastructureDiscovery.ts`; `responsibilityMapping.ts`, the
capsule/audit schemas (`"1.0.0"`), the command syntax and every public option
are unchanged, and no artifact schema changed. These are separate claims and
must not be conflated:

- **Python test-file recognition.** `isPythonTestFile` accepts the pytest default
  names `test_*.py` and `*_test.py` at any depth (`tests/test_a.py`,
  `pkg/a_test.py`). `conftest.py`, helpers, `test.py` and other names are not
  test files. Recognition alone relates nothing to production code.
- **Static import relationship discovery.** A Python test is related to a
  selected production file only through authenticated indexed evidence: a
  `python-ast` import fact in the file's indexed `sourceAudit` with
  `importResolution: "resolved-local"` and exactly one `targetPaths` entry that
  is also an indexed file-dependency `import` edge from that test. `ambiguous`,
  `unresolved`, `external`, `outside-selected-roots` and multi-target imports
  never create a relationship; ambiguous and multi-target imports and
  unresolved `AppTest.from_file` literals are reported as bounded notes (at
  most three per test, five warnings overall). A `from package import submodule` import, which the index
  resolves only to the package `__init__.py`, also relates an indexed submodule
  of that name unless the package itself declares the name or the name matches
  both a module file and a package (reported, not guessed). A named import of a
  selected symbol is reported as `references-selected-production-symbol`;
  otherwise `imports-selected-production-file`.
- **Exact selected-source relationship evidence.** Evidence items carry the
  test path, the relationship, the basis, a provenance string
  (`python-indexed-import:import`, `python-indexed-import:named-import` or
  `python-literal-app-file:AppTest.from_file`) and the import or literal line as
  `sourceLocation.line`. Non-Python tests keep the existing
  `import-specifier-scan` provenance and output unchanged.
- **Streamlit `AppTest.from_file` literals.** Only when the test's indexed
  import bindings show `AppTest` imported from `streamlit`, a literal-only,
  comment- and string-aware token scan (bounded to 400,000 bytes per file and 400
  test-shaped files) reads `AppTest.from_file("path")` or `script_path=` calls.
  A complete plain string literal that resolves to exactly one existing indexed
  file under the repository root or the test's own directory
  (`references-selected-production-file-literal`) is evidence; variables,
  f-strings, bytes, escapes, concatenation, traversal, absolute or scheme paths,
  unknown files and literals matching both bases are counted as unresolved and
  never produce a path.
- **Test-command discovery** is unchanged. Commands still come only from
  `package.json` scripts and a repository `Makefile` `test` target, reported
  verbatim with their provenance. `pytest.ini`, `tox.ini` and similar
  configuration files are detected but not parsed (`supported: false`), and no
  targeted pytest command is derived from related Python tests.
- **Responsibility mapping, oracle evidence and execution.** A discovered
  related Python test supplies the core *related-test* evidence for a
  responsibility. It does not establish oracle/assertion evidence, that every
  responsibility is covered, or that any test ran or passed; a command never
  substitutes for oracle evidence. Mapping semantics are exactly those described
  above.

Still not supported: pytest configuration discovery or parsing, deriving
targeted pytest commands, dynamic imports and `importlib` use, fixtures,
`conftest.py` or plugin relationships, and any claim from static evidence about
test execution, coverage or passing. Broader Python language and framework
improvements shipped separately in v1.14.0.

## Retrieval-precision contracts (v1.12.6)

**Status:** shipped in v1.12.6. These contracts are backward-compatible and introduce no new schema major. Exact syntax is in [COMMANDS.md](COMMANDS.md); field detail is in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md); ownership is in [ARCHITECTURE.md](ARCHITECTURE.md).

### Search intent and ownership metadata

- `search --query` gains an optional `--intent <relevance|ownership>`. Omitted intent and `relevance` produce exactly the existing result: the result carries no `intent` field and no result carries an `ownership` object.
- `ownership` mode is opt-in and valid only with `--query`; it is mutually exclusive with every other search selector. A result then carries `intent: "ownership"` and each result an additive `ownership` object: `tier` (`direct-owner` | `production-candidate` | `supporting-evidence`), `lexicalScore` (always equal to the unchanged result `score`), and `evidence[]` provenance.
- Ownership is static, deterministic, local evidence. It is not edit authorization, does not prove runtime behavior, and does not select a unique winner when several production owners are plausible.
- Recovered owner relationships are computed at query time over existing index evidence (one hop, fixed bounds) and are not persisted code-graph edges. Applied bounds are reported through `warnings` when they omit supported candidates. Query validation failures fail the command with exit code 2 before any result is produced.

### Optional symbol end line

- `SymbolLocation` gains an optional inclusive 1-based `endLine`. `line` is unchanged. The field is present only when the language extractor's parser establishes a trustworthy boundary: TypeScript, TSX, JavaScript, and JSX from the compiler AST; Python from validated `ast` `end_lineno`. It is absent for Kotlin, Java, files with parser diagnostics, and records from older indexes.
- Consumers must not fabricate `endLine` from the next declaration, parser recovery, or a brace scanner. An old index without the field remains readable and follows the unknown-boundary behavior.
- No symbol or node identity changes, no `code-graph.json` node-structure change, no new artifact, and no schema-major bump. Existing source modes, graph identities, and incremental/managed-artifact behavior are preserved.

### Source completion for known symbols

- For a symbol with a validated `endLine`, `source --file --symbol` and symbol-node `source --node` return the whole symbol when it fits in `--max-lines`, with no continuation cursor. A known symbol larger than `--max-lines` is returned in windows that never cross the recorded end; its cursor has `symbolBoundaryKnown: true`.
- For an unknown or untrusted boundary, the existing 20-line preview, `symbolBoundaryKnown: false`, and `symbol-end-unknown` continuation apply.
- A stale index whose `endLine` is beyond the current file length fails closed with a re-index instruction rather than claiming a complete symbol.
- The continuation contract remains the existing cursor fields (`nextStartLine`, `previousEndLine`, `eof`, `symbolBoundaryKnown`, `reason`) with `--continue` and `--continue-from`. No stateful cursor token exists.

### Regression-runner contract

The retrieval-regression runner gains additive `search` and `source` task execution and a `commandResult` expectation; tasks without `execution` behave as before. This is internal maintainer tooling, not a public command or published artifact schema.

<a id="v1150-source-evidence-contracts-unreleased"></a>

## v1.15.0 source-evidence contracts

**Status:** implemented in v1.15.0 (KIT-FACTS-01 producer). This section is the canonical contract summary; the artifact is in [GRAPH_SCHEMA.md](GRAPH_SCHEMA.md#source-audit-evidencejson-v1150-unreleased), commands in [COMMANDS.md](COMMANDS.md#source-audit-selectors-v1150-unreleased), ownership in [ARCHITECTURE.md](ARCHITECTURE.md#source-audit-evidence-architecture-v1150-unreleased). They are not repeated here.

- **Additive, not replacing.** Symbol-index schema `3`, code-graph `1.1.0` and manifest `1.0.0` are unchanged; the artifact is `source-audit-evidence.json` (kind `my-dev-kit-v1-source-audit-evidence`, schema `1.1.0`), referenced by an optional `manifest.json` `sourceAuditEvidence` field. No new command family exists.
- **Source selection and coverage.** The evidence records the selected source roots, the effective exclusion rules and coverage counts. `inventoryComplete` and `exclusionsAreExplicit` state whether the selected inventory and its exclusions are fully accounted for. An unselected or excluded path is not evidence that a file is absent or clean.
- **Hashes and identity.** Each file carries a content SHA-256 where available. The manifest records the exact serialized artifact SHA-256 and a semantic `snapshotId`; they are different identities. Files without a trusted hash are never claimed authenticated.
- **Stable fact IDs.** Fact IDs are opaque, deterministic and taken from output; consumers must not reconstruct them.
- **Capability completeness.** Each file and capability is reported as complete, partial, unsupported, failed, skipped or not applicable. Partial or unsupported evidence is explicit, and a missing fact there is not absence. A complete selected inventory does not imply complete parsing or semantic resolution.
- **Managed artifact and manifest integrity.** `index` validates the artifact, writes it, then writes the manifest last. Readers verify the manifest reference, hash and snapshot and fail closed on a missing, unregistered or mismatched artifact. Multi-artifact publication is not atomic: an interrupted write can leave incomplete output, which must fail closed.
- **Cache compatibility.** The private cache (schema `1.4.0`) records the extractor revision (`source-audit-v1.5.0`) and capability set; an incompatible older cache causes one full rebuild. Legacy indexes without the artifact stay valid for all other commands, and the audit selectors report the evidence unavailable.
- **Complete inventory and exact-fact pagination.** Audit pagination is zero-based with fixed page sizes (64 files, 128 facts), a `null` `nextPageIndex` on the terminal page, an error for a page beyond it, and an explicit `not-selected` result for an unselected path. Ranked search and context capsules are not a substitute for this enumeration.
- **Import-target existence states.** `present` (candidate existence only), `proven-missing` (complete enumerated candidates in a complete, explicit selection, none on disk), `outside-selected-roots` and `indeterminate`. The last two are never missing-file proof. `present` does not establish unique semantic binding, and Java/Kotlin `candidatePaths` can be incomplete.
- **Raw occurrence completeness.** The exact-file query returns literal occurrences with `complete`, scan limit 200000 bytes, 200 matches and 40 context lines. A zero-match result is absence evidence only when `complete` is true; truncated, oversized, invalid or unhashed content is never reported as complete absence.
- **Containment and freshness.** Source reads stay inside the indexed project root; a changed, deleted, replaced or symlink-escaping selected file is rejected as stale. Targets are never modified.
- **Failure behavior.** Successful results are JSON. Argument and evidence errors exit with code 2 and print a code-prefixed plain-text message; a JSON error object is not guaranteed.
- **Kit facts versus Lab policy.** Kit supplies source facts, existence and occurrence evidence. Lab keeps audit rules, severity, policy, findings and reports. An exact occurrence is not automatically a syntactic reference, and a candidate's existence is not proof of unique semantic binding.
- **Graph identity.** File-dependency edge IDs in `code-graph.json` stay unique when a file depends on one target through several statement kinds: the first kind (import, re-export, export-all) keeps the historical ID and the others receive a `#<kind>` suffix. Node and edge validation was not weakened.

### Planned v1.15.2 capability-isolation patch (KIT-FACTS-01 maintenance)

**Status: planned immediate correction, not shipped by the current 1.15.1 package.** Kotlin script explicit-import enumeration must be qualified independently from declaration, export and JVM identity completeness. The existing per-file, per-capability source-audit contract remains authoritative: a partial or unsupported capability cannot prove a negative, and complete selected inventory cannot prove complete semantic analysis.

For the supported lexical profile, a complete `imports` capability covers every **explicit** import directive, including recognized alias/wildcard forms; it does not cover implicit Kotlin/Gradle DSL imports or resolved runtime dependencies. Any malformed directive or unresolved lexical boundary that may affect enumeration leaves `imports` partial or failed with diagnostic evidence. Executable top-level script statements alone are not import ambiguity. `declarations` stays partial where script declaration completeness is unproven, and no ordinary script JVM declaration identity is invented. All fact payloads remain source-anchored and producer-authenticated.

The implementation must change the producer extractor revision so old per-file cache records cannot claim newly strengthened completeness. Retain source-audit schema `1.1.0`, stable file/fact/lookup contracts, and existing containment and snapshot checks unless a concrete incompatibility is first established. Downstream Lab v0.10.1 must qualify each predicate independently; Kit cannot assign a Lab PASS, severity or audit applicability state.

## Static-evidence boundary

<a id="kit-api-01-bounded-cross-layer-projection-v1150-unreleased"></a>

### KIT-API-01 bounded cross-layer projection (v1.15.0)

The relationship foundation is an optional managed projection in the existing
index lifecycle. `manifest.json` registers `apiRelationshipEvidence` with the
fixed artifact path, schema version, serialized SHA-256 and source snapshot ID.
Legacy indexes without this registration retain their existing behavior;
unregistered leftover files are not trusted evidence. There is no public
relationship lookup command.

The persisted artifact contains `schemaVersion`, `artifactKind`, `producer`,
`sourceSnapshot`, `selection`, `capabilities`, `nodes`, `relationships`,
`unresolved`, `limitations` and `integrity`. Producer identity includes package
name/version and revision. Snapshot identity includes the selection fingerprint
and file/hash inventory; selection records roots, exclusions, completeness and
production state. Witnesses retain source spans, content hashes, symbol/fact
references and AST, framework-graph or symbol/import-graph provenance. Node and
relationship IDs and ordering are deterministic; source identity is not a
runtime execution identity. Private extraction observations, including
`crossLayerRevision`, are not additional persisted artifact fields.

The validator rejects incompatible kind/schema/producer, invalid structure,
identities, witness hashes and sealed integrity. The internal bounded reader
also authenticates manifest registration and source-audit snapshot/selection,
then uses inherited selected-source freshness checks: changed bytes invalidate
live lookup even when Git HEAD is unchanged. Internal lookup supports exact
node IDs, relationship kinds, witness-file filters and a bounded result count.
Candidate enumeration is capped at 64; omitted results and metadata remain
explicit. `RESOLVED`, `AMBIGUOUS`, `UNRESOLVED` and `UNSUPPORTED` preserve the
strength of the available evidence. Missing selectors, incomplete selection or
production, unsupported capabilities, relevant uncertainty and truncation
prevent a complete negative. Neither an empty result nor a complete file
inventory alone proves absence of a relationship.

The managed `api-relationship-evidence.json` projection keeps artifact kind
`kit-api-relationship-evidence-v1`, schema `1.0.0` and producer
`api-relationship-v1.0.0`. Batch 2 uses the existing node/relationship vocabulary;
it adds no public command or runtime-execution claim.

- Express effective paths compose only authenticated static mount edges and exact
  route/handler identities. Multiple mounting contexts remain ambiguous; dynamic
  prefixes and nested mounting semantics remain unresolved or unsupported.
- Next endpoints require existing App Router handler declarations, a static
  `app/api/.../route.ts` or `.js` convention (also under `src/`), exact named
  exported HTTP handlers, and an actual reference to a `next/server` import.
  Filename similarity, dynamic/catch-all/parallel/intercepting conventions and
  `.tsx`/`.jsx` route files do not qualify this profile.
- Same-origin root-relative literal requests match exact method/path pairs,
  preserving case and source URL evidence. Query strings/fragments are excluded
  only from matching. External origins, unknown paths and ambiguous candidates
  never receive resolved local dispatch claims.
- Explicit `onClick`/`onSubmit` references in a React-import context can link a
  component, exact handler and request through bounded, cycle-safe static call
  references. Callback/event execution is not proven; unresolved handlers and
  exceeded bounds remain explicit.
- Exact imported class references can bridge a handler to a uniquely identified
  existing data-model source record. Interfaces retain their explicit declaration/
  schema associations. Neither association proves validation, ORM operations,
  table equivalence, serialization, authorization or runtime schema compatibility.
- Lookup includes witness-file associations within its existing caps. Relevant
  unresolved/unsupported evidence prevents a complete negative claim. Source
  selection and changed-byte freshness remain owned by source-audit evidence.

All produced evidence is conservative static repository evidence. It does not
prove runtime behavior, test success, UI visibility, route reachability,
dependency injection, database/network behavior, Android builds, or security.
Uncertainty, ambiguity, skipped evidence, and unsupported patterns remain
observable. [SECURITY.md](SECURITY.md) owns path containment, subprocess,
untrusted-input, and generated-output safety.

<a id="kit-api-01-contract-oriented-graph-diff-evidence-v1150-unreleased"></a>

### KIT-API-01 contract-oriented graph-diff evidence (v1.15.0)

The existing `graph-diff` result optionally adds `apiRelationshipImpact`. It is
omitted when neither manifest registers API relationship evidence. No command,
flag, indexing pass or persisted relationship schema is added. The existing
`apiContractChanges` type reservation and all original result fields are retained.

- `availability` is `both`, `before-only` or `after-only`, describing registration,
  not successful validation. `status` is `COMPARABLE`, `PARTIAL` or `UNAVAILABLE`.
  One-sided or invalid evidence never becomes fabricated additions/removals.
- Each snapshot must pass existing manifest and persisted source-audit validation,
  relationship kind/schema/producer/structure and integrity validation, serialized
  SHA-256 verification, and registration/snapshot/file-inventory/selection checks.
  Both snapshots must have the same recorded project root and selection identity.
  Distinct checkout roots are conservatively incomparable. Historical source bytes
  need not match the live filesystem; graph-diff never refreshes either snapshot.
- `changes` contain deterministic IDs, `ADDED`/`REMOVED`/`MODIFIED` kinds, existing
  node or relationship subject kinds, available before/after references, proven
  `changedFields`, side-qualified snapshot/artifact/witness evidence, qualification
  and reason codes. Declaration changes cover recorded declaration metadata;
  relationship changes cover supported method/path, targets, explicit schema/model
  references and UI handler witnesses. Source byte changes alone do not establish
  a contract delta. Full signatures, schema bodies and arbitrary implementation
  changes are not inferred from hashes or the compact declaration metadata.
  Node additions/removals describe projection membership, not proof that a schema
  or declaration was physically created/deleted; reason codes preserve this boundary.
- Exact IDs take precedence, guarded by authenticated source/declaration identity.
  Equal unique declaration-associated semantic records can cancel location churn;
  equal semantic multisets can cancel repeated-site movement without pairing sites.
  One unmatched relationship per exact source identity and family can be associated.
  Other incompatible identities remain additions/removals. No fuzzy rename matching,
  line proximity or similar filenames establish identity.
- `potentialImpacts` contain deterministic IDs, changed and associated subjects,
  the existing relationship kind, before/after evidence, qualification and reason
  codes. Each association has an actual direct relationship witness. Unresolved
  candidates retain their uncertainty. There is no recursive dependency traversal.
- `summary` reports available/returned change, impact and warning counts, truncation,
  `complete` and the inherited `RESOLVED`/`AMBIGUOUS`/`UNRESOLVED`/`UNSUPPORTED`
  qualification. Collections are deterministically ordered and capped at 64;
  evidence references include available/returned witness counts. Truncated metadata,
  incomplete capabilities/selection and unresolved/unsupported evidence prevent a
  complete negative. Completeness covers only the supported selected static profile.
- `warnings` retain validation diagnostics and unsupported/ambiguous reasons with
  side identity; they remain inside this section, preserving original warning order.
  A changed relationship is not a compatibility verdict, and a source change does
  not prove runtime failure. Missing static dependencies do not prove independence.

This is bounded static association evidence, without breaking/nonbreaking verdicts,
risk scores, authorization decisions, runtime reachability or migration inference.

## Ecosystem responsibility boundary

For schema-major-1 test-implementation requests, `responsibilityGrounding`
is an optional array alongside `testResponsibilityRefs`. Each entry identifies
one declared `responsibilityId` and may select `focusFiles`, `focusSymbols`,
`changedFiles`, `changedSymbols`, `contractSymbols`, `testFiles`,
`testScripts`, and `configurationRules`. The remaining shared context still
describes the request as a whole. Structured mappings use only evidence
validated in their own scope. An ID without a declaration is unmapped.
Requests without the field retain legacy shared-pool behavior.

Grounded owner and contract selectors resolve exact indexed paths or stable
symbol IDs and verify source digests from the managed audit. Contract
declarations must belong to the selected scope. Exact tests require a static
test declaration and a source reference to a selected owner. Assertion
evidence requires an assertion in a test body. A test script selector may be
a root script name or an object with a repository-relative `manifest`
(`package.json`), exact `script`, and optional ordered literal `args`.
Command evidence must preserve a corroborated test in its scope. It records
static attribution and makes no execution claim.

Direct Vitest and Playwright commands retain their existing behavior.
The opt-in command resolver follows up to four named package scripts through
literal `npm run` or `npm --prefix <directory> run` delegation. It can inspect
an indexed package-owned `tsx` launcher or a plain `node` JavaScript launcher
that forwards an exact npm invocation to a verified test, including the
conventional Windows npm broker. A selected `node:test` file launched by its
own package entrypoint can also witness its verification assertions. A
concrete argument can identify a lane in a static table through bounded
lookup and mapping of literal test selectors. Dynamic commands, unproved
working directories, shell composition, cycles and unrelated tests remain
unresolved.

A launcher is read through the same physical containment and indexed digest
checks as other scoped evidence. Its package directory is the script's
working directory. The emitted command preserves the named entrypoint and
only caller-provided literal arguments. Where present, invocation evidence
retains each manifest, declared script, working directory, launcher digest
and test-selection arguments in the capsule and audit. Retrieval never runs
a package script or launcher.

Selectors are bounded to 25 responsibilities and 12 entries per selector
list. Each read is limited to 256 KiB with a 16 MiB cap on the unique source
bytes read per request. A configuration rule specifies its root-relative
`file`, one-based `line`, literal `key`, and lowercase `sha256` digest.
Supported witnesses are scalar GitHub workflow rules and literal settings
in TypeScript or JavaScript configuration files. The configuration witness
records an actual file location and digest. Semantic validation of the whole workflow remains separate.

Grounding appears in duplicated raw request metadata, and exact mappings and
provenance appear in both capsule and audit. Criticality remains owned by the
consumer. Dropping a structured mapping is required evidence loss.


- my-dev-kit owns repository indexing, bounded retrieval, and static evidence.
- my-dev-kit-orchestrator owns staged workflows, prompts, artifacts, readiness,
  lifecycle, judge/correction routing, and publication authorization.
- my-dev-kit-lab owns experiments, audits, security validation, evidence and
  reporting, and release-readiness support.

Orchestrator guides agents to run my-dev-kit. It does not turn my-dev-kit into a
workflow engine. Lab evaluates evidence and agreement. It does not become the
production retrieval runtime.

## Contract change discipline

Contract changes require synchronized implementation, tests, detailed schema or
command documentation, compatibility notes, and preservation checks. Current
behavior may correct stale status, but it must not erase future roadmap scope.
Release history and versioned schema details remain append-preserving.

## Coordinated R3 import evidence

The private cache schema for v1.16.0 is `1.5.0` and the source-audit
extractor revision is `source-audit-v1.6.0`. This invalidates the previous
private cache for incremental reuse. The public source-audit artifact still
defaults to `1.1.0`, with `1.2.0` selected explicitly.

An ordinary `present` result records an observed selected candidate. Extension
heuristics can yield a candidate even when default Node ESM lacks an exact
source reference. The expression-domain response carries
`qualifiedPositiveWitnesses` separately. A witness binds the linked literal
fact, exact selected path, target content digest and ordinary proof under
the qualified default ESM reference rules.

A finite operand set describes evaluated alternatives. A consumer must still
check each alternative's resolution, candidate enumeration and selection
coverage. A disjoint proof concerns the authenticated selected domain and
its declared premises. Reverse-reference absence additionally requires
coverage of the relevant origins. Indeterminate operands, unresolved
profiles and incomplete evidence leave the affected predicate unknown.

Exact-byte occurrence authenticates one selected file against its recorded
content hash and returns overlapping, half-open byte offsets. It distinguishes
whole-file scan and count completeness from returned-match completeness. A
capped match list can retain a positive witness. An exact zero can support
absence only after complete authentication and scanning for the same predicate.
Absent hashes, out-of-budget scans, and stale content cannot support absence.
Byte-literal proof leaves decoding, command and line context, executable
syntax, and runtime behavior outside the claim. Lab owns applicability and
reporting for predicates it can establish from these bytes.

### Direct test modifier observations

Opt-in source-audit schema 1.2.0 may include the optional per-file capability
`direct-test-modifiers`. It reports completeness for the existing TypeScript AST
profile of direct dot calls to `describe`, `it` and `test` with `.skip` or `.only`.
A complete claim requires authenticated parsed JavaScript or TypeScript, supported
runner bindings and retention of the relevant facts. Computed keys, optional calls,
ambiguous bindings and relevant modifier chains leave the predicate partial.
The claim does not enumerate aliases, titles, embedded commands or runtime
registration. The wider `test-observations` capability keeps its own status.
Consumers must qualify the producer and traverse its exact-file fact pages.
Missing claims, including older caches, establish no additional completeness.
Strict older 1.2.0 readers may reject the added capability. Schema 1.1.0 remains unchanged.

## KIT-FACTS-02 proof boundary

The [1.16.1 correction](ROADMAP.md#version-1161) is included in this version. The coordinated version reservation is a corrective patch with additive lookup interfaces and qualified legacy compatibility.

### Bindings and ordinary source references

The TypeScript AST extractor represents supported top-level object and array declaration patterns, including aliases, nesting, defaults, rest, and holes. Each actual local identifier carries its declaration kind, deterministic binding identity, and exact source span. Explicitly exported destructuring exposes the local names. Property keys, holes, initializer references, assignment patterns, and unrelated nested scopes contribute no declaration. Unsupported or malformed constructs can leave coverage partial.

`FACTS02-ORDINARY-SOURCE-REFERENCE/1.0.0` adds `sourceReferenceProof` to applicable JS/TS import-target responses, including immediate re-exports. It binds the fact and origin hash to the snapshot, selection fingerprint, selected-domain digest, platform, and authenticated premises. A complete finite candidate domain gives an upper bound. A qualified positive needs a unique selected source candidate with current byte identity under that profile. Candidate existence and graph edges carry weaker evidence. A complete bound can exclude a candidate outside it. Applicable physical absence also requires qualified absent paths. Outside-selection, conflicting, or stale evidence withholds that claim. General runtime module resolution is outside the proof.

### Configured ordinary references

The proof evaluates effective local TypeScript/JavaScript configuration from captured bytes, including supported contained relative inheritance. Bundler resolution qualifies with compatible effective ES module or Preserve mode. The bounded profile supports contained relative JS/TS references, extension substitution, extensionless file and directory-index candidates, and configured `paths`/`baseUrl` routes within the local alias profile. Modern `.mjs`/`.mts` and `.cjs`/`.cts` families require explicit suffixes in Bundler mode. Alias fallback requires qualified absence across the earlier mapping's candidates. Unselected or conflicting file candidates, package metadata that could route a directory, declaration files, and competing non-source entries can withhold qualification.

A6-R1 recognizes `noUncheckedIndexedAccess` and `types` as non-routing in the qualified Bundler profile. Language-service plugin configuration and `resolveJsonModule` are tolerated in that profile, with competing JSON entries guarded separately. Package-based or escaping inheritance, unsupported effective modes, non-default module suffixes, and unsupported routing options such as custom conditions remain outside the proof. Configuration, candidate, and competing-path freshness are required. Full TypeScript compiler and runtime bundler resolution remain outside the profile.

The Gate K extension admits effective `module: NodeNext` with explicit or
inferred `moduleResolution: NodeNext` under the pinned TypeScript compiler.
It accepts the local Kit and Lab options, including `types` and
`resolveJsonModule`, and retains the existing configuration and relative
inheritance checks. An ESM origin needs an explicit `.mts` or `.mjs` suffix,
or a `.ts`, `.tsx`, `.js`, or `.jsx` suffix with authenticated nearest
`package.json` metadata declaring `"type": "module"`. The producer verifies
ESM mode for the exact recorded usage. The proof includes hashes for applicable
metadata and absence premises for nearer package files. The origin and
destination must share the same contained package scope.

The admitted NodeNext reference suffixes are `.js`, `.jsx`, `.mjs`, and
`.cjs`. The candidate domain includes the pinned compiler's corresponding
source substitutions and guards declaration alternatives. Singleton selected
sources can qualify for imports, immediate re-exports, and authenticated
linked literal import facts. Multiple selected alternatives can yield a
finite bound without a positive. Unsupported configurations and metadata,
unselected candidates, linked paths, and candidate or premise conflicts can
withhold that bound. Extensionless, directory-index, CommonJS-mode,
cross-package, bare package, alias, and runtime-generated destinations are
outside the NodeNext proof. A selected source reference establishes source
identity. Runtime loading, compilation success, and transitive re-export
ownership remain outside its scope.

### Computed import domains

`FACTS02-COMPUTED-POSITIVE-REFERENCE/1.0.0` adds the optional `expressionReferenceProof` to the existing import-domain response. Finite operand enumeration can succeed while destination enumeration stays incomplete. The additional positive requires a parsed AST computed import, one qualified complete alternative, one exact selected target, authenticated origin/operand/target premises, and the separate default ESM resolver profile. Existing `qualifiedPositiveWitnesses` for linked literal imports retain their own import fact and target proof. Per-alternative candidate completeness and selected-domain bounds govern exclusion. The explicit disjoint outcome requires authenticated absence premises. Unknown runtime destinations remain indeterminate. Computed destination resolution retains its separate default ESM profile.

### Playwright modifier observation

`FACTS02-PLAYWRIGHT-MODIFIER-PROVENANCE/1.0.0` records bounded named `test` provenance from `@playwright/test`, a local extension using a qualified base binding, or a one-hop import of a qualified extended runner. It binds exact origin and wrapper content identities, import, binding and extension spans, and supported `skip` and `only` observations. Independently accounted legacy modifier facts survive. Unsupported uses, partial source analysis or missing modifier-specific evidence can yield partial coverage while qualified observations survive. General diagnostic truncation alone does not make modifier coverage partial. Conditions remain syntactic observations.

`FACTS02-PLAYWRIGHT-PROOF-REQUEST/1.0.0` requires an explicit page-zero `audit-file` request using artifact schema `1.2.0`. A suitable response can carry the supplemental `testModifierProof` member and retains existing facts and pagination. Closed legacy readers continue to use unnegotiated requests. See the [commands](COMMANDS.md#supplemental-playwright-modifier-proof-kit-facts-02).

### Deferred capability boundaries

General package resolution and package subpaths, arbitrary bundler plugins and package mapping, unsupported dotted source basenames, general JSON asset routing, PowerShell source analysis, and semantic global augmentation modeling remain deferred. The computed profile also leaves broader extensionless or alias destinations, runtime-generated module destinations, runtime temporary-path construction, `pathToFileURL` call-result evaluation, worker-location-derived destinations, and unrestricted wrapper parameter analysis outside support. Authenticated finite operands can still lack qualified destination or exclusion premises.

### Bounded direct external selected-source exclusion

`FACTS02-DIRECT-EXTERNAL-REFERENCE-EXCLUSION/1.0.0` is an opt-in lookup
extension whose `directExternalReferenceProof` envelope uses
`js-ts-direct-external-selected-exclusion-v1`. It applies to schema 1.2.0
and leaves the ordinary candidate domain unchanged. The bounded NodeNext
and Bundler ESM profiles require canonical installed package paths, exact
exports entries or an explicit root main file, qualified source/type and value routes, and fresh
configuration, package metadata and entry premises. Unresolved routes,
redirects, local mappings, and unavailable package bytes omit the extension.
It describes immediate selected-source disjointness. Package execution and
transitive behavior are outside its scope.

Source extraction uses `source-audit-v1.8.0`. Earlier extractor outputs
cannot satisfy the corrected export-inventory identity.

### Compiled JavaScript related-test evidence

The bounded Node test discovery recognizes .test and .spec files with
.js, .jsx, .ts, .tsx, .mjs, .cjs, .mts and .cts source modules. A literal
relative import of emitted JavaScript can identify a different indexed
TypeScript source through its adjacent external version 3 source map.
The reader admits a single local source, validates mapping coordinates against
both texts, and requires indexed source-byte identity and confined physical
paths for the source, map and generated module. A named relationship also
requires a supported static export and corresponding declaration in both
source and output. Direct import resolution retains its usual precedence.

The reader refuses missing or malformed maps, path escapes, links, indexed
maps with multiple sources, remote or inline maps, unsupported dynamic
imports and conflicting or oversized inputs. The limit is 256 KiB per
input and 96 distinct generated modules per context pass. When embedded
source text exists, it must match indexed bytes exactly. Without embedded
source text, newer source timestamps cause refusal. An otherwise admitted
map without embedded text provides coordinate and indexed-source evidence
with unverified build-time source-byte parity. These checks do not certify
a successful build or test run.

Existing responsibilityGrounding selectors choose verified owner, contract
and test evidence separately for each ID. A compiled relative import alone
does not establish an oracle. An optional testCases entry selects a canonical test file and its exact
literal case title. A positive assertionLine selects a static assertion
within that case. Ambiguous titles provide no witness. Existing testFiles
selectors retain file-level behavior. The structured test witness records
both the imported owner binding and the assertion in the selected test case.
Execution and assertion success must be checked separately.

## KIT-FACTS-03 evidence contracts (v1.16.4)

All six response members use supplement schema `1.0.0` and path identity profile `selected-source-path-v1` against source-audit artifact `1.2.0`. These capability strings name contracts. Consumers negotiate via the existing [lookup selectors](COMMANDS.md#kit-facts-03-lookup-commands-v1164). There is no machine-readable discovery registry. The default artifact remains `1.1.0`. Existing FACTS02 members retain their wire shapes and eligibility. The outer import-target envelope still reports `1.1.0`.

Bind the result to the authenticated manifest and snapshot, selection fingerprint, origin digest, and the SHA-256 of the JSON array of sorted selected paths. Verify the applicable fact ID and exact origin or operand spans. Cross-file and physical witnesses require current contained paths and digests and the applicable configuration/package/candidate premises. Reference premise fields are `role, path, state, contentSha256`. A qualified empty selected bound `[]` concerns only the named predicate and selected domain. `null` leaves the bound open. Kit produces evidence of possible references and static predicates. Lab owns exact-package admission, independent validation, applicability, mandatory-obligation reconciliation, findings and exit policy.

### Package Reference

`FACTS03-PACKAGE-REFERENCE/1.0.0` uses `js-ts-package-reference-v1` in `packageReferenceProof`. The top-level fields are `schemaVersion, profile, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importFactId, originSpan, sourceSpecifier, resolutionPlatform, resolutionMode, compilerVersion, nodeVersion, referenceKind, routeKind, packageScope, packageName, packageRoot, packageVersion, routes, routeCompleteness, selectedTargetUpperBound, premiseRefs, reasonCodes`.

Supported Bundler and NodeNext ESM routes distinguish configured local targets, package imports, self-references, installed packages and built-ins. Compiler source or declaration entries and value entries carry separate qualification. Unknown configuration, shadowing, conditions or live route premises leave the applicable route open. A declaration route has no authority over runtime value resolution. Limits are 256 candidates, 1,024 premises, and 1 MiB of reference evidence.

### Resource Reference

`FACTS03-RESOURCE-REFERENCE/1.0.0` uses `js-ts-resource-reference-v1` in `resourceReferenceProof`. The top-level fields are `schemaVersion, profile, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importFactId, originSpan, sourceSpecifier, resolutionPlatform, resolutionMode, routeKind, resourceKind, candidateObservations, routeComplete, physicalState, target, selectedExecutableTargetUpperBound, loaderSemantics, premiseRefs, reasonCodes`.

Bounded relative and configured JSON/CSS routes report ordered physical candidate observations, independently of selected executable membership. A physically present file may be outside selection. Outside-selection conveys no physical absence. Loader semantics remain unestablished. Limits are 256 candidates, 1,024 premises, and 1 MiB of reference evidence.

### Destination Domain

`FACTS03-DESTINATION-DOMAIN/1.0.0` uses `js-ts-finite-destination-domain-v1` in `destinationDomainProof`. The top-level fields are `schemaVersion, profile, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, importExpressionFactId, originSpan, operandSpan, resolutionPlatform, evaluationProfile, operandCompleteness, operandPremiseRefs, alternatives, selectedTargetUpperBound, reasonCodes`.

Finite operand enumeration and destination qualification are independent. Alternatives retain their own route evidence, physical entries, selected-source witnesses, source premises and bounds. An unresolved sibling does not erase a qualified witness. Supported literal and modeled static path/file-URL profiles preserve uncertainty about runtime execution. A modeled path does not close a runtime domain. Limits are 64 finite values, 256 source premises, 256 candidates, 1,024 resolution premises, and a 1 MiB response cap.

#### Configured candidate-family correction (v1.16.5 development)

Kit 1.16.4 could reject its own destination evidence when the configured resolver observed a companion such as an absent `.jsx` for a `.js` operand, but the validator checked the narrower inventory family. The correction uses the existing configured source-reference qualifier to derive the allowed family from the authenticated origin, effective configuration, applicable package scope and current premises. Validation checks the serialized physical entries, required premises, selected witnesses and bounds against that derivation.

Qualified NodeNext and Bundler explicit `.js` and `.jsx` routes consider the same-stem `.js`, `.jsx`, `.ts` and `.tsx` family. The corresponding `.mjs`/`.mts` and `.cjs`/`.cts` families stay distinct. NodeNext requires a supported emitted suffix, a qualified ESM origin and contained package scope. Applicable declaration blockers and competing entries must be accounted for. Ordinary inventory enumeration and qualified Bundler dotted-stem rules keep their existing scope. Exact file-URL routes identify the exact path. Modeled paths preserve runtime uncertainty.

An observation can establish physical presence outside selection without establishing a selected witness or a finite destination bound. A physically present outside-selection competitor keeps the affected bound open. Separate qualified witnesses remain usable, and multiple selected witnesses do not establish a unique runtime destination. Malformed, contradictory or stale evidence is rejected. Standalone, batch and stream use the same contract and existing size and freshness limits. Artifact schema `1.2.0`, extractor `source-audit-v1.9.0`, supplement schema `1.0.0`, and path identity `selected-source-path-v1` are retained.

Requested-entry-specific package export qualification, compiler and declaration-domain evidence for Node built-ins, and lossless physical source bytes across mixed delimiters remain release-unallocated development needs. Exact export-entry and condition qualification must be independent of unrelated entries. A qualified runtime route leaves compiler-inclusive obligations open when compiler evidence is unresolved. Display ranges can normalize physical delimiters, so byte-authenticating consumers require a lossless representation. Smaller unsupported, unavailable and unresolved route and applicability groups retain their individual classifications.

### Declaration Completeness

`FACTS03-DECLARATION-COMPLETENESS/1.0.0` uses `js-ts-top-level-declaration-completeness-v1` in `declarationCompletenessProof`. The top-level fields are `schemaVersion, profile, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, scope, executableDeclarations, exportedNamedDeclarations, regionObservations, reasonCodes`.

The scope is named top-level declarations. Executable and exported-named dimensions have independent coverage, witness fact IDs and reasons. Ambient, type-only and unsupported regions carry spans. Per-file completeness gives no global coverage. Unestablished const-enum runtime semantics can leave executable coverage partial. Limits are 1,024 entries or regions and a 1 MiB serialized proof cap.

### Playwright Binding Chain

`FACTS03-PLAYWRIGHT-BINDING-CHAIN/1.0.0` uses `js-ts-playwright-binding-chain-modifiers-v1` in `testModifierChainProof`. The top-level fields are `schemaVersion, profile, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, coverage, participatingFiles, chains, observations, reasonCodes`.

The proof traces a qualified Playwright root through local extension/export, import and re-export steps, with exact bindings and ordinary cross-file premises. Observations report static skip/only call sites. They establish no actual test behavior. Stale or unresolved chains can be withheld while independent observations survive. Limits are 32 transitions per chain, 64 participating files, 1,024 observations, and 1 MiB.

### Powershell Reference Origin

`FACTS03-POWERSHELL-REFERENCE-ORIGIN/1.0.0` uses `powershell-static-reference-origin-v1` in `powerShellReferenceOriginProof`. The top-level fields are `schemaVersion, profile, pathIdentityProfile, snapshotId, selectionFingerprint, selectedDomainDigest, originFile, originContentSha256, originSizeBytes, parser, encoding, resolutionPlatform, observationCoverage, observations, selectedTargetUpperBound, premiseRefs, reasonCodes`.

The native parser reads authenticated selected source bytes through a fixed data-only bootstrap. The Windows-qualified parser was Windows PowerShell Desktop 5.1.26100.10248. It launches from a trusted executable with NoProfile and NonInteractive. Conservative preflight rejects parser-time forms such as using directives, requirements and DSC configuration before launch. The fixed bootstrap is passed as an encoded command. Authenticated script bytes arrive as base64 data over stdin, with no execution-policy override. Audited scripts are never executed. Literal paths and modeled paths carry separate qualification. Complete AST observation does not imply a closed reference domain. Linux and macOS currently return unsupported with PARSER_UNAVAILABLE, including where pwsh is installed. Limits are 200,000 input bytes, 4,096 path bytes, 1,024 observations, a 10-second parser timeout and a 1 MiB output cap.

The existing 8 MiB serialized UTF-8 output budget includes the batch envelope and, for streams, the frame wrapper and terminating LF. The six FACTS03 supplements and the legacy optional `testModifierProof` share deterministic all-or-none fallback. When ordinary responses fit and the expanded set exceeds the budget, the transport omits generated negotiated supplements across the response set and preserves ordinary item order, count, status, identity, and existing FACTS02 evidence. Ordinary overflow still produces `AUDIT_BATCH_OUTPUT_LIMIT`. Stream overflow remains nonfatal and marks the session incomplete. A complete envelope describes ordinary delivery. An omitted supplement is unavailable evidence and cannot discharge a mandatory obligation. Reacquire it with a smaller authenticated batch or a standalone lookup. Send each LF-terminated stream request only after reading the preceding response. This uses the existing envelopes.

The v1.16.5 development stream may retire after 60 seconds between requests once it has written a response and has no partial input. Retirement emits no response and preserves the accumulated exit disposition. A consumer that reaches the idle boundary before dispatch opens a fresh process and authenticates the next request and response in that session. Active failures retain their framed errors and exit disposition.

### Nested witness records

- `PowerShellParserIdentity` carries `engine, version, edition, assemblyIdentity, executableSha256`.
- `PowerShellReferenceObservation` carries `observationIndex, commandSpan, operandSpan, mechanism, operand, evaluationProfile, qualification, physicalState, target, selectedTargetUpperBound, reasonCodes`.
- `DeclarationCompletenessDimension` carries `coverage, witnessFactIds, reasonCodes`.
- `DestinationOperandPremise` carries `type, filePath, contentSha256, span, role`.
- `DestinationAlternative` carries `alternativeIndex, value, valueKind, premiseIndexes, destinationKind, qualification, selectedSourceWitnesses, physicalEntries, selectedTargetUpperBound, resolutionPremiseRefs, routeEvidence, reasonCodes`.
- `TestModifierBindingIdentity` carries `path, name, bindingKind, span`.
- `TestModifierChain` carries `chainIndex, root, transitions, consumerBinding`.
- `TestModifierObservation` carries `modifier, calleeSpan, callSpan`.
- Package route records carry role and status, plus an indeterminate reason, a builtin specifier, or a path, byte digest, selected-domain relation and entry kind, according to the route variant.
- Resource candidate records carry path, state, content digest and size. Only a file observation has a digest and size. A target additionally carries its selected-inventory relation.
- Destination alternatives carry package or resource route evidence without repeated outer identity fields. Their physical entry records add an entry kind and selected-inventory relation to candidate observations.
- Chain transitions bind the from/to identities. Extension steps carry initializer and receiver spans. Local exports carry export span and fact ID. Import and re-export steps carry their exact span, fact ID and ordinary import-target proof.
