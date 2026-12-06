// Error classification for worker handlers and job recovery. Only marked messages may reach job logs.

const { codedError } = require('../codedError');

const SAFE_HANDLER_DOMAIN_MESSAGES = Object.freeze({
  WORKFLOW_SOURCE_CHANGED: 'Approved analysis source changed. An operator must restart and reapprove before retrying.',
  WORKFLOW_RUNTIME_UNAVAILABLE: 'Analysis runtime attestation is unavailable. Ask the operator to check and restart the runtime.',
  WORKFLOW_RUNTIME_MISMATCH: 'The analysis runtime differs from the approved package or image inventory. Reapproval is required.',
  WORKFLOW_INPUT_CHANGED: 'A pinned study input changed. A new study approval is required.',
  WORKFLOW_DESIGN_CHANGED: 'The pinned condition design changed. A new plan and approval are required.',
  WORKFLOW_TRUST_UNAVAILABLE: 'The approved plan of this agent run could not be checked, so it did not run.',
  WORKFLOW_TRUST_MISSING: 'This agent run has no approved plan, so it did not run.',
  ANALYSIS_OBJECT_NOT_FOUND: 'Analysis object not found.',
  R_UNREACHABLE: 'The analysis server stopped or restarted while this job ran, so it did not finish. Run it again.',
  SLURM_UNAVAILABLE: 'The Slurm target is not configured for this installation.',
  SLURM_SUBMIT_FAILED: 'The cluster did not accept the job. Check the Slurm partition and account settings.',
  SLURM_COMMAND_FAILED: 'A cluster command failed. Check the login node connection and try again.',
  SLURM_JOB_FAILED: 'The Slurm job did not complete. See the job log for its final state and output.',
  SLURM_STATE_UNKNOWN: 'The Slurm job state could not be determined. Check the cluster before retrying.',
  CHECKPOINT_INTEGRITY_FAILED: 'The cluster result did not match its recorded checksum and was discarded.',
  JOB_CANCELED: 'The job was canceled.',
  CELLCHAT_PACKAGES_UNAVAILABLE:
    'Cell communication is not available on this analysis server: the CellChat R package is not installed. Whoever runs the server can install it.',
  CELLCHAT_GROUPING_UNAVAILABLE:
    'Cell communication needs clusters or labels. Run clustering first, or choose Current labels.',
  CELLCHAT_GROUP_COUNT_INVALID:
    'Cell communication needs between 2 and 32 groups with cells in them.',
  CELLCHAT_MIN_GROUP_CELLS:
    'At least two groups must meet the minimum cell threshold. Lower Minimum cells per group under Advanced options, or choose other groups.',
  CELLCHAT_ASSAY_UNAVAILABLE:
    'Cell communication needs RNA measurements, and this dataset has none.',
  CELLCHAT_NORMALIZED_DATA_REQUIRED:
    'Normalize the data first, then try again.',
  CELLCHAT_DATABASE_OVERLAP_LOW:
    'Too few of the known signaling genes were found in this dataset. Check that the species is right.',
  CELLCHAT_NO_ELIGIBLE_INTERACTIONS:
    'None of the known signal and receiver pairs could be tested in this dataset, so there is no result. Check that the species is right.',
  CELLCHAT_INPUT_INVALID:
    'The analysis could not be set up from this dataset. Check the groups and species.',
  SEURAT_QC_FILTER_EMPTY:
    'The QC filter removed almost every cell (fewer than 3 were left). Loosen the QC thresholds or turn off QC filtering, then run again.',
  SEURAT_MT_GENES_MISSING:
    'The maximum mitochondrial percentage filter needs mitochondrial genes (MT- prefix), and none were found. Set it to 100 or turn off QC filtering, then run again.',
  SEURAT_TOO_FEW_CELLS:
    'Too few cells or genes remained to compute the reduction (PCA/UMAP). Loosen the filters or use a larger dataset, then run again.',
  SEURAT_INTEGRATION_PACKAGE_MISSING:
    'Harmony integration needs the harmony R package, which this analysis runtime does not have. Choose Seurat CCA or RPCA, or ask an operator to add harmony.',
  SEURAT_INTEGRATION_DESIGN_INVALID:
    'Sample integration needs a multi-sample LogNormalize analysis whose sample sheet gives every sample a value, with at least two different values, in the column it integrates by. Check the sample sheet or choose another column, then run again.',
  R_PACKAGE_UNAVAILABLE:
    'A package this analysis needs is not installed in the analysis runtime. Ask an operator to update the runtime image; retrying will fail the same way.',
  FEATURES_NOT_FOUND:
    'None of the requested genes are in this dataset. Check the gene symbols (for example CD3E for human, Cd3e for mouse) and try again.',
  GROUP_COLUMN_INVALID:
    'groupBy must name a categorical cell metadata column (seurat_clusters, ident, or a column listed by the overview recipe).',
  SPLIT_COLUMN_INVALID:
    'splitBy must name a cell metadata column with 1-64 values (for example the sample column listed by the overview recipe).',
  METADATA_FIELD_INVALID:
    'metadataField must name a cell metadata column listed by the overview recipe; group_composition needs a categorical one with 1-32 values.',
  EXPLORATION_SUMMARY_TOO_LARGE:
    'The answer would exceed 512 rows (groups x values). Lower maxGroups or use a column with fewer values.',
  EXPLORATION_TABLE_TOO_LARGE:
    'The requested genes across every sample and population make a table larger than this figure allows. Request fewer genes, or merge populations, and run again.',
  SEURAT_PIPELINE_FAILED:
    'The analysis server stopped while running the pipeline. Check the settings and run it again; if it fails again, open Status details.',
  ENRICHMENT_PACKAGES_UNAVAILABLE:
    'Pathway enrichment is unavailable in the current compute profile. Ask an operator to install the approved enrichment package profile.',
});

const R_COMPLETION_PUBLICATION_INDETERMINATE = 'R_COMPLETION_PUBLICATION_INDETERMINATE';

function codedHandlerError(code, message) {
  const err = new Error(message);
  err.code = code;
  Object.defineProperty(err, 'publicSafeHandlerError', {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return err;
}

function safeDiagnosticCode(error) {
  if (!error || typeof error.code !== 'string') return 'UNCLASSIFIED';
  return error.code.replace(/[^A-Z0-9_:-]/gi, '').slice(0, 80) || 'UNCLASSIFIED';
}

function isIndeterminateRExecutionFailure(error) {
  // Once a receipt-backed R request has been marked for dispatch, no response-side
  // failure proves that synchronous R work stopped. This includes oversized or
  // malformed responses and non-200 statuses, not only timeouts/disconnects.
  return (
    !!error &&
    error.rOutcomeDefinite !== true &&
    (error.rSideEffectsPossible === true ||
      error.code === 'R_TIMEOUT' ||
      error.code === 'R_UNREACHABLE' ||
      error.code === R_COMPLETION_PUBLICATION_INDETERMINATE)
  );
}

// A side-effect-possible R failure becomes definite once R's handler is known
// to have returned (rHandlerReturned) and no completion receipt exists: R writes
// the receipt as the last step of a successful run, so nothing can adopt it.
// Returns a copy without the recovery flag, keeping the public code and R codes.
function definiteRFailureFrom(error) {
  const definite = error.publicSafeHandlerError === true
    ? codedHandlerError(error.code, error.message)
    : codedError(error.code, error.message);
  if (error.rStatus !== undefined) definite.rStatus = error.rStatus;
  if (error.rCode !== undefined) definite.rCode = error.rCode;
  definite.rOutcomeDefinite = true;
  return definite;
}

function publicationIndeterminateError(error) {
  if (error && (error.code === 'CLAIM_LOST' || error.code === 'JOB_NOT_FOUND')) return error;
  return codedHandlerError(
    R_COMPLETION_PUBLICATION_INDETERMINATE,
    'Completion publication outcome is indeterminate.'
  );
}

module.exports = {
  SAFE_HANDLER_DOMAIN_MESSAGES,
  R_COMPLETION_PUBLICATION_INDETERMINATE,
  codedHandlerError,
  safeDiagnosticCode,
  isIndeterminateRExecutionFailure,
  definiteRFailureFrom,
  publicationIndeterminateError,
};
