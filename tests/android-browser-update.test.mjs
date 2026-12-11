import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {androidChannels,mobileAndroidId,mobileInstallPage} from '../src/mobile-install.js';
import {unzipSync} from 'fflate';

test('the released Android app checks update metadata and opens the official browser page without an installation capability', async () => {
  const android = new URL('../android/', import.meta.url);
  const release = JSON.parse(await readFile(new URL('release.json', android), 'utf8'));
  const apk = await readFile(new URL('artifacts/' + release.file, android));
  const entries = unzipSync(apk, {filter: f => f.name === 'AndroidManifest.xml' || /^classes(?:\d+)?\.dex$/.test(f.name)});
  const manifest = Buffer.from(entries['AndroidManifest.xml']);
  const hasPermission = permission => manifest.includes(Buffer.from(permission, 'utf8')) || manifest.includes(Buffer.from(permission, 'utf16le'));
  assert.ok(hasPermission('android.permission.INTERNET'));
  assert.ok(!hasPermission('android.permission.REQUEST_INSTALL_PACKAGES'));
  const dex = Object.entries(entries).filter(([name]) => name.endsWith('.dex')).map(([,bytes]) => Buffer.from(bytes));
  const references = value => dex.some(bytes => bytes.includes(Buffer.from(value)));
  const mobile=release.packageName===mobileAndroidId;
  assert.ok(references('https://desk.oktabrew.ru'+(mobile?mobileInstallPage:'/?install=android')));
  assert.ok(references('https://desk.oktabrew.ru/?notifications=android'));
  assert.ok(hasPermission('android.permission.POST_NOTIFICATIONS'));
  assert.ok(hasPermission('android.permission.RECORD_AUDIO'));
  assert.ok(!hasPermission('android.permission.CAMERA'));
  assert.ok(references('https://desk.oktabrew.ru'+androidChannels[mobile?'mobile':'legacy'].metadata+'\0'));
  assert.ok(references('android.intent.category.BROWSABLE'));
  for (const api of ['Landroid/content/pm/PackageInstaller', 'canRequestPackageInstalls', 'InstallStatusActivity',
    'android.settings.MANAGE_UNKNOWN_APP_SOURCES', 'android.intent.action.INSTALL_PACKAGE']) {
    assert.ok(!references(api), api);
  }
});
