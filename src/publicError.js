import { TARGET_CHANGED_MESSAGE, TARGET_CHECKING_MESSAGE, TARGET_DISCONNECTED_MESSAGE, TARGET_UNCONFIRMED_MESSAGE } from './runtime/executionTarget';
import { SUBMISSION_RECOVERY_MESSAGES } from './executions/submissionRecoveryMessages';

const LIVE_RELOAD_MESSAGE = 'The open analysis is being reloaded. Try again in a moment.';
const DEFAULT_PUBLIC_ERROR = 'We could not complete this request. Please review the settings and try again.';

const UNSAFE_ERROR_DETAIL = /(?:[A-Za-z]:[\\/]|(?:https?|file):\/\/|\/__private_vault__\/|\bvault\/|\bstorage_?(?:uri|key)\b|\b(?:claim_?token|state_?key)\b|\b(?:rscript|plumber|postgres|docker|compose|node_modules)\b|\b(?:traceback|stack trace|execution halted|internal server|exception)\b|\b(?:job|art|ao|proj|br|rev|aud|com)_[A-Za-z0-9_-]+\b|\buser-\d+:obj-)/i;
const ACCOUNT_FORM_MESSAGE = /^(?:(?:New )?Password (?:must|cannot|is required)|Current password (?:is required|must|is incorrect)|Display name must|A valid email is required\.$|An account with this email already exists\.$)/;
const EXPERT_R_OWNER_MESSAGES = new Set([
  'The R script exceeded the per-run output storage limit.',
  'The R script could not be parsed. Check its syntax and line endings.',
  'A requested R package is not included in the approved package profile.',
  'The R script referenced an object or function that is not available.',
  'The R script could not find a selected input file.',
  'The R script stopped with an error. Check input names, columns, and function arguments.',
  'Expert R storage capacity is temporarily unavailable. Try again later.',
]);
const CELLCHAT_OWNER_MESSAGES = new Set([
  'Cell communication is not available on this analysis server: the CellChat R package is not installed. Whoever runs the server can install it.',
  'Cell communication needs clusters or labels. Run clustering first, or choose Current labels.',
  'Cell communication needs between 2 and 32 groups with cells in them.',
  'At least two groups must meet the minimum cell threshold. Lower Minimum cells per group under Advanced options, or choose other groups.',
  'Cell communication needs RNA measurements, and this dataset has none.',
  'Normalize the data first, then try again.',
  'Too few of the known signaling genes were found in this dataset. Check that the species is right.',
  'The analysis could not be set up from this dataset. Check the groups and species.',
]);

// A loaded .rds file that is not a usable Seurat object; the message says how to fix the file.
const LOAD_FILE_MESSAGES = new Set([
  'This file could not be read as an R .rds file. Check that it was saved with saveRDS() and copied completely.',
  'This .rds file does not hold a Seurat object. Save the Seurat object itself with saveRDS() and try again.',
  'Opening .rds files is turned off on this server, because an .rds file can run code when it is opened. Whoever runs the server can turn it on for files they trust.',
]);

// Codes whose server message tells the person where their analyses run and
// what to change; the message names a computer, not internals.
const COMPUTE_PLACEMENT_CODES = new Set(['DATA_ON_OTHER_COMPUTER', 'RUNNER_OFFLINE', 'RUNNER_REQUIRED', 'RUNNER_DISCONNECTED', 'JOB_NOT_MOVABLE']);

function unpackError(value) {
  const raw = String(value?.message || value || '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return String(parsed?.error || raw).trim();
  } catch {
    return raw;
  }
}

// Server errors are a hostile boundary from the perspective of a researcher
// interface. Preserve only short, user-actionable scientific or access messages;
// everything else becomes a stable, non-technical recovery message.
export function publicErrorMessage(value, fallback = DEFAULT_PUBLIC_ERROR) {
  const message = unpackError(value).replace(/\s+/g, ' ').trim();
  if (!message || message.length > 240 || UNSAFE_ERROR_DETAIL.test(message)) return fallback;
  if (message === 'Invalid email or password.') return message;
  if (message === LIVE_RELOAD_MESSAGE) return message;
  if (COMPUTE_PLACEMENT_CODES.has(value?.code)) return message;
  // Removing a dataset that holds data is refused with a plain explanation.
  if (value?.code === 'ANALYSIS_OBJECT_IN_USE') return message;
  // An analysis step R refused before running (a setting out of range, a
  // step that must run first, a size limit); the message says what to change.
  if (value?.code === 'R_REQUEST_REFUSED') return message;
  // Account form validation tells the person which field to change.
  if (ACCOUNT_FORM_MESSAGE.test(message)) return message;

  if (EXPERT_R_OWNER_MESSAGES.has(message)) return message;
  if (CELLCHAT_OWNER_MESSAGES.has(message)) return message;
  if (LOAD_FILE_MESSAGES.has(message)) return message;
  if ([TARGET_CHANGED_MESSAGE, TARGET_CHECKING_MESSAGE, TARGET_DISCONNECTED_MESSAGE, TARGET_UNCONFIRMED_MESSAGE].includes(message)) return message;
  if (Object.values(SUBMISSION_RECOVERY_MESSAGES).includes(message)) return message;

  if (/^(?:R service|Analysis compute) is busy\b/i.test(message)) {
    return 'Analysis compute is busy. Wait a moment and try again.';
  }
  if (/^R request rate limit exceeded\b/i.test(message)) {
    return 'Too many analysis requests were started. Wait a moment and try again.';
  }

  // Method settings the server rejected name the setting and what it accepts.
  if (/^Parameter '[A-Za-z][A-Za-z0-9_]{0,63}' must be (?:one of: [A-Za-z0-9_., -]{1,160}|a boolean|a finite number|an integer|between -?[0-9.e+]+ and -?[0-9.e+]+|[A-Za-z0-9_, ]{0,120}a metadata column name \(letters, digits, _ \. -\))\.$/.test(message)) return message;
  if (/^no (?:cells|features|samples|biological samples)\b/i.test(message)) return message;
  if (/^(?:select|choose|enter|provide|add|set)\b/i.test(message)) return message;
  if (/^(?:at least|exactly) \d+\b/i.test(message)) return message;
  if (/\b(?:last owner|own role|member already|role assignment)\b/i.test(message)) return message;
  if (/\b(?:not authorized|permission|access)\b/i.test(message)) return 'You do not have access to this project action.';
  if (/\b(?:not found|no longer available|missing)\b/i.test(message)) return 'The requested dataset is no longer available.';

  return fallback;
}

// Study and workflow decisions a person can act on: the server writes these
// for the sponsor (which result, which setting, why it cannot be pinned).
const STUDY_DECISION_CODES = new Set([
  'INVALID_INPUT', 'INVALID_PARAMETER', 'UNKNOWN_PARAMETER', 'PROTECTED_PARAMETER', 'INPUT_NOT_APPLICABLE',
  'INPUT_NOT_PINNED', 'INPUT_CHANGED', 'RELEASE_NOT_APPROVED', 'RELEASE_CHANGED', 'STUDY_CLOSED',
  'STUDY_AMENDMENT_REQUIRED', 'SOURCE_NOT_ACCEPTED', 'RESULT_NOT_ACCEPTABLE', 'BASELINE_CHANGED', 'TARGET_UNAVAILABLE',
]);

export function studyDecisionMessage(error, fallback = DEFAULT_PUBLIC_ERROR) {
  const message = unpackError(error).replace(/\s+/g, ' ').trim();
  if (STUDY_DECISION_CODES.has(error?.code) && message && message.length <= 240 && !UNSAFE_ERROR_DETAIL.test(message)) {
    return message;
  }
  return publicErrorMessage(error, fallback);
}

export function isTransientComputeBusy(value) {
  return publicErrorMessage(value) === 'Analysis compute is busy. Wait a moment and try again.';
}

export { DEFAULT_PUBLIC_ERROR };

// Turns an `{ error, code }` response into an Error that keeps its code, so
// publicErrorMessage can still show a message the server meant people to read
// (a computer that is offline, data kept elsewhere) instead of the fallback.
export function responseError(data) {
  const error = new Error(String(data?.error || ''));
  if (data?.code) error.code = data.code;
  if (data?.status) error.status = data.status;
  return error;
}
