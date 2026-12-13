import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const buildConfig = require('../electron-builder.config.cjs');

describe('Windows release packaging contract', () => {
  it('uses product-owned executable metadata and a stable artifact name', () => {
    expect(pkg.author).toEqual({ name: 'Cairn' });
    expect(buildConfig).toMatchObject({
      appId: 'org.cairn.workbench',
      productName: 'Cairn',
      artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
      forceCodeSigning: true,
      win: {
        requestedExecutionLevel: 'asInvoker',
        verifyUpdateCodeSignature: true,
      },
    });
    expect(buildConfig.copyright).toMatch(/Cairn/);
  });

  it('separates unsigned local acceptance from signed release builds', () => {
    expect(pkg.scripts['desktop:package']).toContain('forceCodeSigning=false');
    expect(pkg.scripts['desktop:dist:unsigned']).toContain('forceCodeSigning=false');
    expect(pkg.scripts['desktop:dist']).not.toContain('forceCodeSigning=false');
  });

  it('builds a macOS disk image with ad-hoc signing and no notarization', () => {
    expect(buildConfig.mac).toEqual(expect.objectContaining({
      target: ['dmg'],
      icon: 'build/icon.svg',
      identity: '-',
      hardenedRuntime: false,
      gatekeeperAssess: false,
      notarize: false,
    }));
  });

  it('uses an assisted installer with explicit shortcuts and uninstall identity', () => {
    expect(buildConfig.nsis).toEqual(expect.objectContaining({
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: 'always',
      createStartMenuShortcut: true,
      shortcutName: 'Cairn',
      uninstallDisplayName: 'Cairn',
    }));
  });

  it('does not ship the placeholder setup mark', () => {
    const setup = fs.readFileSync(path.join(root, 'desktop', 'setup.html'), 'utf8');
    expect(setup).not.toContain('class="mark" aria-hidden="true">B<');
    expect(setup).toContain('<svg viewBox="0 0 32 32"');
  });

  it('ships target-profile settings and keeps service storage in isolated partitions', () => {
    const main = fs.readFileSync(path.join(root, 'desktop', 'main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'desktop', 'preload.cjs'), 'utf8');
    expect(buildConfig.files).toContain('desktop/**/*');
    expect(main).toContain('runtime?.partition || targetSessionPartition(profile)');
    expect(main).toContain('event.senderFrame !== event.sender.mainFrame');
    expect(preload).toContain('getCurrentTarget:');
    expect(preload).toContain('openTargetSettings:');
    expect(preload).toContain('onTargetStatus:');
  });

  it('ships the built-in server and database as plain resources, without page libraries', () => {
    expect(buildConfig.extraResources).toEqual([
      { from: 'build/desktop-server', to: 'server' },
      { from: 'build/postgres', to: 'postgres' },
    ]);
    expect(buildConfig.files).toContain('!node_modules/**/*');
    expect(buildConfig.files).not.toContain('dist/**/*');
    expect(buildConfig.afterPack).toBe('./scripts/desktop-after-pack.cjs');
    expect(pkg.scripts['desktop:prepare']).toContain('stage-desktop-server.js');
    expect(pkg.scripts['desktop:prepare']).toContain('fetch-embedded-postgres.js');
    for (const name of ['desktop:package', 'desktop:dist', 'desktop:dist:unsigned']) {
      expect(pkg.scripts[name]).toMatch(/^npm run desktop:prepare && /);
    }
  });
});
