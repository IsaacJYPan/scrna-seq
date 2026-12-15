import { describe, it, expect } from 'vitest';

const { expertRPlacement } = require('./expertRPlacement');

const POLICY = { APP_DEPLOYMENT_MODE: 'private', EXPERT_R_ENABLED: 'true', EXPERT_R_ACCESS_POLICY: 'project-roles' };
const SANDBOX = { ...POLICY, EXPERT_R_SANDBOX_URL: 'http://127.0.0.1:8100', EXPERT_R_SANDBOX_TOKEN: 'a'.repeat(64) };

const withRunner = (platform) => async () => ({ rows: platform ? [{ id: 'run_1', name: 'lab-laptop', platform }] : [] });

describe('where custom R runs', () => {
  it('uses a Linux runner for any R, even without the server sandbox', async () => {
    const placement = await expertRPlacement(withRunner('linux-x64'), 1, { env: POLICY });
    expect(placement).toMatchObject({ available: true, onRunner: true, runner: { id: 'run_1', canConfine: true } });
  });

  it('runs reviewed code on any runner but sends free-form R from a non-Linux one to the server', async () => {
    expect(await expertRPlacement(withRunner('darwin-arm64'), 1, { env: POLICY, freeForm: false }))
      .toMatchObject({ available: true, onRunner: true });
    expect(await expertRPlacement(withRunner('darwin-arm64'), 1, { env: SANDBOX }))
      .toMatchObject({ available: true, onRunner: false });
    const refused = await expertRPlacement(withRunner('darwin-arm64'), 1, { env: POLICY });
    expect(refused).toMatchObject({ available: false });
    expect(refused.reason).toContain('"lab-laptop" is not a Linux computer');
  });

  it('runs a person\'s own R on a non-Linux computer only where its owner allowed it', async () => {
    const allowed = async () => ({ rows: [{ id: 'run_1', name: 'lab-laptop', platform: 'win32-x64', allows_unconfined_r: true }] });
    expect(await expertRPlacement(allowed, 1, { env: SANDBOX, byPerson: true })).toMatchObject({ available: true, onRunner: true });
    expect(await expertRPlacement(allowed, 1, { env: SANDBOX })).toMatchObject({ available: true, onRunner: false });
    expect((await expertRPlacement(allowed, 1, { env: POLICY })).available).toBe(false);
    const refused = await expertRPlacement(withRunner('win32-x64'), 1, { env: POLICY, byPerson: true });
    expect(refused.reason).toContain('allow-unconfined-r');
  });

  it('falls back to the server sandbox, and explains when neither exists', async () => {
    expect(await expertRPlacement(withRunner(null), 1, { env: SANDBOX })).toMatchObject({ available: true, onRunner: false, runner: null });
    const none = await expertRPlacement(withRunner(null), 1, { env: POLICY });
    expect(none.available).toBe(false);
    expect(none.reason).toContain('Connect a computer on the Compute page');
  });

  it('stays off when the installation does not allow custom R or is a demo', async () => {
    expect((await expertRPlacement(withRunner('linux-x64'), 1, { env: {} })).available).toBe(false);
    expect((await expertRPlacement(withRunner('linux-x64'), 1, { env: POLICY, demoMode: true })).available).toBe(false);
  });
});
