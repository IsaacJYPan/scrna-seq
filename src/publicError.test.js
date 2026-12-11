import { describe, expect, it } from 'vitest';
import { DEFAULT_PUBLIC_ERROR, isTransientComputeBusy, publicErrorMessage, responseError } from './publicError';
import { TARGET_CHANGED_MESSAGE, TARGET_CHECKING_MESSAGE, TARGET_DISCONNECTED_MESSAGE, TARGET_UNCONFIRMED_MESSAGE } from './runtime/executionTarget';
import { SUBMISSION_RECOVERY_MESSAGES } from './executions/submissionRecoveryMessages';

describe('publicErrorMessage', () => {
  it('preserves generic credential rejection without exposing authentication diagnostics', () => {
    expect(publicErrorMessage('{"error":"Invalid email or password."}')).toBe('Invalid email or password.');
    expect(publicErrorMessage('Invalid email or password. Internal server diagnostic')).toBe(DEFAULT_PUBLIC_ERROR);
    expect(publicErrorMessage('Account ui-review@example.invalid was not found')).not.toContain('ui-review@example.invalid');
  });
  it('names a method setting the server rejected', () => {
    expect(publicErrorMessage({ code: 'HANDLER_ERROR', message: "Parameter 'assay' must be one of: RNA, SCT, Spatial." }))
      .toBe("Parameter 'assay' must be one of: RNA, SCT, Spatial.");
    expect(publicErrorMessage("Parameter 'x' must be a file at /home/user/data.rds", 'fallback')).toBe('fallback');
  });

  it('tells the person which sign-up field the server rejected', () => {
    for (const message of [
      'Password must not contain your name or email username.',
      'Password must be at least 15 characters.',
      'Display name must be between 1 and 200 characters.',
      'A valid email is required.',
      'An account with this email already exists.',
      'Current password is incorrect.',
    ]) expect(publicErrorMessage(JSON.stringify({ error: message }))).toBe(message);
  });
  it('preserves only the fixed safe submission-recovery instructions', () => {
    for (const message of Object.values(SUBMISSION_RECOVERY_MESSAGES)) expect(publicErrorMessage(new Error(message))).toBe(message);
    expect(publicErrorMessage('An earlier submission has not been confirmed: /__private_vault__/source.R')).toBe(DEFAULT_PUBLIC_ERROR);
    expect(publicErrorMessage({ code: 'SUBMISSION_UNCONFIRMED', message: 'Private server diagnostic' })).toBe(DEFAULT_PUBLIC_ERROR);
  });
  it('preserves fixed reconnect and unconfirmed-execution instructions', () => {
    for (const message of [TARGET_CHANGED_MESSAGE,TARGET_CHECKING_MESSAGE,TARGET_DISCONNECTED_MESSAGE,TARGET_UNCONFIRMED_MESSAGE]) expect(publicErrorMessage(message)).toBe(message);
  });
  it('preserves short actionable scientific and access feedback', () => {
    expect(publicErrorMessage('No cells matched these filters.')).toBe('No cells matched these filters.');
    expect(publicErrorMessage('Select a dataset before continuing.')).toBe('Select a dataset before continuing.');
    expect(publicErrorMessage('permission denied')).toBe('You do not have access to this project action.');
  });

  it('replaces infrastructure, path, state, and identifier details', () => {
    const raw = 'Error in Rscript: /__private_vault__/proj_123/job_456.rds state_key=user-7:obj-private';
    expect(publicErrorMessage(raw)).toBe(DEFAULT_PUBLIC_ERROR);
    expect(publicErrorMessage('{"error":"https://runtime.internal/api/r failed"}')).toBe(DEFAULT_PUBLIC_ERROR);
    expect(publicErrorMessage('unknown backend exception')).toBe(DEFAULT_PUBLIC_ERROR);
  });

  it('maps shared compute contention to a short actionable explanation', () => {
    const expected = 'Analysis compute is busy. Wait a moment and try again.';
    expect(publicErrorMessage('R service is busy. Please retry shortly.')).toBe(expected);
    expect(publicErrorMessage(expected)).toBe(expected);
    expect(isTransientComputeBusy('R service is busy. Please retry shortly.')).toBe(true);
    expect(isTransientComputeBusy('R request failed.')).toBe(false);
  });
});

describe('live reload message', () => {
  it('tells the person the open analysis is being reloaded', () => {
    expect(publicErrorMessage('The open analysis is being reloaded. Try again in a moment.'))
      .toBe('The open analysis is being reloaded. Try again in a moment.');
  });
  it('keeps the plain reason a loaded .rds file was refused', () => {
    const message = 'This .rds file does not hold a Seurat object. Save the Seurat object itself with saveRDS() and try again.';
    expect(publicErrorMessage(new Error(message))).toBe(message);
    expect(publicErrorMessage(new Error('RDS load failed: something internal'), 'fallback')).toBe('fallback');
  });
  it('shows a step R refused before running, and only with its code', () => {
    const message = 'PCA requires normalized variable features. Run normalization first.';
    expect(publicErrorMessage({ message, code: 'R_REQUEST_REFUSED' })).toBe(message);
    expect(publicErrorMessage({ message, code: 'OTHER' }, 'fallback')).toBe('fallback');
    expect(publicErrorMessage({ message: 'Traceback at plumber', code: 'R_REQUEST_REFUSED' }, 'fallback')).toBe('fallback');
  });

  it('keeps the code of a response error so a placement message still shows', () => {
    const message = '"Lab laptop" is offline. Start the runner on it and try again.';
    const error = responseError({ error: message, code: 'RUNNER_OFFLINE' });
    expect(error.code).toBe('RUNNER_OFFLINE');
    expect(publicErrorMessage(error, 'The PBMC demo could not be opened.')).toBe(message);
    expect(publicErrorMessage(responseError({ error: message }), 'fallback')).toBe('fallback');
  });
});
