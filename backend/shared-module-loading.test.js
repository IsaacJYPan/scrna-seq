import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Node 24 refuses a require() of a shared .mjs file while an import() of the
// same file is still loading (ERR_REQUIRE_ESM_RACE_CONDITION). Backend code
// therefore loads shared modules with require() only.
describe('backend loading of shared modules', () => {
  it('never uses import() for shared .mjs files', () => {
    const dir = path.join(__dirname);
    const offenders = fs.readdirSync(dir)
      .filter(name => name.endsWith('.js') && !name.includes('.test.'))
      .filter(name => /import\(\s*['"]\.\.\/shared\//.test(fs.readFileSync(path.join(dir, name), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
