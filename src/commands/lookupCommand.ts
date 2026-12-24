import { assertAuditBatchOptions, emitAuditBatch } from './emitAuditBatch.js'
import { assertAuditStreamOptions, runAuditStream } from './runAuditStream.js'
import type { SourceAuditEvidenceArtifact } from '../symbol-index/auditEvidenceTypes.js'
import { readAuditBatch, type LookupBatchItem } from '../lookup/readAuditBatch.js'
import { resolveAuditImportDomain, resolveAuditImportDomainFromArtifact } from '../lookup/resolveAuditImportDomain.js'
import type { Command } from 'commander'
import { toForwardSlash } from '../io/pathUtils.js'
import { loadLookupArtifacts } from '../indexing/loadIndexArtifacts.js'
import { lookupNode } from '../lookup/lookupNode.js'
import {
  createSourceAuditFrameReader,
  readFreshSourceAuditFilePage,
  getSourceAuditInventoryPage,
  readSourceAuditEvidence,
} from '../lookup/readSourceAuditEvidence.js'
import { resolveAuditImportTarget, resolveAuditImportTargetFromArtifact } from '../lookup/resolveAuditImportTarget.js'
import { parseInteger } from './parseUtils.js'
import {
  loadFrontendReachabilityArtifact,
  resolveReachabilityMode,
  buildReachabilityLookupResult,
  type ReachabilityLookupResult,
} from '../frontend-reachability/index.js'
import {
  loadAndroidGraphData,
  buildAndroidComponentLookupResult,
  type AndroidComponentLookupResult,
} from '../android/index.js'

interface LookupCommandOptions {
  auditBatchFile?: string
  auditStream?: boolean
  auditImportDomain?: string
  index: string
  node?: string
  route?: string
  storageKey?: string
  ui?: string
  androidComponent?: string
  depth: number
  json?: boolean
  resolveClassification?: boolean
  auditFiles?: boolean
  auditFile?: string
  testModifierProof?: true
  testModifierChainProof?: true
  declarationCompletenessProof?: true
  powershellReferenceOriginProof?: true
  auditImportTarget?: string
  directExternalReferenceProof?: true
  packageReferenceProof?: true
  resourceReferenceProof?: true
  destinationDomainProof?: true
  page?: number
}

export function registerLookupCommand(program: Command): void {
  program
    .command('lookup')
    .description('Look up an indexed graph node.')
    .option('--index <dir>', 'index artifact directory', '.my-dev-kit')
    .option('--node <node-id>', 'node id to look up')
    .option('--route <path>', 'look up a frontend-reachability route fact')
    .option('--storage-key <key>', 'look up a frontend-reachability browser-storage key fact')
    .option('--ui <value>', 'look up a frontend-reachability UI marker fact')
    .option('--android-component <name>', 'look up an Android manifest component (exact FQCN, raw manifest name, or simple name)')
    .option('--depth <n>', 'traversal depth', parseInteger, 1)
    .option(
      '--resolve-classification',
      'resolve the full classification.json entry for --node, when a classification analyzer artifact is present'
    )
    .option('--audit-files', 'page through the recorded source-audit file inventory (requires --json)')
    .option('--audit-file <path>', 'page through recorded source-audit facts for one exact selected path (requires --json)')
    .option('--declaration-completeness-proof', 'request supplemental declaration completeness with --audit-file --json on schema 1.2.0 page zero')
    .option('--powershell-reference-origin-proof', 'request FACTS03-POWERSHELL-REFERENCE-ORIGIN/1.0.0 with --audit-file --json on schema 1.2.0 page zero')
    .option('--test-modifier-proof', 'request supplemental Playwright modifier evidence with --audit-file --json on schema 1.2.0 page zero')
    .option('--test-modifier-chain-proof', 'request supplemental Playwright binding chains with --audit-file --json on schema 1.2.0 page zero')
    .option('--audit-import-domain <fact-id>', 'prove a bounded selected import expression domain (requires --json)')
    .option('--destination-domain-proof', 'request finite destination evidence with --audit-import-domain --json on schema 1.2.0')
    .option('--direct-external-reference-proof', 'request external exclusion evidence with --audit-import-target --json on schema 1.2.0')
    .option('--package-reference-proof', 'request package-reference evidence with --audit-import-target --json on schema 1.2.0')
    .option('--resource-reference-proof', 'request resource-reference evidence with --audit-import-target --json on schema 1.2.0')
    .option('--audit-import-target <fact-id>', 'prove whether one recorded source-audit import fact has an existing target in the selected inventory (requires --json)')
    .option('--audit-stream', 'read finite authenticated lookup frames from stdin (requires --json)')
    .option('--audit-batch-file <path>', 'read 1–32 authenticated audit lookup requests (requires --json)')
    .option('--page <n>', 'zero-based page for --audit-files or --audit-file (default 0)', parseInteger)
    .option('--json', 'print JSON output')
    .action(function (this: Command, options: LookupCommandOptions) {
      const powerShellReferenceOriginProof = options.powershellReferenceOriginProof
      if (powerShellReferenceOriginProof !== undefined) {
        const allowed = new Set(['index', 'auditFile', 'page', 'json', 'powershellReferenceOriginProof'])
        if (options.auditFile === undefined || !options.json || (options.page ?? 0) !== 0 ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_POWERSHELL_REFERENCE_ORIGIN_PROOF_SELECTOR: --powershell-reference-origin-proof requires a separate --audit-file --json request on page zero.')
        }
      }
      if (options.destinationDomainProof && (!options.auditImportDomain || !options.json)) {
        throw new Error('INVALID_DESTINATION_DOMAIN_PROOF_SELECTOR: --destination-domain-proof requires --audit-import-domain and --json.')
      }
      if (options.resourceReferenceProof) {
        const allowed = new Set(['index', 'auditImportTarget', 'json', 'resourceReferenceProof'])
        if (!options.auditImportTarget || !options.json ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_RESOURCE_REFERENCE_PROOF_SELECTOR: --resource-reference-proof requires --audit-import-target and --json and excludes other lookup options except --index.')
        }
      }
      if (options.packageReferenceProof) {
        const allowed = new Set(['index', 'auditImportTarget', 'json', 'packageReferenceProof'])
        if (!options.auditImportTarget || !options.json ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_PACKAGE_REFERENCE_PROOF_SELECTOR: --package-reference-proof requires --audit-import-target and --json and excludes other lookup options except --index.')
        }
      }
      if (options.directExternalReferenceProof) {
        const allowed = new Set(['index', 'auditImportTarget', 'json', 'directExternalReferenceProof'])
        if (!options.auditImportTarget || !options.json ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('--direct-external-reference-proof requires --audit-import-target and --json.')
        }
      }
      if (options.testModifierChainProof) {
        const allowed = new Set(['index', 'auditFile', 'page', 'json', 'testModifierChainProof'])
        if (options.auditFile === undefined || !options.json || (options.page ?? 0) !== 0 ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_TEST_MODIFIER_CHAIN_PROOF_SELECTOR: --test-modifier-chain-proof requires a separate --audit-file --json request on page zero.')
        }
      }
      if (options.declarationCompletenessProof) {
        const allowed = new Set(['index', 'auditFile', 'page', 'json', 'declarationCompletenessProof'])
        if (options.auditFile === undefined || !options.json || (options.page ?? 0) !== 0 ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_DECLARATION_COMPLETENESS_PROOF_SELECTOR: --declaration-completeness-proof requires --audit-file, --json and page zero and excludes other lookup options except --index.')
        }
      }
      if (options.testModifierProof) {
        const allowed = new Set(['index', 'auditFile', 'page', 'json', 'testModifierProof'])
        if (options.auditFile === undefined || !options.json ||
            Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_TEST_MODIFIER_PROOF_SELECTOR: --test-modifier-proof requires --audit-file and --json and excludes other lookup options except --index and --page.')
        }
      }
      if (options.auditStream) {
        assertAuditStreamOptions(this, options)
        return runAuditStream('lookup', createSourceAuditFrameReader(options.index), () => readLookupAuditItem)
      }
      if (options.auditBatchFile !== undefined) {
        assertAuditBatchOptions(this, options)
        return emitAuditBatch(readAuditBatch(options.index, options.auditBatchFile, 'lookup', readLookupAuditItem))
      }
      if (options.auditImportDomain !== undefined) {
        const allowed = new Set(['index', 'auditImportDomain', 'json', 'destinationDomainProof'])
        if (!options.json || Object.keys(options).some(key => !allowed.has(key) && this.getOptionValueSource(key) === 'cli')) {
          throw new Error('INVALID_IMPORT_DOMAIN_SELECTOR: --audit-import-domain requires --json and excludes other lookup selectors and paging.')
        }
        console.log(JSON.stringify(resolveAuditImportDomain(options.index, options.auditImportDomain, options.destinationDomainProof)))
        return
      }
      const importTargetRequested = options.auditImportTarget !== undefined
      const auditRequested = options.auditFiles === true || options.auditFile !== undefined || importTargetRequested
      if (options.page !== undefined && !auditRequested) {
        throw new Error('--page is valid only with --audit-files or --audit-file.')
      }
      if (auditRequested) {
        if ([options.auditFiles === true, options.auditFile !== undefined, importTargetRequested].filter(Boolean).length > 1) {
          throw new Error('--audit-files, --audit-file and --audit-import-target are mutually exclusive.')
        }
        if (importTargetRequested && options.page !== undefined) {
          throw new Error('--page is valid only with --audit-files or --audit-file.')
        }
        if (
          options.node !== undefined ||
          options.route !== undefined ||
          options.storageKey !== undefined ||
          options.ui !== undefined ||
          options.androidComponent !== undefined ||
          options.resolveClassification === true
        ) {
          throw new Error(
            'The audit selectors (--audit-files, --audit-file, --audit-import-target) cannot be combined with --node, --route, --storage-key, --ui, --android-component or --resolve-classification.'
          )
        }
        if (!options.json) throw new Error('The audit selectors (--audit-files, --audit-file, --audit-import-target) require --json.')
        if (importTargetRequested) {
          // Read-only: derives the proof from the stored, identity-verified artifact and live containment-checked paths.
          console.log(JSON.stringify(resolveAuditImportTarget(options.index, options.auditImportTarget as string,
            options.directExternalReferenceProof, options.packageReferenceProof, options.resourceReferenceProof), null, 2))
          return
        }
        const pageIndex = options.page ?? 0
        if (!options.testModifierProof && (!Number.isInteger(pageIndex) || pageIndex < 0)) {
          throw new Error('--page must be a nonnegative integer.')
        }
        // Read-only: reports the stored, identity-verified artifact. It never indexes, repairs or writes.
        const artifact = readSourceAuditEvidence(options.index)
        if (options.auditFiles === true) {
          console.log(JSON.stringify(getSourceAuditInventoryPage(artifact, pageIndex), null, 2))
          return
        }
        const page = readFreshSourceAuditFilePage(artifact, options.auditFile as string, pageIndex, resolveAuditImportTargetFromArtifact,
          options.testModifierProof, options.declarationCompletenessProof, options.testModifierChainProof, powerShellReferenceOriginProof)
        console.log(JSON.stringify(page, null, 2))
        return
      }
      const reachabilityMode = resolveReachabilityMode(options)
      if (reachabilityMode) {
        if (options.node !== undefined) {
          throw new Error(
            'The reachability flags (--route, --storage-key, --ui) cannot be combined with --node.'
          )
        }
        const artifact = loadFrontendReachabilityArtifact(options.index)
        const result = buildReachabilityLookupResult(artifact, reachabilityMode.mode, reachabilityMode.query)
        if (options.json) {
          console.log(JSON.stringify(result, null, 2))
          return
        }
        printReachabilityLookupResult(result)
        return
      }

      if (options.androidComponent !== undefined) {
        if (options.node !== undefined) {
          throw new Error('--android-component cannot be combined with --node.')
        }
        const graphData = loadAndroidGraphData(options.index)
        const result = buildAndroidComponentLookupResult(graphData, options.androidComponent)
        if (options.json) {
          console.log(JSON.stringify(result, null, 2))
          return
        }
        printAndroidComponentLookupResult(result)
        return
      }

      if (!options.node) {
        throw new Error(
          'The lookup command requires --node <node-id> (or --route, --storage-key, --ui, or --android-component).'
        )
      }
      const artifacts = loadLookupArtifacts(options.index)
      const result = lookupNode({
        graph: artifacts.codeGraph,
        indexDir: options.index,
        nodeId: options.node,
        depth: options.depth,
        manifestPath: toForwardSlash(artifacts.resolved.manifestPath),
        codeGraphPath: toForwardSlash(artifacts.resolved.artifactPaths.codeGraph),
        resolveClassification: options.resolveClassification,
        manifest: artifacts.resolved.manifest,
      })
      if (options.json) {
        console.log(JSON.stringify(result, null, 2))
        return
      }
      console.log(`Found ${result.node.kind} node: ${result.node.id}`)
      console.log(`Incoming edges: ${result.incomingEdges.length}`)
      console.log(`Outgoing edges: ${result.outgoingEdges.length}`)
      console.log(`Neighbors within depth ${result.depth}: ${result.neighbors.length}`)
      if (result.classificationRoles?.length) {
        console.log(`Classification: ${result.classificationRoles.map((role) => role.role).join(', ')}`)
      }
      if (result.androidComponentRoles?.length) {
        console.log(`Android roles: ${result.androidComponentRoles.map((role) => `${role.role} (${role.confidence})`).join(', ')}`)
      }
    })
}

function printAndroidComponentLookupResult(result: AndroidComponentLookupResult): void {
  console.log(`Android component lookup: ${result.query}`)
  console.log(`Status: ${result.status}`)
  for (const warning of result.warnings) console.log(`Warning: ${warning}`)
  if (result.status === 'ambiguous') {
    for (const candidate of result.candidates) {
      console.log(`- ${candidate.graphNodeId} (${candidate.matchKind}, ${candidate.kind})`)
    }
    return
  }
  if (result.status === 'found' && result.detail) {
    console.log(`Component: ${result.detail.graphNodeId} (${result.detail.componentKind ?? 'unknown'})`)
    console.log(`Resolved name: ${result.detail.resolvedName ?? 'unresolved'}`)
    console.log(`Source class candidates: ${result.detail.sourceClassCandidates.length}`)
    console.log(`Intent filters: ${result.detail.intentFilterIds.length}`)
    console.log(`Permission edges: ${result.detail.permissionEdges.length}`)
  }
}

function printReachabilityLookupResult(result: ReachabilityLookupResult): void {
  console.log(`Reachability lookup (${result.mode}): ${result.query}`)
  console.log(`Status: ${result.status}`)
  if (result.status !== 'found') {
    for (const warning of result.warnings) console.log(`Warning: ${warning}`)
    return
  }
  console.log(`Facts: ${result.summary.factCount}, related edges: ${result.summary.edgeCount}`)
  for (const fact of result.facts) {
    console.log(`- ${fact.id} (${fact.confidence})`)
  }
}

function readLookupAuditItem(artifact: SourceAuditEvidenceArtifact, item: LookupBatchItem): unknown {
  switch (item.selector) {
    case 'audit-files': return getSourceAuditInventoryPage(artifact, item.page ?? 0)
    case 'audit-file': return readFreshSourceAuditFilePage(artifact, item.path, item.page ?? 0, resolveAuditImportTargetFromArtifact,
      item.testModifierProof, item.declarationCompletenessProof, item.testModifierChainProof, item.powerShellReferenceOriginProof)
    case 'audit-import-target': return resolveAuditImportTargetFromArtifact(artifact, item.factId, item.directExternalReferenceProof,
      item.packageReferenceProof, item.resourceReferenceProof)
    case 'audit-import-domain': return resolveAuditImportDomainFromArtifact(artifact, item.factId, undefined, item.destinationDomainProof)
  }
}
