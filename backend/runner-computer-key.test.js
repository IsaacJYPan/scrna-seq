import { afterEach, beforeEach, expect, it } from 'vitest';

const fs = require('fs');
const os = require('os');
const path = require('path');

const script = path.join(__dirname, '..', 'runner', 'cairn-runner.cjs');
const earlier = process.env.CAIRN_RUNNER_HOME;
let home;

// A fresh copy of the runner each time, as after a restart.
function runner() {
  delete require.cache[require.resolve(script)];
  return require(script);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-key-'));
  process.env.CAIRN_RUNNER_HOME = home;
});
afterEach(() => {
  if (earlier === undefined) delete process.env.CAIRN_RUNNER_HOME;
  else process.env.CAIRN_RUNNER_HOME = earlier;
  fs.rmSync(home, { recursive: true, force: true });
});

it('shows one server the same key after restarts and disconnecting, and another server a different one', () => {
  const first = runner().computerKey('https://lab.example');
  expect(first).toMatch(/^[0-9a-f]{64}$/);
  fs.rmSync(path.join(home, 'runner.json'), { force: true });
  expect(runner().computerKey('https://lab.example')).toBe(first);
  expect(runner().computerKey('https://other.example')).not.toBe(first);
  // The stored value itself is never sent.
  expect(fs.readFileSync(path.join(home, 'computer-key'), 'utf8')).not.toContain(first);
});

it('makes a new key when the folder was deleted', () => {
  const first = runner().computerKey('https://lab.example');
  fs.rmSync(home, { recursive: true });
  expect(runner().computerKey('https://lab.example')).not.toBe(first);
});
