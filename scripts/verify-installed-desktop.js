'use strict';

// Exercise the installed application in a fresh profile. Answer only the
// native R prompt, so this check never downloads packages onto a CI host.
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const executablePath = process.env.CAIRN_TEST_EXECUTABLE;
  assert.ok(executablePath && fs.existsSync(executablePath), 'Missing installed app executable');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'Cairn profile '));
  const app = await electron.launch({ executablePath, args: ['--user-data-dir=' + profile], timeout: 60_000 });
  try {
    const setup = await app.firstWindow();
    await setup.locator('#use-built-in').waitFor();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (_window, options) => {
        const response = options.buttons.indexOf('Open without local analysis');
        if (response === -1) throw new Error('Unexpected dialog during setup');
        return { response };
      };
    });
    const opened = app.waitForEvent('window', { timeout: 150_000 });
    await setup.locator('#use-built-in').click();
    const page = await opened;
    await page.locator('#login-email').waitFor({ timeout: 45_000 });
    assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
    await page.getByRole('button', { name: 'Sign up', exact: true }).click();
    await page.locator('#signup-name').fill('Desktop Test');
    await page.locator('#login-email').fill('desktop@example.org');
    await page.locator('#login-password').fill('Quiet-harbor-lantern-42');
    await page.locator('#signup-password-confirmation').fill('Quiet-harbor-lantern-42');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await page.getByLabel('Project name', { exact: true }).fill('First project');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('button', { name: 'Add dataset', exact: true }).first().waitFor({ timeout: 45_000 });
    console.log('Installed app opened a local project after first-run setup and sign-up.');
  } catch (error) {
    for (const page of app.windows()) {
      console.error(await page.locator('body').innerText({ timeout: 2000 }).catch(() => 'Window closed'));
    }
    throw error;
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
