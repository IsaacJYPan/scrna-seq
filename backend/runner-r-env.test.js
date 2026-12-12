import { describe, expect, it } from 'vitest';

const { rChildEnv, describeRExit, freePort } = require('../runner/cairn-runner.cjs');

const config = { rApiToken: 'r-token' };

describe("the runner's R environment", () => {
  it('picks a port R accepts (at most 49151), whatever range the system hands out', async () => {
    for (let i = 0; i < 20; i += 1) {
      const port = await freePort();
      expect(port).toBeGreaterThanOrEqual(20000);
      expect(port).toBeLessThanOrEqual(49151);
    }
  });

  it('passes the Windows system environment to R, without credentials or app settings', () => {
    const env = rChildEnv(config, 4100, 'C:\\Users\\me\\.cairn-runner\\r-service', {
      platform: 'win32',
      source: {
        Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', ProgramData: 'C:\\ProgramData', SystemDrive: 'C:',
        NUMBER_OF_PROCESSORS: '8', PROCESSOR_ARCHITECTURE: 'AMD64',
        GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'x', MY_PASSWORD: 'x', OPENAI_API_KEY: 'x',
        CAIRN_RUNNER_HOME: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x',
      },
    });
    for (const name of ['Path', 'SystemRoot', 'ProgramData', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
      expect(env[name]).toBeDefined();
    }
    for (const name of ['GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'MY_PASSWORD', 'OPENAI_API_KEY', 'CAIRN_RUNNER_HOME', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) {
      expect(env[name]).toBeUndefined();
    }
    expect(env.API_TOKEN).toBe('r-token');
    expect(env.PLUMBER_PORT).toBe('4100');
    expect(env.ANALYSIS_ROOT).toMatch(/r-service$/);
  });

  it('keeps a short list elsewhere', () => {
    const env = rChildEnv(config, 4100, '/home/me/.cairn-runner/r-service', {
      platform: 'linux', source: { PATH: '/usr/bin', HOME: '/home/me', SSH_AUTH_SOCK: '/tmp/agent', GITHUB_TOKEN: 'x' },
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/me');
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it('says what a Windows crash code means', () => {
    expect(describeRExit(3221225477)).toMatch(/0xC0000005: it crashed with an access violation/);
    expect(describeRExit(-1073741819)).toMatch(/0xC0000005/);
    expect(describeRExit(1)).toBe('exit 1');
    expect(describeRExit(null, 'SIGKILL')).toBe('stopped by signal SIGKILL');
  });
});
