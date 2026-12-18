// The workflow-package step for one method. Used to build human packages and
// to compile the agent job's script with the very same wrapper (workflowRuntime.compileStep).
export function methodStep(method, { id = method.key, label = method.title, from = 'input.analysis' } = {}) {
  return {
    id,
    label,
    entry: method.entry,
    inputs: { analysis: { from, type: 'rds' } },
    parameters: method.parameters.map((p) => {
      const out = { key: p.key, type: p.type, label: p.label, default: p.default };
      for (const field of ['min', 'max', 'options', 'maxLength']) if (p[field] !== undefined) out[field] = p[field];
      return out;
    }),
    outputs: Object.fromEntries(Object.entries(method.outputs).map(([name, o]) => [name, { type: o.type, label: o.label }])),
  };
}

export function singleMethodPackage(method, runtimeProfileId) {
  return {
    format: 'cairn-workflow',
    schemaVersion: 1,
    id: method.key,
    name: method.title,
    version: method.version,
    description: method.summary.slice(0, 500),
    runtime: { language: 'r', profileId: runtimeProfileId },
    files: { [method.entry]: method.source },
    steps: [methodStep(method, { id: 'run' })],
    tabs: [{ id: 'run', label: method.title.slice(0, 100), step: 'run', plots: [] }],
  };
}
