import React from 'react';

// "Run on" choice for analyses that can run on the project's Slurm cluster.
// Renders nothing when the project has no available cluster target.
export default function RunTargetSelect({ slurmTarget, value, onChange }) {
  if (!slurmTarget) return null;
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-textMuted">Run on</span>
      <select
        value={value}
        onChange={event => onChange(event.target.value)}
        className="w-full rounded border border-border bg-surface p-2.5 text-sm text-text focus:border-primary focus:outline-none"
      >
        <option value="local">This installation</option>
        <option value="slurm">Slurm cluster{slurmTarget.partition ? ` (${slurmTarget.partition})` : ''}</option>
      </select>
    </label>
  );
}
