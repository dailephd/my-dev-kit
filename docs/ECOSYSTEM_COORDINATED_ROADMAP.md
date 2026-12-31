# Coordinated my-dev-kit ecosystem development roadmap

Date: 2026-09-25 (ECO-00 adoption); current coordination reconciliation: 2026-12-31
Status: ECO-00 ADOPTED — the contract and roadmap freeze is now the authoritative cross-repository coordination baseline. It does not by itself implement runtime features or certify package compatibility.
Authority: cross-repository sequencing, contract governance, dependency logic, and adopted version reservations; each repository retains authority over its own normative implementation scope.
Scope: four independently versioned programs; shared reference/compatibility contracts; bounded software/web assurance additions.

## Current coordination checkpoint — 2026-12-31

The ECO-00 baseline below remains historical and immutable. Current Git release-tag identities are recorded separately; these are not an active or certified compatibility bundle.

| Repository | Released version | Git tag commit | Current scope / next work |
| --- | --- | --- | --- |
| Kit | 1.16.5 | [1521d7e](https://github.com/dailephd/my-dev-kit/commit/1521d7ea3d76b33f0a8c4a5e0171e0bb1b22171a) | FACTS-03 producer and candidate-family correction released; 1.17.0 frontend retrieval remains planned and independent. |
| Lab | 0.11.2 | [9ec29a2](https://github.com/dailephd/my-dev-kit-lab/commit/9ec29a29f79c290b8837a768c12da62aed3d2c9e) | FACTS-03 reader released, default Kit pin 1.16.5; 0.12.0 web security remains reserved. |
| Orchestrator | 1.7.0 | [074091e](https://github.com/dailephd/my-dev-kit-orchestrator/commit/074091ec4f898970bc95d1422705d77f62ee4827) | ORC-EVIDENCE-01 foundation released; Lab adapter and executable assurance are not established by this release. |
| Observer | 0.10.1 | [ad18f18](https://github.com/dailephd/my-frontend-observer/commit/ad18f1830b3c26d25f08ff1edcf60b724dfcc575) | Baseline context replay maintenance released; OBS-DIAG-01 remains planned at 0.11.0. |

Evidence: each Git tag resolves to its listed commit and its tagged package metadata matches the version. Lab's tagged package declares the exact Kit 1.16.5 dependency. See [Kit progress](PROJECT_PROGRESS.md), [Lab current state](https://github.com/dailephd/my-dev-kit-lab/blob/main/docs/CURRENT_STATE.md), [Orchestrator current state](https://github.com/dailephd/my-dev-kit-orchestrator/blob/main/docs/CURRENT_STATE.md), and [Observer current state](https://github.com/dailephd/my-frontend-observer/blob/master/docs/CURRENT_STATE.md). No fresh registry archive or cross-product certification is asserted by this checkpoint.

ECO-00 remains adopted. ECO-01 is partially implemented: LAB-EVIDENCE-01 was accepted and released in Lab 0.10.0; ORC-EVIDENCE-01 was released in Orchestrator 1.7.0 on 2026-10-15 with supported Kit/Observer adapters and generic requirement evaluation, but expressly excludes Lab integration, executable assurance and ECO-01 certification. The next coordinated work is the remaining integration and exact-artifact certification gap, not reimplementation of either released foundation. See Section 14.

Kit 1.16.5 and Lab 0.11.2 complete the FACTS-03 release sequence. Product release is distinct from target audit certification: the historical 776-obligation reconciliation recorded 329 resolved, 443 unavailable and four ambiguous; the original and corrected immutable replays retain native INCOMPLETE/exit 2 and remain uncertified. Do not change historical verdicts or open a new general remediation cycle solely because an unsupported mandatory domain remains open. Newly demonstrated defects can be separately admitted.

KIT-OPS-01 and LAB-A11Y-01 remain planned and release-unallocated. The earlier allocations are preserved as historical decisions. The machine-readable [milestone registry](ecosystem/milestones.json) distinguishes the historical baseline from this current checkpoint.

## 1. Decision

Keep the four programs independent. Coordinate development by stable ecosystem milestone IDs, explicit producer/consumer contracts, and immutable tested bundle manifests. Package versions are release identifiers, not evidence of compatibility. There is no fifth application, mandatory shared npm package, automatic cross-tool executor, or requirement that every normal edit run all four programs.

Separate four things:
- Package version: identifies a shipped implementation.
- Artifact contract version: identifies accepted input/output shape and semantics.
- Capability/policy/metric version: identifies what a check actually measures or requires.
- Certified bundle identity: identifies exact package artifacts, environments, fixtures, and compatibility results tested together.

Use contract dependencies for architecture, package dependencies only for genuine runtime imports, and development/test dependencies for certification. A Lab test consuming an Orchestrator report is not an Orchestrator runtime dependency on Lab.

## 2. Inspected baseline and existing commitments

ECO-00 frozen baseline (inspection evidence, not compatibility certification):
- my-dev-kit: main, 675b6373144b962efe1c6d870cec238181d07e14; package/release 1.12.4.
- my-dev-kit-orchestrator: main, a658fb89520ce6987fbd96dee0c5719c50c7659b; package/release 1.5.0.
- my-dev-kit-lab: main, d642e8ac0d1f14436b216c898b4f4bca6e30fb06; package/release 0.6.0.
- my-frontend-observer: master, 251cfcd7c6dde6d0d8a423b89dd5791ff31329db; package/release 0.10.0.

The package/tag/GitHub-release state was rechecked before this freeze. This baseline is not a newly executed four-way compatibility certification. Exact candidate artifacts, environments, fixtures, and hashes must still be recorded by later tested/certified bundles.

Existing commitments preserved by ECO-00:
- Kit 1.13.0 remains Android retrieval benchmarks, examples, and workflows.
- Kit 1.14.0 remains broader Python/JavaScript/framework evidence. Kit 2.0.0 remains a separate artifact/plugin initiative.
- Orchestrator 1.5.0 is published Semantic Continuity and owns canonical RSP-NNN responsibility identity.
- Orchestrator 1.6.0 is published Workflow Economics and Deterministic Run Telemetry; Orchestrator 1.7.0 remains the next generic-evidence consumer milestone.
- Observer 0.10.0 is published full visual human–LLM workflow.
- Lab 0.6.0 is published index freshness/changed-file detection; Lab 0.6.1-0.9.2 keep their existing local roadmap purposes.
- No previously assigned Lab future milestone is moved by ECO-00; new assurance work starts at the first unreserved minor, 0.10.0.


### 2.1 Current ecosystem architecture

The four programs already form a layered evidence and workflow system. The coordinated roadmap extends this architecture rather than creating a fifth application or collapsing ownership into one monolith.

```mermaid
flowchart LR
  HUMAN[Developer / planner / coding agent]
  TARGET[Target repository and local application]

  subgraph ECOSYSTEM[my-dev-kit ecosystem]
    KIT[my-dev-kit
static repository intelligence]
    ORC[my-dev-kit-orchestrator
workflow and lifecycle authority]
    LAB[my-dev-kit-lab
validation, audit, experiments]
    OBS[my-frontend-observer
browser/runtime frontend evidence]
  end

  HUMAN --> ORC
  HUMAN --> KIT
  HUMAN --> LAB
  HUMAN --> OBS

  TARGET --> KIT
  TARGET --> LAB
  TARGET --> OBS

  KIT -->|static evidence / context| ORC
  OBS -->|runtime / visual evidence| ORC
  LAB -->|verification / assurance evidence| ORC

  KIT -. optional static enrichment .-> LAB
  OBS -. compatibility and runtime artifacts .-> LAB

  ORC -->|requirements / lifecycle decisions| HUMAN
```

The durable responsibility split is:

- **Kit answers:** what source exists, where is ownership, and what static relationships are supported by evidence?
- **Observer answers:** what did the selected local frontend render and what supported runtime/frontend contract result was observed?
- **Lab answers:** what did an authorized validator, audit, experiment, or imported verification report establish for a defined target and policy?
- **Orchestrator answers:** given the selected workflow requirements and accepted evidence, may the workflow proceed or complete?

No arrow in the diagram means automatic runtime invocation unless a future milestone explicitly adds it. Most integration should remain artifact- and contract-based.

### 2.2 Current gap map and destination ownership

The gaps identified by the ecosystem review are not all the same type. Some are evidence-production gaps; others are cross-tool integration gaps.

```mermaid
flowchart TD
  G0[Cross-tool gap:
no generic executable-evidence contract] --> O0[Orchestrator + Lab
ECO-01]
  G1[Runtime diagnostics gap:
console / page / request failures] --> O1[Observer
ECO-02]
  G2[Accessibility assurance gap] --> O2[Lab quality/a11y
ECO-03]
  G3[Hosted/local web-app security gap] --> O3[Lab security profile
ECO-03]
  G4[Target-app performance gap] --> O4[Observer capture + Lab evaluation
ECO-04]
  G5[Full-stack contract graph gap:
UI -> API -> schema -> data] --> O5[Kit + Lab
ECO-05]
  G6[Cross-browser/device gap] --> O6[Observer
ECO-04]
  G7[Supply-chain assurance gap] --> O7[Lab
ECO-06]
  G8[Test-quality / operational evidence gap] --> O8[Lab + bounded Kit enrichment
ECO-06]
```

The sequencing rule is therefore not "finish one program, then move to the next." It is "freeze the smallest shared contract needed by the next capability, let producers and consumers implement independently against that contract, then certify exact combinations."

### 2.3 Coordination problem this roadmap solves

Without a coordinated plan, four failure modes are likely:

1. **Version deadlock:** a downstream release waits for an upstream package to publish even though candidate tarballs could have been tested earlier.
2. **Contract drift:** two repositories independently implement fields named similarly but with different semantics, forcing corrective patches after publication.
3. **False compatibility:** package versions appear compatible because parsing succeeds even though they refer to different target revisions, runtime states, or policy definitions.
4. **Roadmap collision:** a new ecosystem feature silently occupies a version number already assigned to a different unimplemented milestone.

This roadmap prevents those failures by separating specification, implementation, publication, certification, and activation.

## 3. Corrections to the earlier recommendations

Orchestrator already has verification-command evidence and a canonical RunIntegrityGate/judge/final-report eligibility architecture. Extend those; do not create a second acceptance engine.

Lab already has process, browser, report, audit, and security infrastructure. New capture and assurance work should reuse those owners. Do not create one runner for every domain or make tutorial video production a prerequisite for testing.

Observer already owns frontend contracts, reference fidelity, bounded runtime evidence, and explicit static/runtime correlation. Preserve those verdicts and identities. Broader evidence must not silently change the meaning of an existing Observer PASS.

The common evidence model should be a small envelope or sidecar around native artifacts, not a universal replacement for every domain schema. Different tools' exit codes and result enums remain distinct.

Accessibility validation need not wait for Observer to become an accessibility scanner. Lab may run a dedicated live-browser adapter in its own controlled session. Browser session ownership must be explicit; separate tools do not magically share authenticated state.

Do not build new package dependencies merely because two tools exchange files. Start with schema documents, contract hashes, fixtures, and generated/vendored validation assets. Consider extraction only after demonstrated maintenance need.

## 4. Ownership and dependency direction

Planner/human:
- Chooses scope, requirements, risk profile, accepted policies, milestones, and separate edit/push/merge/publication permissions.
- Freezes cross-repository contracts before implementation.
- Authorizes baseline promotion and breaking-policy changes.

my-dev-kit:
- Owns static indexing, graph facts, bounded retrieval, source provenance, and supported framework/API/data relationships.
- Does not execute project tests, browsers, migrations, scanners, or deployment.
- Hosts central ecosystem documentation without becoming a runtime coordinator.

my-dev-kit-orchestrator:
- Owns workflow requirements, staged readiness, lifecycle, accepted evidence references, correction routing, and final-report eligibility.
- Extends existing integrity/judge owners; does not recalculate Observer geometry or Lab security findings.
- Keeps repository-context readiness separate from execution/assurance readiness. A failed test or missing execution record is not automatically NEED_CONTEXT. Add a separately typed evidence dimension and integrate it into the existing final-eligibility path without redefining legacy context verdicts.
- Does not run the coding agent or project commands.

my-dev-kit-lab:
- Owns authorized verification capture/import adapters, scoped assurance evaluators, experiments, compatibility fixtures, and coordinated validation reports.
- Reuses existing command/process/browser/report/security owners.
- Can independently report a scoped assurance result, but does not duplicate Orchestrator workflow eligibility.

my-frontend-observer:
- Owns browser observations, screenshots, visual/reference contracts, browser diagnostics, supported performance capture, and eventually controlled state/browser-matrix evidence.
- Never edits target source or silently broadens loopback/credential boundaries.

Target project and CI:
- Own actual tests, application setup, migrations, fixtures, credentials, build configuration, instrumentation, and deployment.
- May produce compatible evidence without running a full Orchestrator workflow.

Data flow:

    target source ----------> Kit --------> native static artifacts ----+
    controlled local app ---> Observer ---> native runtime artifacts ---+--> evidence references
    project tests/CI --------> Lab adapters / native reports ------------+          |
    target/source ----------> Lab assurance ----------------------------+          v
                                                                       Orchestrator integrity
                                                                              |
                                                                       eligibility/correction

Lab's cross-repository regression suite tests this flow as a development dependency. It does not become an unavoidable runtime component of every edit.

## 5. Contract ownership and staged freeze

ECO-00 freezes the minimum identity/envelope/compatibility interfaces and the requirement-to-evidence reference needed by ECO-01. Runtime-state and metric-domain contracts below are reserved interface responsibilities; their complete schemas, limits, and fixtures are frozen immediately before their own milestones. Do not hold the first working integration hostage to a speculative universal schema.


### 5.0 Contract-governance principles

Before defining individual schemas, apply these rules to every cross-repository interface:

- One repository owns each canonical schema or semantic policy. Consumers may vendor/generated-copy it for validation, but they do not fork its meaning.
- A schema version describes serialized structure and semantics. A package version describes implementation. They are never treated as the same namespace.
- A capability identifier describes behavior that may span several schema revisions without forcing consumers to infer capability from package version.
- A policy version describes decision thresholds/rules. Re-evaluating identical raw evidence under a changed policy produces a new evaluation result, not a mutation of the old result.
- Native producer artifacts remain authoritative within their own domain. Shared envelopes reference them rather than flattening them into an impoverished universal result.
- Cross-tool artifacts are immutable once used for certification. Corrections generate a superseding artifact with a new identity.
- Every mandatory consumer decision is fail-closed for unknown required schema majors, missing required capability, digest mismatch, wrong subject, or incomplete required evidence.
- Optional unknown evidence is not a failure by itself, but the consumer must state that it was not evaluated.

### 5.1 Contract lifecycle

Every ecosystem contract follows this state model:

```text
DRAFT
  -> FROZEN_FOR_MILESTONE
  -> IMPLEMENTED_BY_PRODUCER
  -> IMPLEMENTED_BY_CONSUMER
  -> INTEGRATION_TESTED
  -> CERTIFIED_FOR_PROFILE
  -> DEPRECATED
  -> RETIRED
```

Rules:

- `DRAFT` may change freely and cannot be used as a release gate.
- `FROZEN_FOR_MILESTONE` means field names, semantics, error handling, and required fixtures are fixed for the milestone. A material change requires a contract-revision decision and invalidates implementation assumptions that depended on the prior draft.
- `IMPLEMENTED_BY_*` means repository-local tests pass; it does not imply interoperability.
- `INTEGRATION_TESTED` requires a real producer artifact consumed by the actual consumer candidate, not only handwritten fixtures.
- `CERTIFIED_FOR_PROFILE` applies to a defined compatibility bundle and assurance profile, never universally.
- `DEPRECATED` remains readable/writable only according to the documented compatibility plan.
- `RETIRED` is allowed only after supported consumers have a migration path and no active certified bundle requires the old contract.

Avoid arbitrary time-based deprecation windows. Retirement is capability- and consumer-readiness-based. At minimum, the replacement contract must have a certified bundle and every currently supported consumer must either read it or explicitly declare the old profile unsupported before old-reader support is removed.

### 5.2 Contract-change decision record

Every cross-tool contract change records:

```text
CONTRACT_ID
CURRENT_REVISION
PROPOSED_REVISION
OWNER_REPOSITORY
AFFECTED_PRODUCERS
AFFECTED_CONSUMERS
CHANGE_CLASS: PATCH | ADDITIVE | BREAKING | POLICY_ONLY
RATIONALE
OLD_BEHAVIOR
NEW_BEHAVIOR
MIGRATION_OR_DUAL_READ_PLAN
FIXTURE_CHANGES
CERTIFICATION_MATRIX_CHANGES
DEFAULT_ACTIVATION_CHANGE
ROLLBACK_PATH
```

A package release note is not a substitute for this decision record.

### 5.3 EnvironmentIdentityV1

`SubjectIdentityV1` identifies the source candidate; `EnvironmentIdentityV1` identifies the execution context that can materially change evidence.

Minimum fields/concepts:

- operating system and architecture;
- runtime/toolchain identity where relevant (for example Node and browser engine/build);
- dependency-install identity or lockfile digest;
- non-secret configuration/profile identity;
- database/fixture dataset identity when runtime behavior depends on it;
- timezone/locale/device profile only when relevant to the selected evidence;
- instrumentation mode and test mode when they alter behavior;
- explicit unavailable/unknown fields rather than invented defaults.

Environment identity should be bounded. Do not serialize an entire process environment or leak secrets merely to improve reproducibility.

### 5.4 NativeArtifactReferenceV1

A cross-tool artifact points to a native producer artifact using a bounded reference:

- producer-owned artifact kind and schema version;
- relative path or stable handle under the declared evidence root;
- SHA-256 digest of the referenced bytes;
- optional bounded logical ID returned by the producer;
- byte size and media type where useful;
- provenance showing whether the reference was captured directly or imported;
- path-containment validation and no arbitrary path dereference by an untrusted consumer.

Consumers validate the digest before trusting cached/imported content. A file with the right name but the wrong bytes is incompatible evidence.

### 5.5 EvidenceRequirementV1

Keep requirements separate from evidence instances. A requirement contains:

- stable requirement ID and owning workflow/profile;
- semantic category (`test`, `build`, `lint`, `visual`, `security`, `accessibility`, `performance`, `api-contract`, `supply-chain`, or future registered category);
- required/optional status;
- target scope and responsibility reference;
- accepted artifact kinds/capabilities;
- minimum producer contract support, not an inferred package version;
- freshness rule and subject/environment matching rule;
- accepted native verdicts and explicit incomparable/unavailable treatment;
- policy reference when a domain evaluator is required;
- correction owner when the requirement is unsatisfied.

This prevents a generic PASS-shaped record from satisfying an unrelated requirement.


### 5.6 EvidenceRequirementEvaluationV1 and RunAssuranceSummaryV1

Orchestrator needs a generic consumer-side decision model that does not confuse assurance failures with missing static context.

Recommended requirement-evaluation states:

- `satisfied`: compatible current evidence meets the requirement and its selected policy;
- `failed`: compatible current evidence ran/evaluated and the native/policy result failed;
- `missing`: required evidence was never supplied or produced;
- `unavailable`: the required check could not execute because a prerequisite/tool/runtime was unavailable;
- `stale`: evidence exists but does not match the required subject/freshness contract;
- `incompatible`: evidence exists but the consumer cannot safely interpret its required schema/capability;
- `incomplete`: evidence is compatible but truncated/partial in a way that loses required information;
- `not-applicable`: the selected requirement explicitly does not apply to this target/profile;
- `unevaluated-optional`: optional evidence was omitted or unsupported without blocking the profile.

`RunAssuranceSummaryV1` aggregates requirement evaluations without hiding them behind a score. It records blocking requirement IDs, correction owner/category, evidence references, and overall eligibility for the selected assurance profile.

Mapping rule:

```text
repository-context deficiency -> existing context-readiness / NEED_CONTEXT path
failed executed test/security/accessibility/etc. -> assurance failure/correction path
missing/unavailable mandatory execution evidence -> assurance incomplete/blocking path
stale/incompatible mandatory evidence -> assurance refresh/compatibility blocking path
optional unevaluated evidence -> visible but non-blocking
```

The exact judge/correction enum integration belongs to the Orchestrator version-start design. Do not force all these conditions into the legacy `NEED_CONTEXT` verdict merely to reuse an existing string.

### 5.7 SubjectIdentityV1
- Stable target identifier, source commit when available, and a scoped source-snapshot/input-manifest digest.
- Dirty tracked files and relevant untracked source files must be represented. A commit SHA alone is insufficient.
- Lockfile/dependency inputs, non-secret configuration, and source selection/exclusions are declared.
- Runtime build identity is recorded separately. A loopback URL does not prove which source produced the running application.
- Provenance distinguishes caller-declared identity from identity corroborated by a trusted capture/build process.

### 5.8 EvidenceEnvelopeV1
- Namespaced kind and independent schema version.
- Producer package/version and invocation/run identity.
- Subject reference and environment reference.
- Native payload kind/schema, bounded relative reference, and byte digest.
- Availability, completeness, truncation, limitations, and provenance strength.
- Native result/exit code remain available; neither is blindly converted to a common PASS.
- No credentials, raw environment dumps, request bodies, or unbounded logs embedded in the envelope.

### 5.9 VerificationPlanV1 and VerificationRecordV1
- Stable requirement IDs, required/optional status, scope, accepted evidence kinds, and versioned policy references.
- The plan is frozen before final verification; modifying it changes its digest and requires re-evaluation.
- Records distinguish direct capture, CI-attested import, and caller-authored/imported assertions.
- Command identity, resolved executable, argv, cwd, tool version, execution status, exit code, duration, and bounded stdout/stderr references.
- Parsed test totals only when a supported reporter adapter actually supplies them. Unknown counts are unavailable, not zero.
- A nonzero exit code, timeout, malformed report, or unsupported required adapter cannot become PASS because output contains the word 'passed'.
- Evidence for a test is not interchangeable with evidence for build, lint, visual acceptance, security, or documentation.

### 5.10 ConsumerSupportV1
- Accepted artifact kinds/schema versions and required capabilities.
- Explicit handling of legacy, unknown, unavailable, partial, and incompatible inputs.
- Supported versus tested package combinations are distinct.
- Unknown mandatory capability/schema fails closed. Optional unsupported evidence is explicitly not evaluated.

### 5.11 RuntimeTargetContractV1
- Local target identity, allowed origins, browser/session settings, route, viewport, theme, fixture/data identity, and desired/achieved state evidence.
- Declared authenticated state is not proof of login.
- Project-owned setup establishes state; no implicit shared browser session across Lab and Observer.
- Authorized command execution is opt-in. Records and reports never become executable instructions.
- Credentials are ephemeral, redacted, excluded from durable artifacts, and used only in an explicitly authorized isolated environment.
- No production reset, automatic remote crawling, blanket network permission, or arbitrary evaluation escape hatch.

### 5.12 MetricPolicyV1
- Metric ID/definition version, units, collection method, applicability, sample counts, aggregation, uncertainty, and missing-value semantics.
- Threshold/policy ID/version separate from metric definition.
- Repeated runs required for noisy performance comparisons; no claim of field conformance from a single local browser run.
- Automated accessibility evidence never claims full accessibility conformance.
- Security control references include the standard version and bounded tested coverage.

### 5.13 CompatibilityBundleV1
- Milestone/profile ID, specification digest, exact tool package artifacts/versions/source commits/hashes, contract capabilities, and fixture revision.
- Environment matrix and test-result references.
- Status: proposed, candidate, certified, rejected, or superseded.
- Certification scope is explicit. A bundle certified for visual change review is not automatically certified for authenticated security testing.

Common schema ownership: canonical interface-only assets under my-dev-kit/contracts/ecosystem/. Native domain schemas stay in their producing repositories. Consumer copies are pinned/generated with hash checks, not separately edited definitions. No runtime downloads of schemas or implicit package installation.

## 6. Compatibility rules

- Package SemVer and artifact schema versions are independent.
- For major-1 packages, backward-compatible feature additions get minor releases; corrections get patch releases; incompatible public behavior requires an appropriate major or explicitly compatible opt-in path.
- Although pre-1.0 packages have weaker SemVer stability guarantees, use conservative compatibility discipline and exact certification pins.
- 'Additive' is not automatically compatible: closed-object validators reject unknown fields, and new enum values may break consumers. Prefer separate optional sidecars when native readers are closed.
- Readers must identify unsupported required schema/capability rather than silently dropping fields.
- Preserve old native artifacts. Never rewrite approved baselines, historical evidence, or published package bytes in place.
- For a breaking schema transition, introduce dual readers first, then an opt-in new producer format, then certify and activate the new path. Keep the old writer/default until its supported consumers can migrate.
- No downgrade that discards required witness evidence. Legacy evidence remains usable for its original supported workflow, not retroactively upgraded into stronger assurance.
- Normal development may resolve current supported upstreams at task start, but then fixes them for that run. Release and regression validation use exact artifacts, never moving latest tags.


### 6.1 Dependency classes

Every cross-repository relationship must be labeled as one of these classes:

| Dependency class | Meaning | Example |
| --- | --- | --- |
| Runtime package dependency | One package imports/executes another as part of supported normal behavior | Use only when genuinely necessary |
| Contract dependency | A consumer understands an artifact/capability owned elsewhere | Orchestrator consuming bounded Observer evidence |
| Development/test dependency | A repository's CI uses another candidate to verify compatibility | Lab ecosystem fixtures |
| Documentation dependency | A repo links to the canonical cross-repo guide | sibling docs links |
| Optional enrichment dependency | Evidence improves a result but is not needed for core execution | Kit static graph enriching Lab API analysis |

Do not convert a contract dependency into an npm dependency merely for convenience.

### 6.2 Compatibility vocabulary

Use these terms consistently:

- **Supported:** the consumer declares the contract/capability acceptable in principle.
- **Tested:** a particular producer/consumer combination executed at least the defined compatibility test.
- **Certified:** the exact bundle passed the complete profile-specific certification gate.
- **Active:** the profile is allowed to govern workflow completion by default for that selected configuration.
- **Legacy-readable:** the consumer can interpret an older artifact sufficiently for its original workflow, but it may not satisfy newer requirements.
- **Incompatible:** the consumer cannot safely use the artifact for the requested requirement.
- **Unevaluated:** optional evidence exists but no compatible evaluator was selected.

Never use `supported` and `certified` interchangeably.

### 6.3 Capability negotiation

Consumers decide compatibility using explicit artifact metadata and a local support registry. They do not probe package versions and guess.

Conceptually:

```text
artifact.kind
artifact.schemaVersion
artifact.capabilities[]
artifact.producer
requirement.acceptedKinds[]
requirement.requiredCapabilities[]
consumer.supportedSchemas[]
consumer.supportedCapabilities[]
```

The evaluation result records *why* a boundary was accepted or rejected. Unknown capability names cannot satisfy mandatory requirements.

### 6.4 Compatibility matrix policy

For each new contract revision, test at least:

1. previously supported producer -> new consumer;
2. new producer -> new consumer;
3. new producer -> previously supported consumer when backward compatibility is claimed;
4. minimum supported producer -> new consumer when a minimum remains advertised;
5. malformed/unknown-major producer -> consumer failure path;
6. optional unsupported extension -> explicit unevaluated path;
7. exact installed-package candidates -> integration fixture.

Do not build an unbounded Cartesian matrix over every historical version. The bundle registry records what was actually tested.

### 6.5 Breaking-change sequencing

If a producer would emit something an old supported reader cannot accept:

```text
consumer dual-reader release
    -> certify old producer + new reader
    -> producer opt-in writer release
    -> certify new producer + new reader
    -> activate new writer/default only after migration evidence
    -> deprecate old writer/read path
```

If a producer change is truly backward-compatible under the existing reader contract, producer-first publication is permitted, but the new ecosystem capability remains uncertified until integration testing completes.

## 7. Adopted package-version reservations

These reservations were adopted by ECO-00 on 2026-09-25. Published history does not change, and adoption does not imply implementation. Stable milestone IDs remain the coordination identity if a later explicit planning decision moves an unimplemented target.

### 7.1 Kit
- 1.13.0: existing Android proof/example scope unchanged.
- 1.14.0: existing framework expansion, with explicit facts needed by future full-stack contracts; preserve all existing planned framework work.
- 1.15.0 / KIT-API-01: supported UI/client/API/schema/data relationships and contract-oriented change evidence, building on 1.14.0. No complete static proof of authorization or migrations.
- 1.16.0: coordinated source-evidence producer (released). Original ECO-00 1.16.0 / KIT-OPS-01 bounded configuration/instrumentation/deployment-source facts remain planned and unimplemented, release unallocated; not required for the initial rollout.
- 1.16.1 / KIT-FACTS-02: released corrective patch; see Section 7.1.4.
- 1.16.2 and 1.16.3: released confined-runtime and responsibility-specific evidence corrections; see the local roadmap.
- 1.16.4 / KIT-FACTS-03 and 1.16.5 candidate-family correction: released; see Section 7.1.5.
- 1.17.0: planned independent bounded frontend retrieval completion; see Section 7.1.3 and the local roadmap.
- 2.0.0: retained separate larger schema/plugin program; not a prerequisite.

#### 7.1.1 Post-ECO-00 Kit v1.12.5 additive patch decision — 2026-09-28

A later explicit planning decision added Kit v1.12.5 between the published v1.12.4 baseline and the already-reserved v1.13.0 milestone. This is an additive patch reservation; it does not move, rename, compress, or redefine any ECO-00 reservation.

**Status update: Kit v1.12.5 is published.** Its affected-neighborhood refresh capability is available as an installable prerequisite for Lab v0.6.3; this does not imply that Lab v0.6.3's consuming implementation now exists.

- 1.12.5: affected-neighborhood incremental refresh over the existing partial-rebuild architecture — published.
- 1.13.0: Android retrieval benchmarks, examples, and workflow documentation remains unchanged (planned).
- 1.14.0: framework expansion remains unchanged.
- 1.15.0 / KIT-API-01 remains unchanged.
- 1.16.0 / KIT-OPS-01 remains unchanged.
- 2.0.0 remains the separate larger schema/plugin program.

Kit v1.12.5 is the published prerequisite for Lab v0.6.3 to execute the planned affected-neighborhood-refresh treatment against a real upstream Kit capability. The dependency is capability-level rather than an npm dependency: Lab must record requested treatment and actual Kit execution/fallback and must not simulate the upstream refresh by editing index artifacts. Publishing Kit v1.12.5 makes the prerequisite available; it does not mark the separate Lab v0.6.3 implementation complete.

#### 7.1.2 Post-ECO-00 Kit v1.12.6 additive patch decision — 2026-10-05

A later explicit repository-local planning decision adds Kit v1.12.6 between the published v1.12.5 baseline and the already-reserved v1.13.0 milestone. This is an additive local patch reservation; it does not move, rename, compress, or redefine any ECO-00 reservation or downstream ecosystem dependency.

- 1.12.6: bounded retrieval precision — ownership-oriented search for natural-language implementation queries plus trustworthy optional generic-symbol end-line evidence for bounded source retrieval. Status at this planning decision: implementation complete; unreleased.
- 1.13.0: Android retrieval benchmarks, examples, and workflow documentation remains unchanged (planned).
- 1.14.0 through 1.16.0 and 2.0.0 retain their adopted assignments unchanged.

Kit v1.12.6 is not a new prerequisite for Lab v0.6.3 or ORC-EVIDENCE-01. Lab v0.6.3 continues to depend on the already-published v1.12.5 affected-neighborhood capability. The v1.12.6 patch is repository-local retrieval hardening that may proceed independently under the existing coordination rules.

**Status update: Kit v1.12.6 is published.** Ownership-oriented search and bounded retrieval with trustworthy generic symbol boundaries are available in the current package. This does not change the existing Lab v0.6.3 dependency on Kit v1.12.5 or any later milestone assignment.

#### 7.1.3 Post-ECO-00 Kit v1.17.0 frontend retrieval completion reservation — 2026-10-10

A later Kit-local planning decision reserves v1.17.0 after unchanged v1.13.0–v1.16.0 milestones and before the independent v2.0.0 program. It completes bounded test-title, React render/prop/event, scoped literal, storage operation and grounded route/guard retrieval within existing Kit architectures. The Kit ROADMAP owns the detailed scope and a nineteen-item disposition of the prior frontend improvement notes.

This does not move any ECO-00 version, expand KIT-API-01 or KIT-OPS-01, or create a new prerequisite for ECO-01, Lab v0.6.3 or Orchestrator v1.7.0. Project/Orchestrator test execution and Observer browser-visible validation retain their existing ownership.

#### 7.1.4 Coordinated source-evidence corrective patch — 2026-11-25

Historical planning and qualification record. Statements of unreleased or pending status in this subsection refer to their original checkpoint; the current release disposition is recorded above and in Section 7.1.5.

Later source-evidence decisions superseded the earlier version reservations, not their feature scope: Kit 1.16.0 and Lab 0.11.0 are the released coordinated producer/consumer pair. KIT-OPS-01 and LAB-A11Y-01 remain planned, unimplemented and release-unallocated. The dated 7.1.1–7.1.3 statements preserve their historical mapping. Existing product acceptance and target certification are distinct.

Kit 1.16.1 / KIT-FACTS-02 and Lab 0.11.1 / LAB-FACTS-02 retain their corrective-patch allocations before the next feature releases. Lab 0.11.1 remains unpublished and awaits independent authentication of the published Kit 1.16.1 dependency. Their evidence extensions are additive and legacy compatibility is qualified. The [Kit roadmap](ROADMAP.md#version-1161) and [Lab roadmap](https://github.com/dailephd/my-dev-kit-lab/blob/main/docs/ROADMAP.md#v0111--predicate-scoped-audit-qualification-correction-lab-facts-02) own detailed scope and acceptance. A newer external report explicitly names the released pair and reports full requested file selection but incomplete mandatory audit coverage. That report and the two-repository retrieval evidence informed the original qualification and obligation classification. The result remains distinct from historical target records.

The revised investigation explicitly includes ordinary static imports/re-exports and reverse-reference coverage, supported destructured declarations/exports, each reported computed-import site, actual conditional-test syntax and separate package provenance discrepancies. Kit owns qualified observations, supported static resolution profiles and bounded target-domain proofs. Lab owns acquisition integrity, applicability, predicate qualification, target-scoped reference/exclusion use, independent findings, coverage, diagnostics and exit policy. Candidate existence, source references, exact runtime references, finite target bounds and complete relevant-origin coverage are distinct claims. Complete file selection or expression enumeration does not complete an audit. Unresolved mandatory work retains natural exit 2; target findings and claimed false positives require their own adjudication.

The reported earlier architecture investigation was partial and stopped at retrieval bootstrap: an intended package version was identified, but no installed executable or repository index was qualified, created or reused. This is not a coordinated readiness result. The subsequent evidence task authenticated retained witnesses, qualified the pinned retrieval executable and established matching navigation indexes. Bounded retrieval verified acquisition, proof validation, pagination, cache invalidation, applicability, and reader/writer compatibility before the Planner approved the implementation profile and acceptance matrix. A documentation-only successor must not silently relabel old source snapshots. Keep target source/identity/raw evidence local and publish only synthetic fixtures and redacted diagnostics. Preserve historical results; only complete authorized replay can establish a new target-certification result.

Qualify exact local packed candidates independently and then together; prove old/new reader compatibility before producer-first publication. If a new mandatory shape would break a supported reader, qualify the consumer dual-reader first. Assess the reserved patch versions against both missing-capability scope and compatibility before implementation. Compare source, exact archive, installed CLI, registry metadata and release-tag identities as a separate provenance gate; do not infer semantic causality or repair old provenance from a metadata mismatch alone. No implementation, package version, merge or publication authorization is implied. Preserve Kit v1.17.0, Lab v0.12.0 and all later feature assignments, including v1.19.0 / v0.19.0 deferred binary/context and Python relative-import capabilities. Broader runtime reference closure, arbitrary computed-import resolution and build-dependent mapping remain unallocated. No Orchestrator or Observer change is required.

The KIT-FACTS-02 compatibility decision keeps the legacy exact-file page as the default under both artifact schemas. The supplemental Playwright modifier proof requires an explicit page-zero lookup request against schema 1.2.0. Lab producer admission and integration remain separate from Kit qualification.

The authorized A6 producer scope includes bounded static local JS/TS references under authenticated Bundler-compatible TypeScript configurations and independent modifier completeness when general diagnostics reach their cap. Global augmentation extraction and PowerShell source evidence remain separate unimplemented capabilities without release assignments. Runtime-generated import destinations remain unsupported. Implementation-stage exact package qualification and coordinated external regression are complete. Separate Step 5 readiness and release preparation remain pending. The qualified local archives carry the 1.16.0 and 0.11.0 package metadata.

The Gate K correction adds bounded explicit relative NodeNext ESM imports and
immediate re-exports to the existing ordinary Kit proof. Evidence from
targeted producer lookups identifies qualified facts and remaining blockers.
Lab must admit the exact corrected producer and rerun the applicable Gate K
audits to establish current coverage. Bare package and runtime-generated
destinations remain outside this correction.

#### 7.1.5 Coordinated semantic evidence remediation — 2026-12-23

The planning intake reserved Kit v1.16.4 / KIT-FACTS-03 and Lab v0.11.2 / LAB-FACTS-03 after reconciling the already implemented Kit v1.16.3 responsibility-specific evidence release source. The older handoff's Kit v1.16.3 proposal is superseded; no release state is inferred from package metadata. The [Kit roadmap](ROADMAP.md#version-1164) owns detailed K01–K11 scope and the FIX-03 investigation. Lab's own roadmap and planner govern consumer implementation. The historical FACTS-02 assignments and results above remain intact.

#### Kit v1.16.5 and Lab v0.11.2 corrective sequence

Current disposition (2026-12-31): both releases are published according to repository current-state records and matching Git tag metadata. Lab 0.11.2 pins Kit 1.16.5. The implementation and release sequence below is retained for provenance, not an active release checklist. Historical target audits remain uncertified; post-release local storage/evidence closeout is a separate responsibility and is not verified by this GitHub review.

Kit v1.16.5 is the bounded KIT-FACTS-03 candidate-family patch. Lab v0.11.2 includes LAB-FACTS-03 independent reader and exact local producer admission. Published Kit 1.16.4, the exact local correction carrying metadata 1.16.4, and the registry version 1.16.5 have distinct producer identities. Published Lab 0.11.1 and its Kit 1.16.1 pin remain a separate pair. The unreleased Lab implementation preserves normal default Kit 1.16.4 and uses the qualified correction through the paired local override.

Decision and execution order

1. Complete the K1/L1 corrective implementation (complete).
2. Complete H1–H4 architecture and applicability hardening (complete).
3. Reconcile final documentation and verify the affected implementation responsibilities (Step 4-R3).
4. Finalize and freeze all Kit package-producing inputs, including packaged documentation.
5. Produce and qualify one exact local Kit candidate distribution.
6. Import the authenticated distribution into independently owned Lab custody.
7. Bind its exact authorized distribution identity through Lab's producer admission catalog.
8. Freeze the corresponding Lab candidate.
9. Run individual readiness and coordinated exact-pair qualification.
10. Adjudicate release and activation order using the actual release-prepared producer and supported consumer compatibility.
11. Release Kit 1.16.5 when its applicable gates qualify.
12. Authenticate Kit 1.16.5 from the registry.
13. Migrate Lab's exact producer dependency and lockfile, then requalify the final published-default candidate.
14. Release Lab 0.11.2 after its applicable gates qualify.
15. Perform post-release closeout separately.

The activation condition is `CONSUMER_FIRST_REQUIRED` for affected readers that negotiate P03 and reject the corrected configured family. Published Lab 0.11.1 pins Kit 1.16.1 and does not negotiate P03. Qualify the actual prepared producer and supported consumer pair before activation and use those results to adjudicate publication order.

Record exact artifact digests in private qualification evidence. The Lab catalog binding is a separate assignment. Changes to any Kit packaging input after qualification produce a new distribution identity, including changes to packaged documentation. Matching executable or runtime bytes do not authenticate a different archive.

Historical application replays retain their earlier producer and reader identities and uncertified outcomes. Refresh affected P03 premises and bounds, detector attributions and coverage findings on the immutable replay subjects during coordinated qualification.

Kit qualifies supported package and local source references, dotted stems (including the earlier FIX-01 graph correction), resource presence, finite expression destinations, bounded static paths, multi-hop Playwright bindings, executable declaration completeness, relevant PowerShell origins and consistent negotiated evidence. The bounded ambient/PowerShell obligations are newly admitted to planning, not general language coverage. Lab independently verifies evidence and owns detector applicability, findings, coverage reconciliation and exit policy. K11 parameterized frontend test extraction is conditional; substantive test-block retrieval remains Kit v1.17.0. Existing v1.19.0 / v0.19.0 and v2.0.0 reservations, KIT-OPS-01 and LAB-A11Y-01 remain unchanged.

Freeze shared evidence contracts, proof capability identifiers, supported profiles and compatibility from current bounded retrieval and authenticated original obligations before dependent implementation. Independently qualify exact packed local Kit and Lab candidates, then qualify the pair against the original immutable external audit subject and separately the corrected subject. Reconcile all original reported 776 coverage records without silently discarding mandatory obligations. Native incomplete is not certification. Producer-first publication requires compatibility with existing consumers; otherwise qualify a dual-reader transition. Lab must explicitly admit the exact published producer package. No implementation or publication is authorized by this planning entry.

Version 1.16.4 implements KIT-FACTS-03. [Kit contracts](CONTRACTS.md#kit-facts-03-evidence-contracts-v1164) preserve the older closed single-extension/single-wrapper proof and negotiate the multi-hop witness separately. Lab's managed provider, independent validators and source-fact adapter own exact producer admission and consume the separately qualified resource, destination, declaration and reference-origin evidence. See [current readiness dependencies](PROJECT_PROGRESS.md#kit-facts-03-implementation-and-qualification).

### 7.2 Orchestrator
- 1.5.0: published Semantic Continuity and Evidence-to-Implementation Bridge; canonical RSP-NNN responsibility identity is an existing native contract that later evidence references rather than redefines.
- 1.6.0 / ORC-TELEMETRY: published on 2026-09-26; versioned native run-invocation telemetry and deterministic workflow-economics derivation are now available without claiming target-application observability.
- 1.7.0 / ORC-EVIDENCE-01: released 2026-10-15. Typed evidence requirements/references, supported Kit and Observer adapters, canonical integrity/judge evaluation, structured status/check output and run/export persistence are implemented. Lab executable-evidence intake, execution-assurance lifecycle integration and ECO-01 certification remain separate outstanding work; no successor version is allocated by this reconciliation.
- Further Orchestrator releases are not automatically required for each new Lab check. Versioned generic requirement/evidence interfaces should allow new externally evaluated profiles without duplicating their policy. A genuinely new mandatory lifecycle semantic requires a separately scoped minor.

### 7.3 Observer
- 0.10.0: published full visual workflow, unchanged.
- 0.10.1: released baseline-context replay maintenance; no change to the reserved diagnostics milestone.
- 0.11.0 / OBS-DIAG-01: bounded/redacted console, page-error, request-failure and HTTP-response evidence; distinguish network transport failure from an expected HTTP error; explicit observation windows and optional diagnostic contracts.
- 0.12.0 / OBS-STATE-01: governed project-supplied test-state/session setup contract with achieved-state evidence. Reuse ownership boundaries; do not turn Observer into a general journey runner or authentication platform.
- 0.13.0 / OBS-PERF-01: versioned local performance capture, browser/environment provenance, comparable baseline/candidate samples, unavailable metrics explicit.
- 0.14.0 / OBS-BROWSER-01: bounded browser/viewport matrix; preserve each browser's identity and capabilities. Unsupported browser metrics remain unavailable. Do not compare baselines across incompatible engines as though identical.

### 7.4 Lab — adopted additive reservations with no rebaseline of existing scope

ECO-00 rejects the earlier proposal to reuse 0.6.0 for LAB-EVIDENCE-01 because 0.6.0 is already published as index freshness and changed-file detection. It also avoids moving the already-agreed 0.6.1-0.9.2 roadmap. Existing assignments remain intact:

- 0.6.0: published index freshness and changed-file detection.
- 0.6.1-0.6.3: affected-neighborhood, incremental-change/staleness, and partial-refresh planning, unchanged.
- 0.7.0-0.7.2: context-window scaling, synthetic large-repository generation, and real/local-repository experiments, unchanged.
- 0.8.0-0.8.2: retrieval precision/recall, query-strategy comparison, and context-pack experiments, unchanged.
- 0.9.0-0.9.2: agent-success, provider telemetry/scheduler, and hardened prompt/report/gallery work, unchanged.
- 0.10.0 / LAB-EVIDENCE-01: authorized verification capture/import, evidence identity/integrity, pure adapter contracts, controlled target boundary, and isolated ecosystem certification harness. Reuse existing process/browser/report infrastructure; not an unrestricted task runner.
- 0.11.0: coordinated source-evidence consumer (released). Earlier ECO-00 0.11.0 / LAB-A11Y-01 quality-audit substrate and bounded live accessibility adapters, manual-review requirements and explicit target-state provenance remain planned and unimplemented, release unallocated.
- 0.11.1 / LAB-FACTS-02: released historical predicate-scoped correction; see Section 7.1.4.
- 0.11.2 / LAB-FACTS-03: released; independently qualifies the supplemental Kit proofs and pins published Kit 1.16.5. Native incomplete audit results remain incomplete.
- 0.12.0 / LAB-WEBSEC-01: bounded local web-app security profile through the existing security-validation owner; no remote or manual pentesting by default.
- 0.13.0 / LAB-PERF-01: performance budget/regression adapters, statistical comparison and applicability rules.
- 0.14.0 / LAB-API-01: API/schema compatibility evidence and project-owned database/migration verification.
- 0.15.0 / LAB-SUPPLY-01: SBOM/license-policy/provenance adapters with explicit claim-strength boundaries.
- 0.16.0 / LAB-TEST-01: test-quality adapters and non-heuristic raw evidence for coverage, mutation, and repeated-run flakiness where supported.
- 0.17.0 / LAB-OPS-01: bounded observability/configuration/IaC evidence adapters only when demanded by real target projects.
- 1.0.0 and existing 1.1.0-1.4.0 post-stable milestones retain their current purposes.

The original ECO-00 decision was an additive reservation, not a relocation. Its earlier assignments are historical where superseded by Section 7.1.4; original unimplemented feature scope remains preserved. Chronological order inside the package is a release constraint, not a claim of technical dependency among unrelated evidence domains.


### 7.5 Adopted dependency matrix by milestone

This table describes *capability prerequisites*, not permanent package pins.

| Milestone | Producer capability required | Consumer capability required | Packages expected to change | Packages not required to change |
| --- | --- | --- | --- | --- |
| ECO-00 | none; documentation/fixtures only | none | none necessarily | all runtime packages |
| ECO-01 | Lab verification/evidence capture; adapters for current native artifacts | Orchestrator generic evidence intake | Lab, Orchestrator | Kit, Observer unless missing provenance is demonstrated |
| ECO-02 | Observer diagnostics/state evidence | generic evidence intake already shipped | Observer | Kit; Lab optional for certification only; Orchestrator unless lifecycle semantics change |
| ECO-03 | Lab accessibility/security evaluators | generic evidence intake | Lab | Kit/Observer not mandatory for first profile |
| ECO-04 | Observer performance/browser evidence | Lab metric/policy evaluation + generic Orchestrator intake | Observer, Lab | Kit |
| ECO-05 | Kit supported API/data relationship evidence; project-native execution evidence | Lab API/migration evaluation + generic Orchestrator intake | Kit, Lab | Observer unless UI runtime verification selected |
| ECO-06 | domain-specific native/adapted evidence | generic evidence intake | mostly Lab; bounded Kit additions where justified | Observer for non-browser profiles |
| KIT-FACTS-02 / LAB-FACTS-02 (implemented unreleased) | Qualified binding/test observations, supported static import profiles and bounded reference domains | Predicate-scoped reference/exclusion qualification, diagnostics and truthful incomplete results | Kit and/or Lab as demonstrated by authenticated obligations, profile and compatibility decisions | Orchestrator, Observer |

### 7.6 Version-number collision rules

Before changing an adopted reservation:

1. inspect current package metadata, tags/releases, active branches, and current roadmap;
2. preserve any already assigned unreleased scope;
3. if a reserved version becomes occupied by other approved work, choose the next free version rather than silently redefining it;
4. stable milestone IDs (`ECO-*`, `KIT-*`, `ORC-*`, `LAB-*`, `OBS-*`) survive an explicitly approved version move;
5. update both the central mapping and affected local roadmap only after an explicit decision authorizes the move.

ECO-00 resolved the Lab collision by preserving all existing 0.6.0-0.9.2 assignments and adding LAB-EVIDENCE-01 at 0.10.0. No Lab roadmap scope was rebaselined.


### 7.7 Adopted release train view

The release train preserves the ECO-00 baseline and historical adopted ordering, including corrective reservations as they stood at that checkpoint. It is not the current release queue; consult the 2026-12-31 checkpoint and Section 14. It does not designate the current release of every repository; consult each repository's latest published state and current-state documentation. Unallocated historical reservations are shown separately.

```mermaid
flowchart LR
  subgraph KIT[my-dev-kit]
    K124[1.12.4] --> K125[1.12.5: affected-neighborhood refresh] --> K126["1.12.6: bounded retrieval precision"] --> K13[1.13 Android proofs] --> K14[1.14 framework expansion] --> K15[1.15 KIT-API-01] --> K16[1.16 coordinated source evidence] --> K161[1.16.1 KIT-FACTS-02 corrective patch] --> K17[1.17 frontend retrieval completion]
    KOPS["KIT-OPS-01: release unallocated"]
  end

  subgraph ORC[orchestrator]
    O15[1.5.0 semantic continuity] --> O16[1.6.0 workflow telemetry] --> O17[1.7 ORC-EVIDENCE-01]
  end

  subgraph OBS[observer]
    B10[0.10.0 visual workflow] --> B11[0.11 diagnostics] --> B12[0.12 controlled state] --> B13[0.13 performance] --> B14[0.14 browser matrix]
  end

  subgraph LAB[lab]
    L060[0.6.0 freshness] --> L061[0.6.1 neighborhoods] --> L062[0.6.2 staleness] --> L063[0.6.3 partial-refresh planning]
    L063 --> L07[0.7 scaling] --> L08[0.8 retrieval] --> L09[0.9 agent/provider work] --> L010[0.10 LAB-EVIDENCE-01]
    L010 --> L011[0.11 coordinated source evidence] --> L0111[0.11.1 LAB-FACTS-02 implemented unreleased] --> L012[0.12 web security] --> L013[0.13 performance] --> L014[0.14 API assurance]
    LA11Y["LAB-A11Y-01: release unallocated"]
  end

  L010 -. ECO-01 .-> O17
  B11 -. ECO-02 .-> O17
  B12 -. controlled state .-> LA11Y
  K16 -. qualified producer .-> L011
  K161 -. conditional qualified producer .-> L0111
  B12 -. controlled state .-> L012
  B13 -. ECO-04 .-> L013
  K125 -. partial-refresh capability .-> L063
  K15 -. ECO-05 .-> L014
```

The dashed edges are capability relationships, not npm dependencies. If a future explicit decision moves an unimplemented reservation, retain the stable milestone ID and preserve the prior mapping in the change ledger rather than rewriting history.

### 7.8 Planned certification bundle sequence

Use stable bundle/profile IDs independent of package version:

- `ECO01-SOFTWARE-CORE-V1`: first generic executable-evidence certification.
- `ECO02-FRONTEND-DIAGNOSTICS-V1`: core + Observer diagnostics/state evidence.
- `ECO03-WEB-ASSURANCE-V1`: selected accessibility/security assurance.
- `ECO04-PERFORMANCE-V1`: local comparable performance evidence and policy.
- `ECO05-FULLSTACK-CONTRACT-V1`: static impact + API/schema/migration/client verification.
- `ECO06-<DOMAIN>-V1`: separate bundles per later assurance domain rather than one oversized omnibus bundle.

A bundle is created as `proposed` at milestone start, becomes `candidate` when exact package artifacts and fixtures are locked, and becomes `certified` only after the profile matrix passes.

## 8. Cross-repository milestone dependency graph

ECO-00 — contract and roadmap freeze
  -> ECO-01 — common executable evidence + lifecycle integration
       -> ECO-02 — browser diagnostics and controlled state
       -> ECO-03 — scoped accessibility and web security
       -> ECO-04 — performance contracts and browser matrices
       -> ECO-06 — supply-chain, test quality, operational evidence

Kit 1.12.5 -> Lab 0.6.3 — real affected-neighborhood partial-refresh treatment
Kit 1.13 -> Kit 1.14 -> KIT-API-01
                         + ECO-01 -> ECO-05 — full-stack contract assurance

These arrows indicate actual prerequisite capabilities. Unrelated research, visual workflow completion, and native tool maintenance can continue independently.

### 8.1 ECO-00: contract/planning freeze
- Deliver central plan, contract registry, minimal schema/fixture set, command-surface inventory, compatibility lock format, and preserved roadmap mapping.
- No production code or package bump is required merely to write interface documents.
- Define positive and negative fixtures before producer/consumer implementation.
- Exit: each contract has one owner, each consumer has explicit requirements, versions have no collisions, and all hard dependencies form an acyclic graph.

### 8.2 ECO-01: first end-to-end evidence milestone

Current disposition (2026-12-31): the Lab and Orchestrator foundational releases exist, and Lab documents prospective functional/native acceptance with installed Windows CLI/API and full-stack fixture evidence. That scoped evidence is not the current four-product certification. Orchestrator 1.7.0 does not include the Lab adapter or execution assurance. Determine the remaining producer/consumer requirements against exact current artifacts before allocating a successor version. The original ECO-00 proof tuple remains historical; any new tuple needs independent qualification.
- Producer work: LAB-EVIDENCE-01 / Lab 0.10.0, plus bounded adapters over existing Kit/Observer artifacts.
- Consumer work: ORC-EVIDENCE-01 / Orchestrator 1.7.0, following the published 1.5.0 semantic-continuity contract and published 1.6.0 telemetry substrate.
- Kit and Observer production changes are not required unless adapter tests demonstrate genuinely missing provenance that cannot be honestly represented as unknown.
- ECO-00 baseline proof tuple: Kit 1.12.4 + Observer 0.10.0 + Lab 0.10.0 candidate + Orchestrator 1.7.0 candidate. This is a future test target, NOT certified compatibility. If upstreams advance before execution, preserve this tuple as the ECO-00 baseline and certify any newer tuple separately rather than silently changing the lock.
- Fixture: one small local full-stack app plus a small CLI project, frozen source and deterministic data. Use the CLI to prove that no browser is required for ordinary software verification.
- Exit: final eligibility passes only with current required native evidence. A deliberately failed project test prevents completion even when visual evidence passes. No core retrieval-engine rewrite.

### 8.3 ECO-02: runtime diagnostics/state
- OBS-DIAG-01 depends on the frozen envelope/diagnostic contract and safe capture policy, not on the entire Lab roadmap.
- OBS-STATE-01 depends on a separately reviewed ephemeral test-state contract. Independent sessions must reproduce and verify their state.
- Existing native visual verdicts remain backward-compatible. Diagnostic enforcement is explicit, scoped, and opt-in until selected by a new assurance plan.
- Contract readers must be ready before a new mandatory payload is advertised; use compatibility fixtures, not guessed version ranges.
- Exit: unexpected page/request failures are captured and handled; expected negative HTTP responses are not blanket failures; secrets are redacted; missing observation windows/state evidence prevent stronger claims.

### 8.4 ECO-03: accessibility/security
- LAB-A11Y-01 depends on evidence and safe controlled targets; it does not require Observer performance or cross-browser support.
- LAB-WEBSEC-01 depends on evidence, safe local application state, explicit authorization, and declared security policies; not on Kit API graph completeness.
- Browser-backed checks run in a dedicated assurance context without tutorial overlays, video timing effects, or reuse of a dirty prior session.
- Exit: seeded accessibility/security violations are detected; missing mandatory tools or unproven auth state cannot become a pass; untested controls and manual checks remain explicit.

### 8.5 ECO-04: performance/browser support
- Observer capture contract freezes before either the producer or Lab evaluator is implemented.
- LAB-PERF-01 consumes only explicitly compatible evidence and metric definitions. Pure budget evaluation belongs in one canonical owner; Observer's existing geometry/reference evaluators remain independent.
- Cross-browser support is an extension axis, not a universal prerequisite. Single-browser performance may ship first.
- Exit: repeated comparable samples distinguish a genuine regression from unsupported/incomparable/noisy measurement. A different engine, data state, instrumentation mode, or metric definition cannot silently share a baseline.

### 8.6 ECO-05: full-stack contract graph
- Kit 1.14 supplies framework facts; Kit 1.15 adds supported associations and change evidence.
- LAB-API-01 uses explicit API/schema contracts and real project tests. Static graph enrichment is optional for execution, required only when the workflow promises source-impact mapping.
- Orchestrator consumes requirement/evidence references through its common interface rather than becoming an API scanner.
- Exit: a representative field change is traced across supported source layers and its API/database/client tests run against the same candidate. Unsupported dynamic edges remain unresolved.

### 8.7 ECO-06: broader software assurance
- Supply chain and test quality depend on common evidence and native tool adapters, not on all browser work.
- Operational evidence uses actual instrumentation/configuration artifacts; static presence is not proof of correct runtime behavior.
- These remain profile-selected. A Python CLI does not require browser performance checks; a no-database project does not need migration evidence.


### 8.8 Detailed implementation batches

The following batch structure is the recommended starting plan when each milestone begins. The version-start planner must still inspect the then-current source and may split batches further, but it should not collapse the contract and integration gates.

#### ECO-00 completed work — contract and roadmap freeze

**ECO-00.1 — inventory and reconciliation: complete**
- Re-resolved all four current branches, package versions, releases, roadmaps, and documented ownership boundaries.
- Reconciled the published Orchestrator 1.5.0, Lab 0.6.0, Observer 0.10.0, and Kit 1.12.4 baseline.
- Identified and removed the stale Lab 0.6.0 / LAB-EVIDENCE-01 collision.

**ECO-00.2 — contract registry foundation: complete**
- Added the contract registry and the six minimal v1 reference-layer schemas.
- Added positive and negative JSON fixtures.
- Preserved native contract ownership; the common layer references rather than copies native evidence.

**ECO-00.3 — compatibility and certification specification: complete**
- Frozen states are supported, tested, certified, and active.
- Bundle identity and supersession rules are defined.
- The ECO-00 baseline bundle is explicitly supported-only, not tested/certified/active.

**ECO-00.4 — roadmap adoption: complete**
- Kit reserves 1.15.0/1.16.0 without changing 1.13.0/1.14.0.
- Orchestrator 1.6.0 is now published; 1.7.0 remains reserved as the next ORC-EVIDENCE-01 milestone.
- Lab preserves 0.6.0-0.9.2 and adds new assurance milestones at 0.10.0-0.17.0.
- Observer adopts Milestones/versions 0.11.0-0.14.0 through its Project Description, Project Milestones, Roadmap, and Current State authority chain.

**ECO-00 gate:** no existing roadmap scope was removed or silently reassigned; the shared contracts introduce no mandatory circular dependency.

#### ECO-01 batches — executable verification evidence

**Lab Batch 1 — verification model and safe adapter boundary**
- Add pure types/validation for verification plans/records and imported evidence.
- Reuse existing workspace/path/process safety utilities.
- Freeze allowed execution/import modes and reject arbitrary executable instructions embedded in evidence.

**Lab Batch 2 — first native adapters**
- Support a deliberately small set of project verification evidence (for example generic exit-code capture plus structured adapters for selected test/report formats).
- Preserve raw native status and reporter provenance.
- Make unknown test counts unavailable rather than parsing prose heuristically.

**Lab Batch 3 — subject/environment integrity**
- Bind records to source snapshot and execution environment.
- Detect stale/mismatched candidate evidence.
- Add import integrity/digest checks and bounded log references.

**Orchestrator Batch 1 — requirement/evidence persistence**
- Introduce generic evidence requirements and references without changing current context-readiness semantics.
- Ensure run/export persistence preserves the new structured records.

**Orchestrator Batch 2 — canonical eligibility integration**
- Extend the existing integrity/final-eligibility path with an execution/assurance readiness dimension.
- Ensure `prompt`, `mark`, `status`, `check`, judge/correction, and export agree.
- Preserve legacy runs that have no new evidence requirements.

**Orchestrator Batch 3 — machine-readable inspection**
- Add structured status/check projection where needed by integration tests rather than scraping human prose.
- Keep one policy owner; CLI/UI projections consume it.

**Integration Batch — real candidate artifacts**
- Build exact Lab and Orchestrator tarballs.
- Run CLI-only fixture and full-stack fixture.
- Exercise current Kit and Observer native evidence through adapters.
- Prove failing tests block completion even when Observer passes.

#### ECO-02 batches — Observer diagnostics and state

**OBS-DIAG Batch 1:** schema and bounded capture events for page errors, console records, failed requests, and HTTP response facts.

**OBS-DIAG Batch 2:** redaction, caps, observation windows, deduplication, and diagnostics provenance.

**OBS-DIAG Batch 3:** before/after comparison and optional frontend-contract clauses for explicitly selected diagnostic expectations; existing visual PASS meaning remains unchanged unless the caller activates such clauses.

**OBS-STATE Batch 1:** project-supplied setup contract and ephemeral secret boundary.

**OBS-STATE Batch 2:** achieved-state evidence and cleanup/reproducibility checks.

**OBS-STATE Batch 3:** project workflow integration, viewer display, correction-cycle proof, and packed-package/cross-platform acceptance.

#### ECO-03 batches — accessibility and web security

**LAB-A11Y Batch 1:** quality-audit substrate plus normalized accessibility finding/evidence model.

**LAB-A11Y Batch 2:** bounded automated adapter(s), target-state identity, manual-review-required categories, and severity/policy mapping.

**LAB-A11Y Batch 3:** deterministic fixtures with known violations and false-positive controls; report and Orchestrator evidence adapter.

**LAB-WEBSEC Batch 1:** local web-app security profile and explicit authorization/target-state contract.

**LAB-WEBSEC Batch 2:** bounded security checks and supported external/native scanner adapters under existing security-validation ownership.

**LAB-WEBSEC Batch 3:** authenticated/unauthenticated negative fixtures, required-tool unavailable behavior, report integration, and release gate semantics.

#### ECO-04 batches — performance and browser matrix

**Observer performance Batch 1:** measurement contract, environment identity, sample definition, instrumentation overhead notes, comparable/incomparable rules.

**Observer performance Batch 2:** capture implementation with explicit unavailable metrics and bounded raw samples.

**Lab performance Batch 1:** pure evaluation of compatible samples against versioned budgets/regression policies.

**Lab performance Batch 2:** repeated-run/statistical treatment and noisy/inconclusive classification; no false field-conformance claim.

**Browser-matrix Batch 1:** engine abstraction and capability registry.

**Browser-matrix Batch 2:** Firefox/WebKit or whichever bounded engines are explicitly selected after dependency feasibility is confirmed; viewport/device profiles remain independent dimensions.

#### ECO-05 batches — full-stack contract assurance

**Kit Batch 1:** framework-specific route/API/schema/data facts using existing adapter/analyzer architecture.

**Kit Batch 2:** conservative cross-layer associations, unresolved/ambiguous evidence, and graph projection/retrieval through existing command families.

**Kit Batch 3:** contract/change-diff evidence for supported schema/API changes without claiming runtime migration success.

**Lab Batch 1:** API/schema compatibility evaluation over explicit specs/native reports.

**Lab Batch 2:** project-owned migration/test command evidence with disposable database safety and read-back validation.

**Integration Batch:** representative breaking and backward-compatible changes, with UI/client/API/data evidence bound to one candidate.

#### ECO-06 batches — broader assurance

Each domain begins with a demonstrated project need and follows the same shape:

1. native-tool evidence adapter;
2. policy/evaluation owner;
3. negative fixture and unavailable-tool behavior;
4. Orchestrator generic evidence integration without new domain policy duplication;
5. exact-package certification.

Do not start supply-chain, test-quality, observability, and IaC implementations concurrently merely because ECO-06 groups them conceptually.

## 9. Command-surface and implementation parity

Retain existing owners and families:
- Kit: index/search/lookup/slice/source/context/data-model/graph-diff; new facts should flow through supported existing surfaces rather than a second retrieval engine.
- Observer: observe/capture/compare/check/view and library boundaries; shared domain services behind all applicable entry points.
- Lab: existing audit/security/experiment/report families. Quality checks extend the planned quality audit type. A new narrowly scoped verification capture/import family may be justified in Lab 0.6; its final syntax must be frozen with the implementation plan, not presented as an existing command.
- Orchestrator: existing start/prompt/status/mark/check/export/lifecycle; structured evidence selection is persistent and consulted by all readiness-sensitive paths, not a one-off check flag that other commands bypass.

Each feature has a contract sheet listing: command/library entry point, owner, required/optional arguments, output schema, process exit semantics, default effects, error states, paths, cancellation/timeout behavior, and consumer integration. 'Not applicable' entry points must be explicit. A library-only capability must not be advertised as a CLI command.

Source checkout, installed binary, programmatic API, and viewer (where applicable) use the same behavior owner. Packed-package tests exercise consumer cwd/workspace/resource resolution. New schemas/resources required at runtime must be included in the tarball.

## 10. Practical coordination workflow

### 10.1 Start one ecosystem milestone
- Resolve repository identities, active work, and current metadata.
- Freeze specification, capability requirements, and exact upstream input artifacts.
- Create a parent ecosystem tracking item with repository-local implementation items. No cross-repository atomic commit is assumed.
- Keep at most one active contract-changing milestone per shared interface. Independent tests/docs may proceed without changing its frozen meaning.

### 10.2 Use one feature branch per affected repository/version
- Batches are context-sharing implementation stages on that branch, with commit/push after passing authorized batches; not one PR per batch.
- A self-contained prompt contains milestone, target version, contract revision, exact inputs, design-critical interface examples, required tests, prohibitions, output report, and explicit Git authority.
- Do not use a sibling developer checkout accidentally. Cross-repo acceptance consumes exact built tarballs in isolated consumer workspaces.

### 10.3 Implement without release deadlock
- Contract design comes first; producer and consumer code may proceed in parallel against immutable fixtures.
- Consumer tests must include real producer-generated artifacts before release. Handwritten fixtures alone are insufficient.
- Lab may test unreleased candidate tarballs. Upstream publication is not necessary just to begin downstream implementation or testing.
- A producer must not depend at runtime on a consumer's tests. A consumer's next reader must not require a new format for old supported flows.

### 10.4 Freeze the release candidate
- Finish implementation and documentation reconciliation before final packing.
- Record source SHA, package metadata, exact tarball hash, generated schema/catalog hashes, and environment.
- Any source, package, required runtime resource, or policy change creates a new candidate and invalidates affected evidence.
- Do not rebuild different bytes after acceptance and call them the tested package.

### 10.5 Separate publication from activation
- New readers can ship before new producers when old readers would reject the new format.
- Additive producers may ship first only when they remain usable with supported current consumers/defaults; the new combined workflow stays inactive until certified.
- Publish only after explicit authority, verify actual registry/tag/release correspondence, and run installed registry-package smoke checks.
- Certify the exact bundle only after required producer/consumer and integration tests pass. Certification does not grant publication permission and publication does not grant certification.
- Activate the new profile/required behavior last.

### 10.6 Record completion precisely
- Status sequence: proposed -> contract-frozen -> implementation-ready -> candidate-ready -> integration-tested -> released -> certified/activated for the selected bundle.
- A product can be released while a new cross-product profile is still uncertified. Keep those state machines separate.
- Reports include current/ending SHA, produced/consumed contract revisions, tested dependency lock, compatibility findings, native verdicts, unexecuted checks, and exact next unblock action.


### 10.7 Cross-repository integration CI architecture

The integration harness should live primarily in Lab because Lab already owns ecosystem experiments/compatibility evidence, but it must consume exact packaged candidates and remain independent of developer sibling checkouts.

```mermaid
flowchart LR
  KRC[Kit candidate tarball / released package]
  ORC[Orchestrator candidate tarball]
  LAB[Lab candidate tarball]
  OBS[Observer candidate tarball / released package]

  BUILD[Isolated integration workspace]
  FIX[Canonical fixture projects]
  MATRIX[Compatibility matrix runner]
  REP[Sanitized certification report]
  BUNDLE[CompatibilityBundle candidate]

  KRC --> BUILD
  ORC --> BUILD
  LAB --> BUILD
  OBS --> BUILD
  FIX --> BUILD
  BUILD --> MATRIX
  MATRIX --> REP
  REP --> BUNDLE
```

Required properties:

- Each candidate package is produced once for a run and identified by SHA-256.
- The integration workspace has no module resolution path back to sibling source checkouts.
- Fixtures are copied/materialized into disposable workspaces; source fixtures remain immutable.
- Network use is explicit per profile. Offline-capable tests must not accidentally succeed through undeclared downloads.
- Browser binaries/tool prerequisites are resolved and recorded separately from npm package identity.
- The matrix runner records skipped/unavailable combinations rather than manufacturing PASS.
- CI uploads sanitized reports and manifests, not secrets, private source, raw browser profiles, or unbounded logs.

### 10.8 Candidate fixture catalog

Maintain a small, purposeful fixture bank rather than one giant demo app:

- **fixture-cli-basic:** TypeScript or Python CLI with unit tests, lint/build commands, one intentional failing variant, and no browser dependency.
- **fixture-fullstack-basic:** Next.js + API + database-backed path using non-production disposable data, suitable for evidence identity and end-to-end verification.
- **fixture-browser-diagnostics:** deterministic pages for console error, page exception, failed resource, expected 404/401, unexpected 500, and successful controls.
- **fixture-auth-state:** explicit unauthenticated/authenticated states using disposable credentials and deterministic setup/teardown.
- **fixture-accessibility:** selected known violations and compliant controls, with manual-only cases labeled as such.
- **fixture-web-security:** safe deliberately vulnerable local cases designed solely for bounded scanner/check validation.
- **fixture-performance:** deterministic slow/resource-heavy variants and stable controls; not used to claim real-world Web Vitals conformance.
- **fixture-api-migration:** old/new compatible and breaking schema/database variants with migration/read-back tests.

Every fixture has a fixture schema/version, source digest, purpose, supported milestone(s), expected findings, and reset contract. Changing a fixture invalidates certifications that depend on its previous digest unless the bundle explicitly retains the old revision.

### 10.9 Contract fixture strategy

For each cross-tool schema, commit three fixture families:

- `valid/minimal`: smallest valid instance;
- `valid/full`: all supported optional fields/capabilities used by the milestone;
- `invalid/*`: unknown major, missing required field, wrong type, unsafe path, digest mismatch, incompatible subject, unsupported required capability, and other policy-relevant negatives.

Add round-trip/golden tests only for stable deterministic fields. Do not snapshot volatile timestamps, browser timings, absolute temporary paths, or OS-specific formatting unless normalized by contract.

### 10.10 Upstream delay and dependency-change rules

If an upstream milestone slips:

- downstream work that depends only on a frozen contract may continue against fixtures;
- downstream release cannot claim real integration until it consumes a real producer candidate;
- do not create a temporary duplicate producer implementation in the consumer merely to unblock scheduling;
- if the upstream contract itself must change, reopen the contract revision, update fixtures, and invalidate affected candidate evidence;
- if an unrelated upstream feature is delayed, do not block an independent ecosystem milestone just because its package would have a numerically earlier release.

If a repository reaches a proposed reserved version for unrelated reasons before the milestone starts, move the stable milestone ID to the next appropriate free version and update the central mapping; do not rename the milestone or overwrite release history.

### 10.11 Partial rollout and rollback

Treat these as different operations:

- package publication;
- bundle certification;
- profile activation/defaulting.

If one package publishes but certification later fails:

- leave the package published if it is independently valid;
- keep the previous certified bundle active;
- record the new combination as rejected/incomplete;
- issue a corrective package version where needed;
- never alter already-published bytes or silently retag a different commit.

If activation causes a newly discovered integration defect, disable/de-select the affected profile or revert its configuration where possible, not unrelated package history. Then repair and recertify.

### 10.12 Cross-repository branch and issue structure

Recommended tracking hierarchy:

```text
ECO-0X parent milestone
  |- Kit work item(s), if any
  |- Orchestrator work item(s), if any
  |- Lab work item(s), if any
  |- Observer work item(s), if any
  |- integration/certification work item
  `- documentation reconciliation work item
```

Repository branches remain repository-local, for example:

```text
feature/vX.Y.Z-<milestone-slug>
release/vX.Y.Z
```

Do not invent a cross-repository atomic branch. The compatibility bundle, not a mythical shared Git commit, binds the four histories.

## 11. Test and release gates

Producer/consumer contract tests:
- Legacy producer + new consumer.
- New producer + supported current consumer when backward compatibility is claimed.
- New producer + new consumer.
- Minimum supported version for each boundary.
- Unknown schema major, missing required capability, unsupported optional evidence, truncated required evidence, and closed-object additive-field behavior.

Evidence-integrity negative tests:
- Wrong repository, same commit with modified worktree, changed lockfile/config, different running build, stale baseline, missing native payload, digest mismatch, path escape, and conflicting requirement/policy identity.
- Zero exit code with failed/incomparable native result.
- Unsupported reporter with unknown test totals.
- Passing screenshot with failing tests.
- Passing security summary with required scanner skipped.
- Caller-authored PASS without required capture/CI evidence.
- Manual stage mark attempting to bypass required readiness.

Runtime/operational tests:
- Timeout, missing browser/tool, denied external request, unsafe redirect, blocked credential use, cleanup failure, and target mutation detection.
- Separate source immutability from explicitly authorized mutations to disposable runtime/database fixtures. Executing tests is not inherently non-destructive.
- OS coverage for advertised Windows/Linux/macOS support; Node 24 is the local validation baseline and newer Node evidence is separately labeled. Pin browser/tool builds for reproducibility.
- Deterministic projections tested after documented volatile-field normalization; no promise of byte-identical browser timing or screenshots across operating systems.

Release evidence:
- All advertised installed commands/resources work from a clean consumer installation.
- Docs and examples match actual APIs/CLI/options/exit codes.
- Exact candidate suite passes; required unavailable checks block certification rather than counting as passed.
- Positive, negative, and first-time/isolated-run tests pass; no reliance on earlier tests priming browser state.
- Partial publication failure leaves the prior certified bundle active. Do not automatically roll back or unpublish unrelated successful packages.
- Published bytes never change in place. Repair with a new release and recertify affected boundaries.

Use bounded risk-based pairwise coverage plus one real end-to-end target per claimed capability profile. Do not test every historical version combination or claim untested combinations are certified.


### 11.1 Certification profiles

Certification is profile-specific. Initial profiles should be deliberately few:

- `software-change-core`: source identity + selected build/test requirements + Orchestrator lifecycle; no browser required.
- `frontend-change`: core + Observer selected visual/runtime contract evidence.
- `web-assurance`: core + selected accessibility/security requirements and controlled runtime state.
- `performance-change`: frontend/runtime identity + compatible performance samples and policy.
- `fullstack-contract-change`: core + supported static impact evidence + API/schema/migration/client verification.

Profiles may share evidence, but one profile's PASS does not imply another profile's PASS.

### 11.2 Mandatory certification sequence

For a coordinated release train:

1. repository-local unit/integration/security/docs checks pass;
2. exact package candidate is packed and hashed;
3. clean-consumer installed-package acceptance passes;
4. producer/consumer contract matrix passes;
5. canonical fixture end-to-end profile passes;
6. documentation reconciliation passes;
7. package publication happens only with separate authority;
8. published-artifact smoke rechecks exact released identity;
9. bundle certification records published or candidate artifact hashes as appropriate;
10. profile activation/default change occurs only after certification.

### 11.3 Evidence invalidation rules

Re-run affected gates when any of these change:

- source files that participate in the candidate identity;
- lockfile/dependency resolution;
- schema or policy definition;
- fixture source/dataset;
- package contents or generated runtime resource;
- browser/tool version where the evidence is version-sensitive;
- selected requirement plan;
- runtime setup/state contract.

A docs-only change need not invalidate runtime measurements unless documentation itself is part of the release/package gate. The invalidation reason should be explicit, not inferred from timestamps alone.

## 12. Metrics and acceptance interpretation

Do not invent a single ecosystem health score. For coordination, use direct operational counts with defined denominators: required contract tests executed/passed, required evidence missing, detected contract contradictions, source/installed surface mismatches, and certified versus requested boundary pairs. These are project gates, not standardized universal quality measures.

A required identity mismatch, unsupported mandatory contract, missing required evidence, or native failed verdict prevents successful completion. Optional evidence remains visible as optional/unavailable. Policy exceptions require explicit scope, authority, rationale, and expiry; they cannot turn forged or missing execution into observed evidence.

For domain metrics, store definition and policy versions separately, with original units, provenance, sample count, applicability, and collection method. Source definitions must be cited in Lab METRICS.md. WCAG/ASVS/OpenTelemetry/Web Vitals are references for relevant domains, not a mandate to replace the four-program architecture with a standards taxonomy.


### 12.1 Coordination metrics

Track operational coordination quality without collapsing it into a score:

- required producer/consumer boundary pairs;
- tested boundary pairs;
- certified boundary pairs;
- missing mandatory evidence count;
- unsupported mandatory capability count;
- contract contradiction count;
- stale/wrong-subject evidence count;
- integration regressions caught before publication versus after publication;
- candidate rebuild count after freeze;
- required checks unavailable count;
- number of profiles using each contract revision;
- number of active deprecated-contract consumers.

For each ratio, define the denominator explicitly. A zero count is meaningful only when the underlying check was actually applicable and executed.

### 12.2 No universal ecosystem score

Do not publish an overall `ecosystemScore`, `readinessScore`, or weighted grade that hides the reason a requirement failed. Keep native evidence, per-requirement decisions, and profile eligibility inspectable.

## 13. Where the durable plan belongs

Central rationale, ordering, ownership, and version-remap record:
- my-dev-kit/docs/ECOSYSTEM_COORDINATED_ROADMAP.md

Existing operational composition authority, updated by pointer and new validated workflows:
- my-dev-kit/docs/ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md

Machine-readable coordination and shared interface-only assets:
- my-dev-kit/docs/ecosystem/milestones.json
- my-dev-kit/contracts/ecosystem/contract-registry.json
- my-dev-kit/contracts/ecosystem/v1/*.schema.json
- my-dev-kit/docs/ecosystem/bundles/<bundle-id>.json

Repository-specific normative feature scopes:
- Each repository's docs/ROADMAP.md.
- Its existing CONTRACTS/ARTIFACTS/GRAPH_SCHEMA/COMMANDS/ARCHITECTURE/WORKFLOWS/SECURITY/METRICS owners, as applicable.
- Existing documentation preservation manifests/checks must be extended as required.


### 13.1 Documentation authority and synchronization

This coordinated roadmap owns **cross-repository sequencing, dependency logic, contract governance, and adopted version reservations**. It does not replace repository-local roadmap ownership.

When a future coordinated milestone or reservation is explicitly changed or adopted:

- update each affected repository's `ROADMAP.md` with that repository's normative scope and target version;
- update `CONTRACTS.md`/`ARTIFACTS.md`/`GRAPH_SCHEMA.md` only when that repository actually owns or consumes a contract there;
- update `COMMANDS.md` only for implemented public syntax, never planned syntax;
- update `ARCHITECTURE.md` for implemented ownership and flows;
- update `WORKFLOWS.md` for executable workflows after implementation;
- update `SECURITY.md` for actual trust-boundary changes;
- update Lab `METRICS.md` for actual metric definitions and cite authoritative sources there;
- update current-state docs only from verified implementation/publication evidence;
- update documentation-preservation manifests additively where structural checks need the new version/domain.

Never copy this whole document into all four repositories. Sibling repos should link to the central roadmap and keep only their normative local plan.

### 13.2 Adopted repository file layout

Central coordination in `my-dev-kit`:

```text
docs/ECOSYSTEM_COORDINATED_ROADMAP.md
docs/ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md
contracts/ecosystem/contract-registry.json
contracts/ecosystem/v1/*.schema.json
docs/ecosystem/milestones.json
docs/ecosystem/bundles/*.json
```

ECO-00 now creates the machine-readable coordination assets listed above: the contract registry, v1 reference schemas and fixtures, milestone registry, and the non-certified ECO-00 baseline bundle. These files are repository-level coordination assets; they are not part of the @dailephd/my-dev-kit runtime contract unless a later version explicitly adopts them.

### 13.3 Documentation-preservation rule for roadmap adoption

A future coordinated change may recommend moving an unimplemented reservation. ECO-00 does not grant blanket authority for later moves. Any move still requires an explicit decision recorded under the affected repository's documentation-preservation policy.

When a reservation is moved, preserve:

- old version heading/reference or a clear relocation record;
- new version assignment;
- stable milestone ID;
- original purpose/features/acceptance criteria;
- reason for rescheduling;
- dependencies changed by the move.

Implementation batches, code-shaped designs and exact per-version file ownership:
- Repository-local docs/plans/<milestone-id>-<version>.md where a plans convention exists; otherwise the established local planning/report convention.
- Milestone IDs and central references link these plans; do not duplicate the entire ecosystem roadmap four times.

Canonical compatibility test implementation and sanitized reports:
- Lab's existing tests/fixtures/ecosystem structure and docs/reports/ convention, extended deliberately.
- Raw logs, screenshots, credentials, tarballs, and private source remain out of Git. Committed manifests contain references/hashes and sanitized result summaries.

ECO-00 adoption is a documentation/contract-only repository change. It changes no runtime package version, dependency, command, native artifact schema, release, tag, or publication state.

## 14. Immediate next work

ECO-00 is complete as a contract/roadmap freeze. The shared v1 contracts are reference and compatibility contracts only; they do not replace native artifacts.

The next coordinated assignment is ECO-01 remaining-integration planning, followed by implementation and certification. The released foundations are Orchestrator 1.7.0 and Lab 0.10.0 (with later Lab releases available). Do not restart the historical foundational batches or infer interoperability from their release status.

1. Authenticate exact candidate or released artifacts, current source, supported producer contracts, native evidence formats and existing certification records. Reconcile the original ECO-01 responsibilities with the implementations actually present in Lab and Orchestrator. Keep Kit/Observer version and adapter compatibility explicit.
2. Freeze the smallest remaining producer/consumer contract and responsibility/acceptance matrix for Lab executable-assurance intake and the existing Orchestrator integrity/final-eligibility path. Determine whether new implementation and a successor version are needed; no new version number is adopted here. Reuse current evidence and lifecycle owners; no new runner or duplicate assurance policy.
3. Implement only demonstrated gaps, preserving legacy unactivated runs and static/runtime evidence distinctions. Required failed, stale, mismatched or missing executable evidence must not become final eligibility, even if visual evidence passes. Verify positive, negative and unavailable-evidence controls.
4. Qualify exact installed producer/consumer artifacts on one CLI and one full-stack fixture and the required environment cells. Record native outcomes, subject identities, artifact hashes, supported capabilities and compatibility decisions in the proposed ECO01-SOFTWARE-CORE-V1 bundle; certify or activate only after the applicable gates pass.
5. Reconcile affected local documentation and the central registry from actual results. Preserve all historical receipts and unresolved audit outcomes.

Kit 1.17.0 is independent repository-local frontend retrieval work and may proceed alongside ECO-01 with separate ownership and resource admission. Observer 0.11.0 and later coordinated assurance milestones retain their adopted dependencies; independent preparation does not establish ECO-01 completion. KIT-OPS-01 and LAB-A11Y-01 remain unallocated, and no later feature reservation is changed here.

The working rule remains: freeze the contract; build against exact evidence; test the exact combination; activate only a certified capability. Matching package version numbers are unnecessary.


### 14.1 Definition of done for ECO-00

ECO-00 is complete only when:

- current versions/branches/roadmaps have been reverified;
- central contract registry semantics are agreed;
- minimal contract fixture files exist and validate;
- no existing roadmap feature was removed or silently reassigned;
- adopted version reservations have no known collision;
- producer/consumer ownership is unambiguous;
- first certification profiles and canonical fixtures are defined;
- compatibility and release sequencing rules are documented;
- the per-repository ECO-00 adoption/change ledger is recorded;
- documentation preservation checks pass for every repository actually edited.

### 14.2 Definition of done for later ecosystem milestones

A milestone is not complete merely because all repository-local implementations merged. It requires:

- all mandatory producer and consumer implementations released or identified as exact candidate artifacts according to the milestone plan;
- real cross-tool artifact exchange tested;
- positive and negative fixtures passing;
- the selected certification profile passing;
- compatibility bundle written with exact hashes/versions;
- prior certified bundle retained or explicitly superseded;
- documentation reconciled in all affected repositories;
- no unresolved required unavailable check;
- user/publication authority handled separately from implementation completion.

### 14.3 First implementation after this document

This subsection preserves the original ECO-00 adoption-time work sequence, not a live queue of unfinished tasks. Consult the individual repository roadmaps and current-state records for subsequent implementation and release status.

Do **not** start the later assurance domains in parallel merely because their version reservations exist. ORC-TELEMETRY is complete with published Orchestrator 1.6.0. The next cross-ecosystem consumer implementation is ORC-EVIDENCE-01 (Orchestrator 1.7.0), which can build against the frozen ECO-00 reference contracts. Repository-local work such as Kit 1.12.6, Kit 1.13.0, or Lab 0.6.1 may proceed independently. ECO-01 certification must still wait for LAB-EVIDENCE-01 at Lab 0.10.0 and an exact producer/consumer compatibility run.

## 15. Source record

Repository sources read at the commits in section 2:
- Kit: package.json; docs/ROADMAP.md; docs/ECOSYSTEM_DEVELOPMENT_WORKFLOWS.md.
- Orchestrator: docs/CURRENT_STATE.md; docs/ROADMAP.md; docs/CONTRACTS.md; src/runIntegrityGate.ts.
- Lab: docs/CURRENT_STATE.md; docs/ROADMAP.md; docs/COMMANDS.md.
- Observer: docs/CURRENT_STATE.md; docs/ROADMAP.md.

Public reference pages last checked for the original proposal on 2026-09-21; repository/release state was reverified for ECO-00 on 2026-09-25:
- Semantic Versioning 2.0.0: `https://semver.org/`
- Pact consumer/provider compatibility matrix: `https://docs.pact.io/pact_broker/can_i_deploy`
- W3C accessibility evaluation tool limitations: `https://www.w3.org/WAI/test-evaluate/tools/selecting/`
- OWASP ASVS and version-qualified requirement identifiers: `https://owasp.org/projects/asvs`
- Web Vitals and laboratory/field distinction: `https://web.dev/articles/vitals`
- OpenTelemetry scope: `https://opentelemetry.io/docs/what-is-opentelemetry/`

The release reservations, contract designs, ordering, and ownership refinements above are recommendations from this review. They are not claimed to be current repository behavior or requirements imposed by these external standards.
