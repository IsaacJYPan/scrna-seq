import { parseWorkflowJSON, validateWorkflowPackage, WORKFLOW_LIMITS } from './workflowPackage.mjs';
import { validateResultSemantics } from './resultSemantics.mjs';
import {
  artifactPortsCompatible, contractDigest, contractError, contractId, contractInteger,
  contractJSON, contractList, contractPortId, contractRecord, contractText, contractUnique,
  validateArtifactPorts, validateEnvironmentReference, validateOperationMethod, validateSourcePath,
  validateVersionReference,
} from './analysisModel.mjs';

export const RECIPE_SCHEMA_VERSION = 2;
export const RECIPE_PARAMETER_TYPES = Object.freeze([
  'integer', 'number', 'boolean', 'choice', 'text', 'multiselect', 'metadata-column',
  'gene', 'condition', 'sample', 'annotation', 'artifact', 'pair-list', 'formula',
]);
const own = (value, key) => Object.hasOwn(value, key);
const encoder = new TextEncoder();

function parameterValue(spec, value, path) {
  const { type, min, max } = spec;
  if (type === 'boolean') {
    if (typeof value !== 'boolean') contractError(path, 'must be true or false.');
  } else if (['integer', 'number'].includes(type)) {
    if (!Number.isFinite(value) || (type === 'integer' && !Number.isSafeInteger(value))
        || (min !== undefined && value < min) || (max !== undefined && value > max)) contractError(path, 'is outside its declared numeric range.');
  } else if (['multiselect', 'pair-list'].includes(type)) {
    contractList(value, path, spec.maxItems ?? 1000);
    if (type === 'pair-list') {
      value.forEach(pair => {
        contractRecord(pair, ['ligand', 'receptor'], path);
        contractText(pair.ligand, `${path}.ligand`);
        contractText(pair.receptor, `${path}.receptor`);
      });
      contractUnique(value.map(pair => JSON.stringify([pair.ligand, pair.receptor])), path);
    } else {
      value.forEach(item => contractText(item, path, spec.maxLength ?? 240));
      contractUnique(value, path);
      if (spec.options && value.some(item => !spec.options.includes(item))) contractError(path, 'contains an unlisted option.');
    }
  } else if (type === 'artifact') {
    if (value !== null) {
      contractRecord(value, ['input'], path);
      contractPortId(value.input, `${path}.input`);
    }
  } else {
    if (typeof value !== 'string' || value.length > (spec.maxLength ?? 2000) || value.includes('\0')) contractError(path, 'must be bounded text.');
    if (spec.options && !spec.options.includes(value)) contractError(path, 'requires a listed option.');
  }
}

function validateParameters(value, inputPorts, path) {
  contractRecord(value, null, path);
  if (Object.keys(value).length > 32) contractError(path, 'exceeds 32 parameters.');
  for (const [key, parameter] of Object.entries(value)) {
    contractPortId(key, `${path}.${key}`);
    const label = `${path}.${key}`;
    contractRecord(parameter, ['type', 'label', 'default', 'min', 'max', 'options', 'maxLength', 'maxItems', 'input', 'empty'], label);
    if (!RECIPE_PARAMETER_TYPES.includes(parameter.type)) contractError(`${label}.type`, 'unsupported parameter type.');
    contractText(parameter.label, `${label}.label`);
    if (!own(parameter, 'default')) contractError(`${label}.default`, 'an explicit default is required.');
    for (const field of ['min', 'max']) {
      if (own(parameter, field) && (!['integer', 'number'].includes(parameter.type)
          || !Number.isFinite(parameter[field]) || (parameter.type === 'integer' && !Number.isSafeInteger(parameter[field])))) contractError(`${label}.${field}`, 'only numeric parameters accept finite bounds.');
    }
    if (parameter.min > parameter.max) contractError(label, 'minimum exceeds maximum.');
    if (own(parameter, 'maxLength')) {
      if (['integer', 'number', 'boolean', 'artifact', 'pair-list'].includes(parameter.type)) contractError(`${label}.maxLength`, 'not supported for this parameter type.');
      contractInteger(parameter.maxLength, `${label}.maxLength`, 1, 10000);
    }
    if (own(parameter, 'maxItems')) {
      if (!['multiselect', 'pair-list'].includes(parameter.type)) contractError(`${label}.maxItems`, 'only list parameters accept item limits.');
      contractInteger(parameter.maxItems, `${label}.maxItems`, 1, 10000);
    }
    if (parameter.type === 'choice' || own(parameter, 'options')) {
      if (!['choice', 'multiselect'].includes(parameter.type)) contractError(`${label}.options`, 'only choice and multiselect parameters accept options.');
      contractList(parameter.options, `${label}.options`, 1000, 1).forEach(option => contractText(option, `${label}.options`));
      contractUnique(parameter.options, `${label}.options`);
    }
    if (['pair-list', 'multiselect'].includes(parameter.type)) {
      if (!['all', 'none', 'error'].includes(parameter.empty)) contractError(`${label}.empty`, 'list parameters must declare whether an empty selection means all, none, or error.');
    } else if (own(parameter, 'empty')) contractError(`${label}.empty`, 'only list parameters accept empty-selection semantics.');
    if (own(parameter, 'input')) {
      contractPortId(parameter.input, `${label}.input`);
      if (!own(inputPorts, parameter.input)) contractError(`${label}.input`, 'references an undeclared operation input.');
    }
    parameterValue(parameter, parameter.default, `${label}.default`);
    if (['pair-list', 'multiselect'].includes(parameter.type) && parameter.empty === 'error' && !parameter.default.length) contractError(`${label}.default`, 'cannot be empty when empty selections are errors.');
    if (parameter.type === 'artifact' && parameter.default !== null && !own(inputPorts, parameter.default.input)) contractError(`${label}.default`, 'references an undeclared operation input.');
  }
  return contractJSON(value, path);
}

export function resolveRecipeParameters(step, values = {}) {
  contractRecord(values, Object.keys(step.parameters), `Step ${step.id} parameters`);
  return Object.fromEntries(Object.entries(step.parameters).map(([key, parameter]) => {
    const value = own(values, key) ? values[key] : parameter.default;
    parameterValue(parameter, value, `Step ${step.id} parameter ${key}`);
    if (['pair-list', 'multiselect'].includes(parameter.type) && parameter.empty === 'error' && value.length === 0) contractError(`Step ${step.id} parameter ${key}`, 'requires a nonempty selection.');
    if (parameter.type === 'artifact' && value !== null && !own(step.inputs, value.input)) contractError(`Step ${step.id} parameter ${key}`, 'references an undeclared operation input.');
    return [key, contractJSON(value, `Parameter ${key}`)];
  }));
}

function validateBinding(value, path) {
  if (!value || !['input', 'step'].includes(value.kind)) contractError(path, 'binding kind must be input or step.');
  contractRecord(value, value.kind === 'input' ? ['kind', 'port'] : ['kind', 'step', 'port'], path);
  contractPortId(value.port, `${path}.port`);
  if (value.kind === 'step') contractPortId(value.step, `${path}.step`);
}

function sourcePort(recipe, byId, binding, path) {
  validateBinding(binding, path);
  if (binding.kind === 'input') {
    if (!own(recipe.inputs, binding.port)) contractError(path, `root input ${binding.port} does not exist.`);
    return recipe.inputs[binding.port];
  }
  const producer = byId.get(binding.step);
  if (!producer || !own(producer.outputs, binding.port)) contractError(path, `output ${binding.step}.${binding.port} does not exist.`);
  return producer.outputs[binding.port];
}

function validateUI(value, outputPorts, path) {
  contractRecord(value, ['label', 'results'], path);
  if (own(value, 'label')) contractText(value.label, `${path}.label`);
  const results = contractList(value.results ?? [], `${path}.results`, 32);
  contractUnique(results, `${path}.results`);
  results.forEach(port => {
    contractPortId(port, `${path}.results`);
    if (!own(outputPorts, port)) contractError(`${path}.results`, `output ${port} does not exist.`);
  });
}

export function validateRecipePackage(input, limits = WORKFLOW_LIMITS) {
  const path = 'Recipe';
  contractRecord(input, ['format', 'schemaVersion', 'id', 'name', 'version', 'description', 'inputs', 'outputs', 'environments', 'files', 'steps', 'tabs', 'package', 'origin'], path);
  if (input.format !== 'cairn-workflow' || input.schemaVersion !== RECIPE_SCHEMA_VERSION) contractError(path, `unsupported schema version ${String(input.schemaVersion)}; expected cairn-workflow version 2.`);
  contractId(input.id, `${path}.id`);
  contractText(input.name, `${path}.name`);
  if (typeof input.version !== 'string' || !/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(input.version)) contractError(`${path}.version`, 'requires major.minor.patch.');
  contractText(input.description, `${path}.description`, 2000);
  validateArtifactPorts(input.inputs, `${path}.inputs`);
  contractRecord(input.environments, null, `${path}.environments`);
  if (Object.keys(input.environments).length > 16) contractError(`${path}.environments`, 'exceeds 16 environments.');
  for (const [id, environment] of Object.entries(input.environments)) {
    contractPortId(id, `${path}.environments.${id}`);
    validateEnvironmentReference(environment, `${path}.environments.${id}`);
  }
  contractRecord(input.files, null, `${path}.files`);
  if (Object.keys(input.files).length > WORKFLOW_LIMITS.files) contractError(`${path}.files`, 'too many package files.');
  for (const [file, source] of Object.entries(input.files)) {
    validateSourcePath(file, `${path}.files.${file}`);
    if (typeof source !== 'string' || !source.trim() || source.includes('\0') || encoder.encode(source).length > WORKFLOW_LIMITS.scriptBytes) contractError(`${path}.files.${file}`, 'requires nonempty text within the 30 KiB package-file limit.');
  }
  const steps = contractList(input.steps, `${path}.steps`, WORKFLOW_LIMITS.steps);
  const filesUsed = new Set();
  for (const [id, environment] of Object.entries(input.environments)) {
    if (environment.lockfile) {
      if (!own(input.files, environment.lockfile)) contractError(`${path}.environments.${id}.lockfile`, 'package file does not exist.');
      filesUsed.add(environment.lockfile);
    }
  }
  steps.forEach(step => {
    const label = `Step ${step?.id ?? '?'}`;
    contractRecord(step, ['id', 'label', 'operation', 'inputs', 'bindings', 'parameters', 'outputs', 'environment', 'ui'], label);
    contractPortId(step.id, `${label}.id`);
    if (step.id === 'input') contractError(`${label}.id`, 'input is reserved for recipe roots.');
    contractText(step.label, `${label}.label`);
    validateOperationMethod(step.operation, `${label}.operation`);
    validateArtifactPorts(step.inputs, `${label}.inputs`);
    validateArtifactPorts(step.outputs, `${label}.outputs`);
    contractRecord(step.bindings, Object.keys(step.inputs), `${label}.bindings`);
    for (const [port, declaration] of Object.entries(step.inputs)) {
      if (!own(step.bindings, port) && !declaration.optional) contractError(`${label}.bindings.${port}`, 'required input is not bound.');
      if (own(step.bindings, port)) validateBinding(step.bindings[port], `${label}.bindings.${port}`);
    }
    validateParameters(step.parameters, step.inputs, `${label}.parameters`);
    if (step.operation.kind === 'human') {
      if (step.environment !== null) contractError(`${label}.environment`, 'human operations have no computational environment.');
    } else {
      contractPortId(step.environment, `${label}.environment`);
      if (!own(input.environments, step.environment)) contractError(`${label}.environment`, 'environment does not exist.');
      if (step.operation.kind === 'r' && input.environments[step.environment].runtime.language !== 'r') contractError(`${label}.environment`, 'R operations require an R environment.');
      for (const file of [step.operation.entry, ...(step.operation.helpers ?? [])]) {
        if (!own(input.files, file)) contractError(`${label}.operation`, `source file ${file} does not exist.`);
        filesUsed.add(file);
      }
    }
    if (own(step, 'ui')) validateUI(step.ui, step.outputs, `${label}.ui`);
  });
  contractUnique(steps.map(step => step.id), `${path}.steps`);
  const byId = new Map(steps.map(step => [step.id, step]));
  const visited = new Set(); const visiting = new Set();
  function visit(step) {
    if (visiting.has(step.id)) contractError(`Step ${step.id}`, 'dependency cycle detected. Rebind an input to a root or an earlier independent operation.');
    if (visited.has(step.id)) return;
    visiting.add(step.id);
    for (const [port, binding] of Object.entries(step.bindings)) {
      const label = `Step ${step.id}.bindings.${port}`;
      if (!artifactPortsCompatible(sourcePort(input, byId, binding, label), step.inputs[port])) contractError(label, 'producer type, format, collection bounds, or optionality does not satisfy the input contract.');
      if (binding.kind === 'step') visit(byId.get(binding.step));
    }
    visiting.delete(step.id); visited.add(step.id);
  }
  steps.forEach(visit);
  contractRecord(input.outputs, null, `${path}.outputs`);
  if (Object.keys(input.outputs).length > 32) contractError(`${path}.outputs`, 'too many exported outputs.');
  for (const [id, output] of Object.entries(input.outputs)) {
    contractPortId(id, `${path}.outputs.${id}`);
    contractRecord(output, ['port', 'from'], `${path}.outputs.${id}`);
    validateArtifactPorts({ [id]: output.port }, `${path}.outputs`);
    if (!artifactPortsCompatible(sourcePort(input, byId, output.from, `${path}.outputs.${id}.from`), output.port)) contractError(`${path}.outputs.${id}`, 'exported output does not match its producer.');
  }
  if (own(input, 'tabs')) {
    const tabs = contractList(input.tabs, `${path}.tabs`, 40);
    contractUnique(tabs.map(tab => tab.id), `${path}.tabs`);
    const presented = [];
    tabs.forEach(tab => {
      contractRecord(tab, ['id', 'label', 'step', 'plots'], `${path}.tabs`);
      contractPortId(tab.id, 'Tab ID'); contractText(tab.label, 'Tab label');
      const tabSteps = [tab.step, ...contractList(tab.plots ?? [], 'Tab plot steps', 8)];
      contractUnique(tabSteps, 'Tab steps');
      tabSteps.forEach(id => { if (!byId.has(id)) contractError('Tab steps', `step ${id} does not exist.`); });
      presented.push(...tabSteps);
    });
    contractUnique(presented, 'Presented steps');
  }
  if (own(input, 'package')) {
    contractRecord(input.package, ['license', 'authors', 'permissions'], `${path}.package`);
    contractText(input.package.license, `${path}.package.license`);
    contractList(input.package.authors, `${path}.package.authors`, 20, 1).forEach(author => contractText(author, 'Package author'));
    const permissions = contractList(input.package.permissions, `${path}.package.permissions`, 16);
    contractUnique(permissions, 'Package permissions');
    if (permissions.some(permission => !['read-inputs', 'write-outputs', 'package-retrieval'].includes(permission))) contractError('Package permissions', 'unsupported permission; arbitrary filesystem or network access is not implied by a valid recipe.');
  }
  if (own(input, 'origin')) validateVersionReference(input.origin, `${path}.origin`);
  for (const file of Object.keys(input.files)) {
    if (!filesUsed.has(file)) contractError(`${path}.files.${file}`, 'unused source/helper/lock file.');
  }
  const result = contractJSON(input, path, limits.bytes);
  contractJSON({ ...result, files: {} }, 'Recipe metadata', limits.metadataBytes);
  return result;
}

const legacyTypes = Object.freeze({ rds: 'object', table: 'table', metrics: 'metrics', scatter: 'coordinates', figure: 'figure' });
const legacyFormats = Object.freeze({
  rds: 'org.r-project.rds', table: 'org.cairn.table', metrics: 'org.cairn.metrics',
  scatter: 'org.cairn.scatter', figure: 'org.cairn.figure',
});
function legacyPort(spec) {
  return { type: legacyTypes[spec.type], cardinality: 'one', format: { id: legacyFormats[spec.type], version: '1',
    ...(own(spec, 'semantics') ? { metadata: { 'org.cairn.result:semantics': validateResultSemantics(spec.semantics, spec.type) } } : {}) }, ...(spec.label ? { label: spec.label } : {}) };
}

export function adaptWorkflowV1(input) {
  const workflow = validateWorkflowPackage(input);
  return validateRecipePackage({
    format: workflow.format, schemaVersion: RECIPE_SCHEMA_VERSION,
    id: workflow.id, name: workflow.name, version: workflow.version, description: workflow.description,
    inputs: { analysis: legacyPort({ type: 'rds', label: 'Saved analysis' }) }, outputs: {},
    environments: { legacy: { profileId: workflow.runtime.profileId, runtime: { language: 'r' } } },
    files: workflow.files, tabs: workflow.tabs,
    steps: workflow.steps.map(step => ({
      id: step.id, label: step.label,
      operation: { kind: 'r', entry: step.entry, helpers: [], state: 'isolated' }, environment: 'legacy',
      inputs: Object.fromEntries(Object.entries(step.inputs).map(([port, spec]) => [port, legacyPort(spec)])),
      bindings: Object.fromEntries(Object.entries(step.inputs).map(([port, spec]) => {
        const [producer, output] = spec.from.split('.');
        return [port, producer === 'input' ? { kind: 'input', port: output } : { kind: 'step', step: producer, port: output }];
      })),
      parameters: Object.fromEntries(step.parameters.map(({ key, ...spec }) => [key, spec])),
      outputs: Object.fromEntries(Object.entries(step.outputs).map(([port, spec]) => [port, legacyPort(spec)])),
      ui: { label: step.label, results: Object.keys(step.outputs) },
    })),
  }, { bytes: WORKFLOW_LIMITS.bytes + 4 * WORKFLOW_LIMITS.metadataBytes, metadataBytes: 4 * WORKFLOW_LIMITS.metadataBytes });
}

export function normalizeRecipePackage(input) {
  if (input?.format !== 'cairn-workflow' || ![1, RECIPE_SCHEMA_VERSION].includes(input.schemaVersion)) contractError('Recipe', `unsupported schema version ${String(input?.schemaVersion)}; supported versions are 1 and 2.`);
  return input.schemaVersion === 1 ? adaptWorkflowV1(input) : validateRecipePackage(input);
}
export function parseRecipePackage(source) { return normalizeRecipePackage(parseWorkflowJSON(source)); }

export function inspectRecipePackage(source, capabilities = {}) {
  const input = typeof source === 'string' ? parseWorkflowJSON(source) : source;
  const recipe = normalizeRecipePackage(input);
  const original = input.schemaVersion === 1 ? validateWorkflowPackage(input) : recipe;
  return { package: original, recipe, sourceSchemaVersion: input.schemaVersion, execution: assessValidatedRecipe(recipe, input.schemaVersion, capabilities) };
}

const legacyParameterTypes = Object.freeze(['integer', 'number', 'boolean', 'choice', 'text']);
const legacyTypeOf = Object.fromEntries(Object.entries(legacyTypes).map(([legacy, type]) => [type, legacy]));

// The installed worker runs the v1 shape. A v2 recipe whose steps are isolated
// R scripts over single legacy artifacts is lowered onto it: helper files are
// placed ahead of the step's own script, inputs left unconnected arrive as
// NULL, and a single starting object may have any name. Anything richer
// (list or artifact settings, collections, other tools, several runtimes)
// stays unavailable with a stated reason.
const LOWERED_STEP_DIR = 'cairn-steps';
function rootObjectPort(recipe) {
  const roots = Object.entries(recipe.inputs);
  return roots.length === 1 && roots[0][1].type === 'object' && roots[0][1].cardinality !== 'collection' ? roots[0][0] : null;
}
function boundInputs(step) {
  return Object.keys(step.inputs).filter(port => own(step.bindings, port));
}
function loweredSource(recipe, step) {
  const helpers = step.operation.helpers ?? [];
  if (!helpers.length) return null;
  return [...helpers.map(file => `# --- helper: ${file}\n${recipe.files[file]}`), `# --- step: ${step.operation.entry}\n${recipe.files[step.operation.entry]}`].join('\n\n');
}
function legacyLoweringProblems(recipe) {
  const problems = [];
  const note = (capability, message, stepId) => problems.push({ capability, message, ...(stepId ? { stepId } : {}) });
  const profiles = new Set(recipe.steps.filter(step => step.operation.kind === 'r').map(step => recipe.environments[step.environment].profileId));
  if (profiles.size > 1) note('single-environment', 'The installed executor runs every step in one environment.');
  if (Object.keys(recipe.files).some(file => file.startsWith(`${LOWERED_STEP_DIR}/`))) note('reserved-path', `Files under ${LOWERED_STEP_DIR}/ are reserved for combined step scripts.`);
  if (!rootObjectPort(recipe)) note('root-inputs', 'The installed executor starts from one saved analysis; this recipe needs other starting inputs.');
  for (const step of recipe.steps) {
    const source = loweredSource(recipe, step);
    if (source !== null && encoder.encode(source).length > WORKFLOW_LIMITS.scriptBytes) note('helper-size', 'The step script and its helper files together exceed the 30 KiB script limit.', step.id);
    if (!boundInputs(step).length) note('unbound-step', 'Every input of this step is unconnected; it needs at least one.', step.id);
    for (const [key, parameter] of Object.entries(step.parameters)) {
      if (!legacyParameterTypes.includes(parameter.type)) note(`parameter:${parameter.type}`, `Parameter ${key} uses ${parameter.type}, which the installed executor cannot supply.`, step.id);
    }
    for (const [port, spec] of Object.entries({ ...step.inputs, ...step.outputs })) {
      const legacy = legacyTypeOf[spec.type];
      if (legacy && spec.format && spec.format.id !== legacyFormats[legacy]) note(`format:${spec.format.id}`, `Port ${port} declares ${spec.format.id}, not the ${spec.type} format the executor writes.`, step.id);
    }
    for (const [port, spec] of Object.entries(step.inputs)) {
      if (spec.type === 'figure') note('figure-input', `Input ${port} reads a figure; figures are display outputs.`, step.id);
    }
  }
  return problems;
}

function lowerRecipeToV1(recipe) {
  const runnable = recipe.steps.find(step => step.operation.kind === 'r');
  const parameterOrder = ['type', 'label', 'default', 'min', 'max', 'options', 'maxLength'];
  const root = rootObjectPort(recipe);
  // A step with helpers runs one combined script; the package keeps only the
  // files some lowered step still names.
  const entries = new Map(recipe.steps.map(step => {
    const combined = loweredSource(recipe, step);
    return [step.id, combined === null ? { file: step.operation.entry } : { file: `${LOWERED_STEP_DIR}/${step.id}.R`, source: combined }];
  }));
  const files = {};
  for (const { file, source } of entries.values()) files[file] = source ?? recipe.files[file];
  return validateWorkflowPackage({
    format: recipe.format, schemaVersion: 1, id: recipe.id, name: recipe.name, version: recipe.version, description: recipe.description,
    runtime: { language: 'r', profileId: recipe.environments[runnable.environment].profileId },
    files,
    steps: recipe.steps.map(step => ({
      id: step.id, label: step.label, entry: entries.get(step.id).file,
      inputs: Object.fromEntries(boundInputs(step).map(port => {
        const spec = step.inputs[port];
        const binding = step.bindings[port];
        const from = binding.kind === 'input' ? (binding.port === root ? 'input.analysis' : `input.${binding.port}`) : `${binding.step}.${binding.port}`;
        return [port, { from, type: legacyTypeOf[spec.type] }];
      })),
      parameters: Object.entries(step.parameters).map(([key, spec]) => ({
        key, ...Object.fromEntries(parameterOrder.filter(field => own(spec, field)).map(field => [field, spec[field]])),
      })),
      outputs: Object.fromEntries(Object.entries(step.outputs).map(([port, spec]) => {
        const semantics = spec.format?.metadata?.['org.cairn.result:semantics'];
        return [port, { type: legacyTypeOf[spec.type], label: spec.label || step.ui?.label || port, ...(semantics ? { semantics } : {}) }];
      })),
    })),
    tabs: recipe.tabs ?? recipe.steps.map(step => ({ id: step.id, label: step.label, step: step.id })),
  });
}

// What the installed worker can run, whatever the caller offers: v1 packages,
// and v2 recipes that lower to them.
export function inspectForInstalledExecutor(source, capabilities = {}) {
  const input = typeof source === 'string' ? parseWorkflowJSON(source) : source;
  if (input?.schemaVersion === 1) return inspectRecipePackage(input, { ...capabilities, schemaVersions: [1] });
  const inspection = inspectRecipePackage(input, {
    schemaVersions: [1, RECIPE_SCHEMA_VERSION], operationKinds: ['r'],
    environmentProfiles: capabilities.environmentProfiles ?? [], environmentDigests: capabilities.environmentDigests ?? [],
    artifactTypes: Object.values(legacyTypes), artifactFormats: Object.values(legacyFormats),
    helperFiles: true, rootInputs: true,
  });
  const missing = [...inspection.execution.missing, ...legacyLoweringProblems(inspection.recipe)];
  return { ...inspection, execution: { valid: true, executable: missing.length === 0, missing } };
}

export function parseLegacyExecutableWorkflowPackage(source, capabilities = {}) {
  const input = typeof source === 'string' ? parseWorkflowJSON(source) : source;
  const inspection = inspectForInstalledExecutor(input, capabilities);
  // Keep the original v1 shape: its worker consumes string bindings and scalar parameter arrays.
  if (input.schemaVersion === 1) return validateWorkflowPackage(input);
  const problems = inspection.execution.missing;
  if (problems.length) {
    const message = problems.map(problem => `${problem.stepId ? `${problem.stepId}: ` : ''}${problem.message}`).join(' ');
    const error = new Error(`This recipe is valid but cannot run with the installed workflow executor. ${message}`);
    error.code = 'WORKFLOW_EXECUTOR_UNAVAILABLE';
    error.status = 422;
    error.details = { schemaVersion: input.schemaVersion, missing: problems };
    throw error;
  }
  return lowerRecipeToV1(inspection.recipe);
}

// Validation describes a method. An installed executor separately declares what it can execute.
export function assessRecipeExecutability(input, capabilities = {}) {
  const recipe = normalizeRecipePackage(input);
  return assessValidatedRecipe(recipe, input.schemaVersion, capabilities);
}

function assessValidatedRecipe(recipe, schemaVersion, capabilities) {
  const missing = [];
  const reported = new Set();
  const require = (available, capability, message, stepId = null) => {
    const key = `${capability}:${stepId ?? ''}`;
    if (!available && !reported.has(key)) { missing.push({ capability, message, ...(stepId ? { stepId } : {}) }); reported.add(key); }
  };
  require((capabilities.schemaVersions ?? [1]).includes(schemaVersion), `schema:${schemaVersion}`, `No installed executor supports workflow schema ${schemaVersion}.`);
  for (const step of recipe.steps) {
    const kind = step.operation.kind;
    require((capabilities.operationKinds ?? ['r']).includes(kind), `operation:${kind}`, `No ${kind} operation executor is installed.`, step.id);
    if (kind !== 'human') {
      const environment = recipe.environments[step.environment];
      require((capabilities.environmentProfiles ?? []).includes(environment.profileId), `environment:${environment.profileId}`, `Environment ${environment.profileId} is unavailable.`, step.id);
      if (schemaVersion === 2 && environment.digest) require((capabilities.environmentDigests ?? []).includes(environment.digest), `environment-digest:${environment.digest}`, 'The exact environment version is unavailable.', step.id);
    }
    if (kind === 'tool') require((capabilities.toolAdapters ?? []).includes(step.operation.adapter), `tool:${step.operation.adapter}`, `Tool adapter ${step.operation.adapter} is unavailable.`, step.id);
    if (kind === 'r' && step.operation.state === 'kernel') require(capabilities.persistentKernel === true, 'persistent-kernel', 'This operation requires a persistent private R kernel.', step.id);
    if (step.operation.helpers?.length) require(capabilities.helperFiles === true, 'helper-files', 'The executor does not support helper files.', step.id);
    for (const port of [...Object.values(step.inputs), ...Object.values(step.outputs)]) {
      require((capabilities.artifactTypes ?? ['object', 'table', 'metrics', 'coordinates', 'figure']).includes(port.type), `artifact:${port.type}`, `Artifact type ${port.type} has no installed execution adapter.`, step.id);
      if (schemaVersion === 2 && port.format) require((capabilities.artifactFormats ?? Object.values(legacyFormats)).includes(port.format.id), `format:${port.format.id}`, `Artifact format ${port.format.id} has no installed execution adapter.`, step.id);
      if (port.cardinality === 'collection') require(capabilities.collections === true, 'collections', 'The executor does not support collection ports.', step.id);
    }
  }
  if (schemaVersion === 2 && (Object.keys(recipe.inputs).length !== 1 || !own(recipe.inputs, 'analysis'))) require(capabilities.rootInputs === true, 'root-inputs', 'The executor does not support arbitrary root inputs.');
  return { valid: true, executable: missing.length === 0, missing };
}

export function recipeVersionReference(recipe, digest) {
  const value = normalizeRecipePackage(recipe);
  return validateVersionReference({ id: value.id, version: value.version, digest: contractDigest(digest, 'Recipe digest') });
}
