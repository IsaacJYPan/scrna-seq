'use strict';

// The manifest validator is shared with the browser; see shared/pipelineManifest.mjs.
const {
  DEFAULT_PIPELINE_ID,
  PARAMETER_TEMPLATE_TYPES,
  RESULT_VIEW_TEMPLATES,
  validatePipelineManifest,
  getDefaultPipelineManifest,
  isBuiltInPipelineId,
} = require('../shared/pipelineManifest.mjs');

module.exports = {
  DEFAULT_PIPELINE_ID,
  PARAMETER_TEMPLATE_TYPES,
  RESULT_VIEW_TEMPLATES,
  validatePipelineManifest,
  getDefaultPipelineManifest,
  isBuiltInPipelineId,
};
