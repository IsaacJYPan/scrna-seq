// Checkpoint-backed analyses that publish result tables or metadata summaries.

const { validateDegFindMarkersParams, allocateDegResultStorageKey } = require('../degFindMarkers');
const {
  validateEnrichmentGseaParams,
  allocateEnrichmentGseaResultStorageKey,
} = require('../enrichmentGsea');
const {
  validateCellChatInferenceParams,
  allocateCellChatInferenceResultStorageKey,
  MAX_CELLCHAT_RESULT_ROWS,
} = require('../cellChatInference');
const { CONTRAST_RECIPES, validateExploratoryAnalysisParams } = require('../exploratoryAnalysis');
const {
  validateConditionComparisonParams,
  allocateConditionComparisonResultStorageKey,
} = require('../conditionComparison');
const {
  codedHandlerError,
  publicationIndeterminateError,
  SAFE_HANDLER_DOMAIN_MESSAGES,
} = require('./jobErrors');
const { removeRetryOrphanOutput, discardUnrecordedProjectOutput } = require('./completionRecovery');
const {
  sanitizeDegSummary, sanitizeDegResultInfo, sanitizeEnrichmentSummary, sanitizeEnrichmentResultInfo,
  sanitizeConditionComparisonSummary, conditionDesignBody,
  sanitizeCellChatSummary, sanitizeCellChatResultInfo,
} = require('../rWorkerBridge');
const { isCompleteCellChatSummary } = require('../rBridge/summaries');
const { R_BRIDGE_OPERATIONS } = require('../rBridge/operations');
const DEG_OPERATION = R_BRIDGE_OPERATIONS['r.deg.find_markers.v1'];
const ENRICHMENT_OPERATION = R_BRIDGE_OPERATIONS['r.enrichment.gsea.v1'];
const CONDITION_OPERATION = R_BRIDGE_OPERATIONS['r.condition.pseudobulk_de.v1'];
const CELLCHAT_OPERATION = R_BRIDGE_OPERATIONS['r.cellchat.infer.v1'];

const UNSUPPORTED_CONDITION_MODEL_MESSAGE =
  'Only the sample batch can be added to a comparison model for now. Other covariates and blocking factors are not supported yet.';
function unsupportedConditionModel(contrast) {
  const covariates = Array.isArray(contrast.covariates) ? contrast.covariates : [];
  return Boolean(contrast.blockingFactor) || covariates.some((name) => name !== 'batch');
}

async function hydrateIsolatedAnalysisObject(ctx, objectId) {
  const stateKey = ctx.deriveRObjectStateKey(ctx.job.ownerUserId, `${objectId}-job-${ctx.job.id}`);
  // A verified completion receipt proves the downstream scientific operation
  // already finished against this exact job/object binding. Recovery publishes
  // that immutable output through the handler's normal atomic DB path and must
  // never contact R or rebuild transient state a second time.
  if (ctx.recoveringCompletionReceipt === true) return stateKey;
  if (typeof ctx.getHydrationCheckpoint !== 'function') {
    throw codedHandlerError(
      'NO_CHECKPOINT_ARTIFACT',
      'This analysis requires a durable checkpoint.'
    );
  }
  const checkpoint = await ctx.getHydrationCheckpoint();
  if (
    !checkpoint ||
    checkpoint.analysisObjectId !== objectId ||
    typeof checkpoint.checkpointArtifactId !== 'string'
  ) {
    throw codedHandlerError(
      'NO_CHECKPOINT_ARTIFACT',
      'This analysis requires a durable checkpoint.'
    );
  }
  const hydrated = await ctx.runRBridgeOperation({
    job: ctx.job,
    operation: 'r.checkpoint.hydrate.v1',
    actor: { userId: ctx.job.ownerUserId, projectId: ctx.job.projectId || null },
    objectContext: { objectId, stateKey },
    checkpoint,
    claimContext: { workerId: ctx.workerId },
    logger: ctx.logger,
    callR: ctx.callR,
  });
  if (!hydrated || !hydrated.loaded || hydrated.loaded.loaded !== true) {
    throw codedHandlerError(
      'R_CHECKPOINT_LOAD_FAILED',
      'Private compute could not hydrate the checkpoint.'
    );
  }
  return stateKey;
}

async function degFindMarkersHandler(ctx) {
  await ctx.heartbeat();
  await ctx.log({
    level: 'info',
    message: 'deg.find_markers.v1 handler: validating ownership + parameters before any R contact.',
  });

  const job = ctx.job;
  const objectId = job.analysisObjectId;

  // 1. The job MUST reference an input analysis object. Fail safely BEFORE any R.
  if (typeof objectId !== 'string' || objectId === '') {
    throw codedHandlerError(
      'R_OBJECT_CONTEXT_REQUIRED',
      'DEG job is missing its input analysis object.'
    );
  }

  // 2. CENTRAL GATE: only the live-R object owner (the job creator) may run DEG.
  //    The worker-only resolver binds ownership and exact scope to this valid claim;
  //    a 404-style message avoids another user's object existence disclosure.
  if (
    typeof ctx.getOwnedAnalysisObject !== 'function' ||
    (job.executionTarget !== 'slurm' && typeof ctx.deriveRObjectStateKey !== 'function')
  ) {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }
  const ownedObject = await ctx.getOwnedAnalysisObject();
  if (!ownedObject || ownedObject.id !== objectId) {
    throw codedHandlerError('R_OBJECT_NOT_FOUND', 'Analysis object not found.');
  }

  // 3. Validate and resolve parameters before checkpoint hydration or scientific R contact.
  const { params, defaultsApplied } = validateDegFindMarkersParams(job.parameters);

  if (job.executionTarget === 'slurm') return degFindMarkersOnSlurm(ctx, { objectId, params, defaultsApplied });

  // 4. Derive a job-scoped R state key server-side and hydrate the exact trusted checkpoint.
  const stateKey = await hydrateIsolatedAnalysisObject(ctx, objectId);
  if (typeof stateKey !== 'string' || stateKey === '') {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }

  // 5. Server-allocate the internal result storage key (no client input; relative,
  //    traversal-free; the R backend confines it to project storage). Never logged/exposed.
  const resultStorageKey = allocateDegResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);

  await ctx.log({
    level: 'info',
    message:
      'deg.find_markers.v1 handler: parameters valid; running allowlisted DEG over private checkpoint-backed job state (no new object/edge).',
  });

  // 6. Run the allowlisted DEG bridge op. Object context + params body are all server-
  //    derived; the bridge ignores raw job input for routing/storage key.
  let descriptor;
  try {
    descriptor = await ctx.runRBridgeOperation({
      job,
      operation: 'r.deg.find_markers.v1',
      actor: { userId: job.ownerUserId, projectId: job.projectId || null },
      objectContext: { objectId, stateKey },
      deg: { params, resultStorageKey },
      input: job.parameters, // passed for completeness; the bridge IGNORES it for routing.
      claimContext: { workerId: ctx.workerId },
      logger: ctx.logger,
      callR: ctx.callR,
    });
  } catch (err) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    throw err;
  }

  return recordDegFindMarkersResult(ctx, { objectId, params, defaultsApplied, descriptor, resultStorageKey });
}

// Cluster execution: lib/clusterMarkers.R runs on Slurm against the verified
// saved checkpoint, and the marker table is copied back into project storage.
// The summary is sanitized and recorded exactly as for the R service.
async function degFindMarkersOnSlurm(ctx, { objectId, params, defaultsApplied }) {
  const job = ctx.job;
  if (!ctx.slurm || typeof ctx.slurm.runMarkers !== 'function'
      || typeof ctx.resolveStorageWritePath !== 'function' || typeof ctx.getHydrationCheckpoint !== 'function') {
    throw codedHandlerError('SLURM_UNAVAILABLE', 'The Slurm execution target is not configured.');
  }
  const checkpoint = await ctx.getHydrationCheckpoint();
  if (!checkpoint || checkpoint.analysisObjectId !== objectId || typeof checkpoint.internalStorageKey !== 'string') {
    throw codedHandlerError('NO_CHECKPOINT_ARTIFACT', 'This analysis requires a durable checkpoint.');
  }
  const resultStorageKey = allocateDegResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  let descriptor;
  try {
    const { body } = await ctx.slurm.runMarkers({
      jobId: job.id,
      checkpoint,
      provider: ctx.storageProvider,
      params,
      resources: (typeof ctx.getSlurmResources === 'function' && await ctx.getSlurmResources()) || { cpus: 1, memoryMiB: 8192, maxWallSeconds: 1800 },
      markersPath: ctx.resolveStorageWritePath(resultStorageKey),
      heartbeat: () => ctx.heartbeat(),
      log: (entry) => ctx.log(entry),
      isCanceled: () => (typeof ctx.isCanceled === 'function' ? ctx.isCanceled() : false),
    });
    const summary = sanitizeDegSummary(body);
    descriptor = {
      artifactType: DEG_OPERATION.artifactType,
      name: DEG_OPERATION.artifactName,
      description: DEG_OPERATION.artifactDescription,
      result: sanitizeDegResultInfo(body),
      metadata: {
        operation: 'r.deg.find_markers.v1', kind: 'deg_summary', scientific_output: true, downloadable: false,
        ranAt: new Date().toISOString(), objectId, executionTarget: 'slurm', summary,
      },
    };
  } catch (err) {
    await ctx.log({ level: 'error', message: `deg.find_markers.v1 handler: Slurm execution failed (${err.code || 'ERROR'}).` });
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    throw err;
  }
  return recordDegFindMarkersResult(ctx, { objectId, params, defaultsApplied, descriptor, resultStorageKey });
}

async function recordDegFindMarkersResult(ctx, { objectId, params, defaultsApplied, descriptor, resultStorageKey }) {
  // 7. The full marker table MUST have been written (with integrity) for success. If not,
  //    fail BEFORE creating any DB artifact — so a missing/failed write leaves nothing behind.
  const result = descriptor.result || {};
  if (
    result.saved !== true ||
    typeof result.checksumSha256 !== 'string' ||
    result.checksumSha256 === ''
  ) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey);
    throw codedHandlerError(
      'DEG_RESULT_WRITE_FAILED',
      'DEG run did not produce a durable marker table.'
    );
  }

  // 8. Record BOTH artifacts in ONE atomic, claim/lease-guarded transaction: the
  //    local_internal full-table artifact (server-allocated key + checksum/size, key stripped
  //    from public reads) and the metadata-only summary artifact (resolved params + bounded
  //    summary). NO result analysis object and NO lineage edge are created.
  let completion;
  try {
    completion = await ctx.completeDegFindMarkersResult({
      markersArtifact: {
        artifactType: 'deg_markers',
        name: 'DEG marker table',
        description:
          'Durable internal full DEG marker table. Controlled authenticated export only.',
        storageKind: 'local_internal',
        mimeType: 'text/csv',
        internalStorageKey: resultStorageKey,
        checksumSha256: result.checksumSha256,
        sizeBytes: result.sizeBytes != null ? result.sizeBytes : 0,
        metadata: {
          operation: 'r.deg.find_markers.v1',
          scientific_output: true,
          downloadable: false,
          resolvedParams: params,
          defaultsApplied,
          nRows: result.nRows != null ? result.nRows : null,
        },
      },
      summaryArtifact: {
        artifactType: descriptor.artifactType, // 'deg_summary'
        name: descriptor.name,
        description: descriptor.description,
        storageKind: 'metadata_only',
        metadata: {
          ...descriptor.metadata,
          kind: 'deg_summary',
          scientific_output: true,
          downloadable: false,
          resolvedParams: params,
          defaultsApplied,
        },
      },
    });
  } catch (err) {
    throw publicationIndeterminateError(err);
  }

  const markersArtifact = completion.markersArtifact;
  const summaryArtifact = completion.summaryArtifact;

  await ctx.log({
    level: 'info',
    message: `deg.find_markers.v1 handler: recorded marker table ${markersArtifact.id} + summary ${summaryArtifact.id} (object ${objectId} not mutated; no new object/edge).`,
  });

  // No result analysis object / checkpoint / lineage edge: DEG is an output-producing analysis.
  return {
    result: {
      ok: true,
      handled: 'deg.find_markers.v1',
      operation: 'r.deg.find_markers.v1',
      markersArtifactId: markersArtifact.id,
      summaryArtifactId: summaryArtifact.id,
    },
  };
}

async function enrichmentGseaHandler(ctx) {
  await ctx.heartbeat();
  await ctx.log({
    level: 'info',
    message:
      'enrichment.gsea.v1 handler: validating ownership and parameters before any R contact.',
  });

  const job = ctx.job;
  const objectId = job.analysisObjectId;
  if (typeof objectId !== 'string' || objectId === '') {
    throw codedHandlerError(
      'R_OBJECT_CONTEXT_REQUIRED',
      'Pathway-enrichment job is missing its input analysis object.'
    );
  }
  const onSlurm = job.executionTarget === 'slurm';
  if (
    typeof ctx.getOwnedAnalysisObject !== 'function' ||
    (!onSlurm && typeof ctx.deriveRObjectStateKey !== 'function')
  ) {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }
  // The cluster's R installation is checked by the run itself; the local
  // capability probe only describes this server's R.
  if (!onSlurm && ctx.runtimeCapabilities?.pathwayEnrichment !== true) {
    throw codedHandlerError(
      'ENRICHMENT_PACKAGES_UNAVAILABLE',
      SAFE_HANDLER_DOMAIN_MESSAGES.ENRICHMENT_PACKAGES_UNAVAILABLE
    );
  }
  const ownedObject = await ctx.getOwnedAnalysisObject();
  if (!ownedObject || ownedObject.id !== objectId) {
    throw codedHandlerError('R_OBJECT_NOT_FOUND', 'Analysis object not found.');
  }
  const { params, defaultsApplied } = validateEnrichmentGseaParams(job.parameters);
  if (onSlurm) {
    const { descriptor, resultStorageKey } = await enrichmentGseaOnSlurm(ctx, { objectId, params });
    return recordEnrichmentGseaResult(ctx, { params, defaultsApplied, descriptor, resultStorageKey });
  }
  const stateKey = await hydrateIsolatedAnalysisObject(ctx, objectId);
  if (typeof stateKey !== 'string' || stateKey === '') {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }

  const resultStorageKey = allocateEnrichmentGseaResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  await ctx.log({
    level: 'info',
    message:
      'enrichment.gsea.v1 handler: running the allowlisted cluster-versus-rest ranked GO analysis.',
  });

  let descriptor;
  try {
    descriptor = await ctx.runRBridgeOperation({
      job,
      operation: 'r.enrichment.gsea.v1',
      actor: { userId: job.ownerUserId, projectId: job.projectId || null },
      objectContext: { objectId, stateKey },
      enrichment: { params, resultStorageKey },
      input: job.parameters,
      claimContext: { workerId: ctx.workerId },
      logger: ctx.logger,
      callR: ctx.callR,
    });
  } catch (err) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    throw err;
  }
  return recordEnrichmentGseaResult(ctx, { params, defaultsApplied, descriptor, resultStorageKey });
}

// Pathway enrichment on the Slurm target: runs from the saved checkpoint with
// the same lib/enrichmentGsea.R, and its summary passes the same sanitizer as
// the R service's answer.
async function enrichmentGseaOnSlurm(ctx, { objectId, params }) {
  const job = ctx.job;
  if (!ctx.slurm || typeof ctx.slurm.runTableAnalysis !== 'function'
      || typeof ctx.resolveStorageWritePath !== 'function' || typeof ctx.getHydrationCheckpoint !== 'function') {
    throw codedHandlerError('SLURM_UNAVAILABLE', 'The Slurm execution target is not configured.');
  }
  const checkpoint = await ctx.getHydrationCheckpoint();
  if (!checkpoint || checkpoint.analysisObjectId !== objectId || typeof checkpoint.internalStorageKey !== 'string') {
    throw codedHandlerError('NO_CHECKPOINT_ARTIFACT', 'This analysis requires a durable checkpoint.');
  }
  const resultStorageKey = allocateEnrichmentGseaResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  try {
    const { body } = await ctx.slurm.runTableAnalysis({
      kind: 'enrichment',
      jobId: job.id,
      checkpoint,
      provider: ctx.storageProvider,
      params,
      resources: (typeof ctx.getSlurmResources === 'function' && await ctx.getSlurmResources()) || { cpus: 1, memoryMiB: 8192, maxWallSeconds: 3600 },
      tablePath: ctx.resolveStorageWritePath(resultStorageKey),
      heartbeat: () => ctx.heartbeat(),
      log: (entry) => ctx.log(entry),
      isCanceled: () => (typeof ctx.isCanceled === 'function' ? ctx.isCanceled() : false),
    });
    const summary = sanitizeEnrichmentSummary(body);
    return {
      resultStorageKey,
      descriptor: {
        artifactType: ENRICHMENT_OPERATION.artifactType,
        name: ENRICHMENT_OPERATION.artifactName,
        description: ENRICHMENT_OPERATION.artifactDescription,
        result: sanitizeEnrichmentResultInfo(body),
        metadata: {
          operation: 'r.enrichment.gsea.v1', kind: 'enrichment_summary', scientific_output: true, downloadable: false,
          ranAt: new Date().toISOString(), objectId, executionTarget: 'slurm', summary,
        },
      },
    };
  } catch (err) {
    await ctx.log({ level: 'error', message: `enrichment.gsea.v1 handler: Slurm execution failed (${err.code || 'ERROR'}).` });
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    throw err;
  }
}

async function recordEnrichmentGseaResult(ctx, { params, defaultsApplied, descriptor, resultStorageKey }) {
  const result = descriptor.result || {};
  if (
    result.saved !== true ||
    typeof result.checksumSha256 !== 'string' ||
    result.checksumSha256 === '' ||
    !Number.isInteger(result.sizeBytes) ||
    result.sizeBytes < 0 ||
    result.sizeBytes > 50 * 1024 * 1024 ||
    !Number.isInteger(result.nRows) ||
    result.nRows < 0 ||
    result.nRows > 100000
  ) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey);
    throw codedHandlerError(
      'ENRICHMENT_RESULT_WRITE_FAILED',
      'Pathway enrichment did not produce a valid durable result table.'
    );
  }

  let completion;
  try {
    completion = await ctx.completeEnrichmentGseaResult({
      resultsArtifact: {
        artifactType: 'enrichment_results',
        name: 'Ranked pathway-enrichment table',
        description: 'Private full cluster-versus-rest GO Biological Process enrichment table.',
        storageKind: 'local_internal',
        mimeType: 'text/csv',
        internalStorageKey: resultStorageKey,
        checksumSha256: result.checksumSha256,
        sizeBytes: result.sizeBytes,
        metadata: {
          operation: 'r.enrichment.gsea.v1',
          scientific_output: true,
          downloadable: false,
          resolvedParams: params,
          defaultsApplied,
          nRows: result.nRows,
        },
      },
      summaryArtifact: {
        artifactType: descriptor.artifactType,
        name: descriptor.name,
        description: descriptor.description,
        storageKind: 'metadata_only',
        metadata: {
          ...descriptor.metadata,
          kind: 'enrichment_summary',
          scientific_output: true,
          downloadable: false,
          resolvedParams: params,
          defaultsApplied,
        },
      },
    });
  } catch (err) {
    throw publicationIndeterminateError(err);
  }

  await ctx.log({
    level: 'info',
    message: `enrichment.gsea.v1 handler: recorded result ${completion.resultsArtifact.id} and summary ${completion.summaryArtifact.id}.`,
  });
  return {
    result: {
      ok: true,
      handled: 'enrichment.gsea.v1',
      operation: 'r.enrichment.gsea.v1',
      resultsArtifactId: completion.resultsArtifact.id,
      summaryArtifactId: completion.summaryArtifact.id,
    },
  };
}

async function cellChatInferenceHandler(ctx) {
  await ctx.heartbeat();
  await ctx.log({
    level: 'info',
    message:
      'cellchat.infer.v1 handler: validating ownership and fixed single-context parameters before any R contact.',
  });

  const job = ctx.job;
  const objectId = job.analysisObjectId;
  if (typeof objectId !== 'string' || objectId === '') {
    throw codedHandlerError(
      'R_OBJECT_CONTEXT_REQUIRED',
      'Cell-communication job is missing its input analysis object.'
    );
  }
  const onSlurm = job.executionTarget === 'slurm';
  if (
    typeof ctx.getOwnedAnalysisObject !== 'function' ||
    (!onSlurm && typeof ctx.deriveRObjectStateKey !== 'function') ||
    typeof ctx.completeCellChatInferenceResult !== 'function'
  ) {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }
  const ownedObject = await ctx.getOwnedAnalysisObject();
  if (!ownedObject || ownedObject.id !== objectId) {
    throw codedHandlerError('R_OBJECT_NOT_FOUND', 'Analysis object not found.');
  }
  const { params, defaultsApplied } = validateCellChatInferenceParams(job.parameters);
  if (onSlurm) {
    const { descriptor, resultStorageKey } = await cellChatInferenceOnSlurm(ctx, { objectId, params });
    return recordCellChatInferenceResult(ctx, { params, defaultsApplied, descriptor, resultStorageKey });
  }
  const stateKey = await hydrateIsolatedAnalysisObject(ctx, objectId);
  if (typeof stateKey !== 'string' || stateKey === '') {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }

  const resultStorageKey = allocateCellChatInferenceResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  await ctx.log({
    level: 'info',
    message:
      'cellchat.infer.v1 handler: running the allowlisted CellChat candidate-inference workflow.',
  });

  let descriptor;
  try {
    descriptor = await ctx.runRBridgeOperation({
      job,
      operation: 'r.cellchat.infer.v1',
      actor: { userId: job.ownerUserId, projectId: job.projectId || null },
      objectContext: { objectId, stateKey },
      cellChat: { params, resultStorageKey },
      input: job.parameters,
      claimContext: { workerId: ctx.workerId },
      logger: ctx.logger,
      callR: ctx.callR,
    });
  } catch (err) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    throw err;
  }
  return recordCellChatInferenceResult(ctx, { params, defaultsApplied, descriptor, resultStorageKey });
}

// CellChat on the Slurm target: runs from the saved checkpoint with the same
// lib/cellChatInference.R, and its summary passes the same sanitizer and
// completeness check as the R service's answer.
async function cellChatInferenceOnSlurm(ctx, { objectId, params }) {
  const job = ctx.job;
  if (!ctx.slurm || typeof ctx.slurm.runTableAnalysis !== 'function'
      || typeof ctx.resolveStorageWritePath !== 'function' || typeof ctx.getHydrationCheckpoint !== 'function') {
    throw codedHandlerError('SLURM_UNAVAILABLE', 'The Slurm execution target is not configured.');
  }
  const checkpoint = await ctx.getHydrationCheckpoint();
  if (!checkpoint || checkpoint.analysisObjectId !== objectId || typeof checkpoint.internalStorageKey !== 'string') {
    throw codedHandlerError('NO_CHECKPOINT_ARTIFACT', 'This analysis requires a durable checkpoint.');
  }
  const resultStorageKey = allocateCellChatInferenceResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  await ctx.log({ level: 'info', message: 'cellchat.infer.v1 handler: submitting the CellChat workflow to the Slurm cluster.' });
  try {
    const { body } = await ctx.slurm.runTableAnalysis({
      kind: 'cellchat',
      jobId: job.id,
      checkpoint,
      provider: ctx.storageProvider,
      params,
      resources: (typeof ctx.getSlurmResources === 'function' && await ctx.getSlurmResources()) || { cpus: 1, memoryMiB: 8192, maxWallSeconds: 3600 },
      tablePath: ctx.resolveStorageWritePath(resultStorageKey),
      heartbeat: () => ctx.heartbeat(),
      log: (entry) => ctx.log(entry),
      isCanceled: () => (typeof ctx.isCanceled === 'function' ? ctx.isCanceled() : false),
    });
    const summary = sanitizeCellChatSummary(body);
    if (!isCompleteCellChatSummary(summary)) {
      throw codedHandlerError('CELLCHAT_RESULT_WRITE_FAILED', 'Cell-communication inference did not produce a valid durable result table.');
    }
    return {
      resultStorageKey,
      descriptor: {
        artifactType: CELLCHAT_OPERATION.artifactType,
        name: CELLCHAT_OPERATION.artifactName,
        description: CELLCHAT_OPERATION.artifactDescription,
        result: sanitizeCellChatResultInfo(body),
        metadata: {
          operation: 'r.cellchat.infer.v1', kind: 'cellchat_summary', scientific_output: true, downloadable: false,
          ranAt: new Date().toISOString(), objectId, executionTarget: 'slurm', summary,
        },
      },
    };
  } catch (err) {
    await ctx.log({ level: 'error', message: `cellchat.infer.v1 handler: Slurm execution failed (${err.code || 'ERROR'}).` });
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    throw err;
  }
}

async function recordCellChatInferenceResult(ctx, { params, defaultsApplied, descriptor, resultStorageKey }) {
  const result = descriptor.result || {};
  if (
    descriptor.artifactType !== 'cellchat_summary' ||
    result.saved !== true ||
    typeof result.checksumSha256 !== 'string' ||
    result.checksumSha256 === '' ||
    !Number.isInteger(result.sizeBytes) ||
    result.sizeBytes < 0 ||
    result.sizeBytes > 50 * 1024 * 1024 ||
    !Number.isInteger(result.nRows) ||
    result.nRows < 0 ||
    result.nRows > MAX_CELLCHAT_RESULT_ROWS
  ) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey);
    throw codedHandlerError(
      'CELLCHAT_RESULT_WRITE_FAILED',
      'Cell-communication inference did not produce a valid durable result table.'
    );
  }

  let completion;
  try {
    completion = await ctx.completeCellChatInferenceResult({
      resultsArtifact: {
        artifactType: 'cellchat_results',
        name: 'Cell-cell communication candidate table',
        description:
          'Private full CellChat ligand-receptor signaling candidate table for one selected biological context.',
        storageKind: 'local_internal',
        mimeType: 'text/csv',
        internalStorageKey: resultStorageKey,
        checksumSha256: result.checksumSha256,
        sizeBytes: result.sizeBytes,
        metadata: {
          operation: 'r.cellchat.infer.v1',
          scientific_output: true,
          downloadable: false,
          resolvedParams: params,
          defaultsApplied,
          nRows: result.nRows,
        },
      },
      summaryArtifact: {
        artifactType: descriptor.artifactType,
        name: descriptor.name,
        description: descriptor.description,
        storageKind: 'metadata_only',
        metadata: {
          ...descriptor.metadata,
          kind: 'cellchat_summary',
          scientific_output: true,
          downloadable: false,
          resolvedParams: params,
          defaultsApplied,
        },
      },
    });
  } catch (err) {
    throw publicationIndeterminateError(err);
  }

  await ctx.log({
    level: 'info',
    message: `cellchat.infer.v1 handler: recorded candidate table ${completion.resultsArtifact.id} and summary ${completion.summaryArtifact.id}.`,
  });
  return {
    result: {
      ok: true,
      handled: 'cellchat.infer.v1',
      operation: 'r.cellchat.infer.v1',
      resultsArtifactId: completion.resultsArtifact.id,
      summaryArtifactId: completion.summaryArtifact.id,
    },
  };
}

async function exploratoryAnalysisHandler(ctx) {
  await ctx.heartbeat();
  await ctx.log({
    level: 'info',
    message:
      'explore.summarize.v1 handler: validating a reviewed aggregate recipe and hydrating a private checkpoint.',
  });
  const job = ctx.job;
  const objectId = job.analysisObjectId;
  if (typeof objectId !== 'string' || objectId === '') {
    throw codedHandlerError(
      'R_OBJECT_CONTEXT_REQUIRED',
      'Exploratory analysis is missing its input object.'
    );
  }
  if (
    typeof ctx.getOwnedAnalysisObject !== 'function' ||
    typeof ctx.deriveRObjectStateKey !== 'function'
  ) {
    throw codedHandlerError('R_BRIDGE_MISCONFIGURED', 'R bridge is not configured.');
  }
  const ownedObject = await ctx.getOwnedAnalysisObject();
  if (!ownedObject || ownedObject.id !== objectId) {
    throw codedHandlerError('R_OBJECT_NOT_FOUND', 'Analysis object not found.');
  }
  const { params } = validateExploratoryAnalysisParams(job.parameters);
  // Contrast recipes test a person-registered contrast. Resolve its pinned
  // sample snapshot before R is contacted; cell labels never define the design.
  let design = null;
  if (CONTRAST_RECIPES.includes(params.recipe)) {
    if (typeof ctx.getConditionComparisonInputs !== 'function') {
      throw codedHandlerError('INVALID_CONTRAST', 'Condition-contrast context is incomplete.');
    }
    design = await ctx.getConditionComparisonInputs();
    if (!design || design.analysisObjectId !== objectId || design.contrast.id !== params.contrastId) {
      throw codedHandlerError('INVALID_CONTRAST', 'Condition contrast is invalid.');
    }
    if (unsupportedConditionModel(design.contrast)) {
      throw codedHandlerError('UNSUPPORTED_CONDITION_MODEL', UNSUPPORTED_CONDITION_MODEL_MESSAGE);
    }
  }
  const stateKey = await hydrateIsolatedAnalysisObject(ctx, objectId);
  let descriptor;
  try {
    descriptor = await ctx.runRBridgeOperation({
      job,
      operation: 'r.explore.summarize.v1',
      actor: { userId: job.ownerUserId, projectId: job.projectId || null },
      objectContext: { objectId, stateKey },
      exploration: { params, ...(design ? { design } : {}) },
      claimContext: { workerId: ctx.workerId },
      logger: ctx.logger,
      callR: ctx.callR,
    });
  } catch (error) {
    if (error && ['R_PACKAGE_UNAVAILABLE', 'FEATURES_NOT_FOUND', 'EXPLORATION_TABLE_TOO_LARGE', 'GROUP_COLUMN_INVALID',
      'SPLIT_COLUMN_INVALID', 'METADATA_FIELD_INVALID', 'EXPLORATION_SUMMARY_TOO_LARGE'].includes(error.rCode)) {
      throw codedHandlerError(error.rCode, SAFE_HANDLER_DOMAIN_MESSAGES[error.rCode]);
    }
    throw error;
  }
  if (descriptor.figureBundle) {
    const fs = require('node:fs');
    const crypto = require('node:crypto');
    const key = require('../storage').projectStorageFileKey(job.projectId, 'checkpoints', job.id, 'standard-figure.json');
    const target = ctx.resolveStorageWritePath(key);
    fs.mkdirSync(require('node:path').dirname(target), { recursive: true });
    const bytes = Buffer.from(
      JSON.stringify({
        ...descriptor.figureBundle,
        provenance: { jobId: job.id, inputAnalysisObjectId: objectId, parameters: params },
      })
    );
    const temporary = `${target}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, bytes, { flag: 'wx' });
      fs.renameSync(temporary, target);
      // Inferential results (condition DE, pathways) are a distinct artifact
      // type so they are never mistaken for descriptive exploration.
      const artifact = await ctx.createCheckpointArtifact({
        artifactType: design ? 'study_inference_summary' : 'exploration_summary',
        name: descriptor.name,
        description: descriptor.description,
        storageKind: 'local_internal',
        mimeType: 'application/vnd.cairn.figure+json',
        internalStorageKey: key,
        checksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        sizeBytes: bytes.length,
        metadata: {
          kind: 'standard_figure',
          summary: {
            recipe: params.recipe,
            nCells: descriptor.figureBundle.nCells,
            features: descriptor.figureBundle.features || [],
            missingFeatures: Array.isArray(descriptor.figureBundle.scientificSummary?.missingFeatures)
              ? descriptor.figureBundle.scientificSummary.missingFeatures.filter((g) => typeof g === 'string').slice(0, 12)
              : [],
            investigation: descriptor.figureBundle.scientificSummary || null,
            ...(design ? { contrastId: design.contrast.id, inferential: true } : {}),
          },
          resolvedParams: params,
        },
      });
      return { result: { ok: true, summaryArtifactId: artifact.id } };
    } catch (error) {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        /* retain original error */
      }
      throw error;
    }
  }
  if (design) {
    throw codedHandlerError('R_RESPONSE_INVALID', 'A contrast recipe must return an investigation bundle.');
  }
  const artifact = await ctx.createArtifact({
    artifactType: 'exploration_summary',
    name: descriptor.name,
    description: descriptor.description,
    storageKind: 'metadata_only',
    metadata: {
      ...descriptor.metadata,
      resolvedParams: params,
      downloadable: false,
    },
  });
  await ctx.log({
    level: 'info',
    message: `explore.summarize.v1 handler: recorded aggregate summary ${artifact.id}.`,
  });
  return {
    result: {
      ok: true,
      handled: 'explore.summarize.v1',
      summaryArtifactId: artifact.id,
    },
  };
}

async function conditionComparisonHandler(ctx) {
  await ctx.heartbeat();
  const job = ctx.job;
  if (!job.analysisObjectId || typeof ctx.getConditionComparisonInputs !== 'function') {
    throw codedHandlerError('INVALID_CONTRAST', 'Condition-comparison context is incomplete.');
  }
  const { params } = validateConditionComparisonParams(job.parameters);
  const ownedObject = await ctx.getOwnedAnalysisObject();
  if (!ownedObject || ownedObject.id !== job.analysisObjectId) {
    throw codedHandlerError('R_OBJECT_NOT_FOUND', 'Analysis object not found.');
  }
  // Resolve the contrast snapshot before hydration. Invalid designs cannot make
  // contact with R and all sample mappings come from trusted project rows.
  const design = await ctx.getConditionComparisonInputs();
  if (
    !design ||
    design.analysisObjectId !== job.analysisObjectId ||
    design.contrast.id !== params.contrastId
  ) {
    throw codedHandlerError('INVALID_CONTRAST', 'Condition contrast is invalid.');
  }
  if (unsupportedConditionModel(design.contrast)) {
    throw codedHandlerError('UNSUPPORTED_CONDITION_MODEL', UNSUPPORTED_CONDITION_MODEL_MESSAGE);
  }
  const metadataAbsent = () => codedHandlerError(
    'CONDITION_METADATA_ABSENT',
    `Choose the saved version that contains the "${String(design.contrast.cellTypeColumn || 'cell type')}" column and the sample column; ` +
      'this saved version does not have them. Labels added after it was saved are in the newer saved version.'
  );
  if (job.executionTarget === 'slurm') {
    const { descriptor, resultStorageKey } = await conditionComparisonOnSlurm(ctx, { design, metadataAbsent });
    return recordConditionComparisonResult(ctx, { params, descriptor, resultStorageKey });
  }
  const stateKey = await hydrateIsolatedAnalysisObject(ctx, job.analysisObjectId);
  const resultStorageKey = allocateConditionComparisonResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  await ctx.log({
    level: 'info',
    message:
      'condition.pseudobulk_de.v1 handler: running replicate-aware edgeR pseudobulk over a private checkpoint.',
  });
  let descriptor;
  try {
    descriptor = await ctx.runRBridgeOperation({
      job,
      operation: 'r.condition.pseudobulk_de.v1',
      actor: { userId: job.ownerUserId, projectId: job.projectId },
      objectContext: { objectId: job.analysisObjectId, stateKey },
      conditionComparison: { design, resultStorageKey },
      claimContext: { workerId: ctx.workerId },
      logger: ctx.logger,
      callR: ctx.callR,
    });
  } catch (error) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, error);
    if (error && error.rStatus === 400 && error.rCode === 'CONDITION_METADATA_ABSENT') throw metadataAbsent();
    throw error;
  }
  return recordConditionComparisonResult(ctx, { params, descriptor, resultStorageKey });
}

// The replicate-aware comparison on the Slurm target: the same
// lib/conditionComparison.R runs on the saved checkpoint with the design the
// server resolved, and its summary passes the same sanitizer as the R service's.
async function conditionComparisonOnSlurm(ctx, { design, metadataAbsent }) {
  const job = ctx.job;
  if (!ctx.slurm || typeof ctx.slurm.runTableAnalysis !== 'function'
      || typeof ctx.resolveStorageWritePath !== 'function' || typeof ctx.getHydrationCheckpoint !== 'function') {
    throw codedHandlerError('SLURM_UNAVAILABLE', 'The Slurm execution target is not configured.');
  }
  const checkpoint = await ctx.getHydrationCheckpoint();
  if (!checkpoint || checkpoint.analysisObjectId !== job.analysisObjectId || typeof checkpoint.internalStorageKey !== 'string') {
    throw codedHandlerError('NO_CHECKPOINT_ARTIFACT', 'This analysis requires a durable checkpoint.');
  }
  const resultStorageKey = allocateConditionComparisonResultStorageKey(job.projectId, job.id);
  await removeRetryOrphanOutput(ctx, resultStorageKey);
  try {
    const { body } = await ctx.slurm.runTableAnalysis({
      kind: 'condition',
      jobId: job.id,
      checkpoint,
      provider: ctx.storageProvider,
      params: conditionDesignBody(design),
      resources: (typeof ctx.getSlurmResources === 'function' && await ctx.getSlurmResources()) || { cpus: 1, memoryMiB: 8192, maxWallSeconds: 3600 },
      tablePath: ctx.resolveStorageWritePath(resultStorageKey),
      heartbeat: () => ctx.heartbeat(),
      log: (entry) => ctx.log(entry),
      isCanceled: () => (typeof ctx.isCanceled === 'function' ? ctx.isCanceled() : false),
    });
    const summary = sanitizeConditionComparisonSummary(body);
    return {
      resultStorageKey,
      descriptor: {
        name: CONDITION_OPERATION.artifactName,
        description: CONDITION_OPERATION.artifactDescription,
        result: sanitizeEnrichmentResultInfo(body),
        metadata: {
          operation: 'r.condition.pseudobulk_de.v1', kind: 'condition_de_summary', scientific_output: true, downloadable: false,
          ranAt: new Date().toISOString(), objectId: job.analysisObjectId, executionTarget: 'slurm', summary,
        },
      },
    };
  } catch (err) {
    await ctx.log({ level: 'error', message: `condition.pseudobulk_de.v1 handler: Slurm execution failed (${err.code || 'ERROR'}).` });
    await discardUnrecordedProjectOutput(ctx, resultStorageKey, err);
    if (err && err.code === 'CONDITION_METADATA_ABSENT') throw metadataAbsent();
    throw err;
  }
}

async function recordConditionComparisonResult(ctx, { params, descriptor, resultStorageKey }) {
  const result = descriptor.result || {};
  if (
    result.saved !== true ||
    !result.checksumSha256 ||
    !Number.isInteger(result.nRows) ||
    result.nRows < 0 ||
    result.nRows > 500000
  ) {
    await discardUnrecordedProjectOutput(ctx, resultStorageKey);
    throw codedHandlerError(
      'CONDITION_COMPARISON_WRITE_FAILED',
      'Condition comparison did not produce a durable result.'
    );
  }
  let completion;
  try {
    completion = await ctx.completeConditionComparisonResult({
      resultsArtifact: {
        artifactType: 'condition_de_results',
        name: 'Pseudobulk condition DE table',
        description: 'Private replicate-aware edgeR pseudobulk differential-expression table.',
        storageKind: 'local_internal',
        mimeType: 'text/csv',
        internalStorageKey: resultStorageKey,
        checksumSha256: result.checksumSha256,
        sizeBytes: result.sizeBytes,
        metadata: {
          operation: 'r.condition.pseudobulk_de.v1',
          contrastId: params.contrastId,
          nRows: result.nRows,
        },
      },
      summaryArtifact: {
        artifactType: 'condition_de_summary',
        name: descriptor.name,
        description: descriptor.description,
        storageKind: 'metadata_only',
        metadata: { ...descriptor.metadata, contrastId: params.contrastId, downloadable: false },
      },
    });
  } catch (error) {
    throw publicationIndeterminateError(error);
  }
  return {
    result: {
      ok: true,
      handled: 'condition.pseudobulk_de.v1',
      resultsArtifactId: completion.resultsArtifact.id,
      summaryArtifactId: completion.summaryArtifact.id,
    },
  };
}

module.exports = {
  degFindMarkersHandler,
  enrichmentGseaHandler,
  cellChatInferenceHandler,
  exploratoryAnalysisHandler,
  conditionComparisonHandler,
};
