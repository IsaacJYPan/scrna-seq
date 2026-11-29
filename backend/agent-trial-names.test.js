import { describe, it, expect } from 'vitest';
const { agentTrialDisplayName } = require('./pgDatabase');

describe('agent trial result names', () => {
  it('names a trial result after its study, trial and varied choice', () => {
    expect(agentTrialDisplayName({ study_name: 'Resolution sweep', trial_number: 2,
      canonical_json: JSON.stringify({ choices: { clusterResolution: 0.8 } }) })).toBe('Resolution sweep · trial 2 (clusterResolution 0.8)');
    expect(agentTrialDisplayName({ study_name: 'Fixed', trial_number: 1, canonical_json: '{}' })).toBe('Fixed · trial 1');
    expect(agentTrialDisplayName(undefined)).toBeNull();
  });
});
