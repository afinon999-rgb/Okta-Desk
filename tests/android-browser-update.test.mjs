import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {androidChannels,mobileAndroidId,mobileInstallPage} from '../src/mobile-install.js';
import {unzipSync} from 'fflate';

function assertReadOnlyPackageInstaller(dex) {
  const installer = 'Landroid/content/pm/PackageInstaller';
  const queries = new Set([`${installer};.getAllSessions`, `${installer}$SessionInfo;.getAppPackageName`]);
  const strings = dex.readUInt32LE(0x3c);
  const types = dex.readUInt32LE(0x44);
  const methodCount = dex.readUInt32LE(0x58);
  const methods = dex.readUInt32LE(0x5c);

  const readString = index => {
    let offset = dex.readUInt32LE(strings + 4 * index);
    // DEX strings start with a variable-length character count.
    while (dex.readUInt8(offset) & 0x80) offset++;
    offset++;
    const end = dex.indexOf(0, offset);
    assert.ok(end >= offset, 'Unterminated DEX string');
    return dex.toString('utf8', offset, end);
  };

  for (let index = 0; index < methodCount; index++) {
    const method = methods + 8 * index;
    const type = dex.readUInt16LE(method);
    const owner = readString(dex.readUInt32LE(types + 4 * type));
    if (!owner.startsWith(installer)) continue;
    const reference = `${owner}.${readString(dex.readUInt32LE(method + 4))}`;
    assert.ok(queries.has(reference), reference);
  }
}

test('the released Android app checks update metadata and opens the official browser page without an installation capability', async () => {
  const android = new URL('../android/', import.meta.url);
  const release = JSON.parse(await readFile(new URL('release.json', android), 'utf8'));
  const apk = await readFile(new URL('artifacts/' + release.file, android));
  const entries = unzipSync(apk, {filter: f => f.name === 'AndroidManifest.xml' || /^classes(?:\d+)?\.dex$/.test(f.name)});
  const manifest = Buffer.from(entries['AndroidManifest.xml']);
  const hasPermission = permission => manifest.includes(Buffer.from(permission, 'utf8')) || manifest.includes(Buffer.from(permission, 'utf16le'));
  assert.ok(hasPermission('android.permission.INTERNET'));
  const installer=release.packageName===mobileAndroidId&&release.versionCode>=15;
  assert.equal(hasPermission('android.permission.REQUEST_INSTALL_PACKAGES'),installer);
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
  for (const bytes of dex) assertReadOnlyPackageInstaller(bytes);
  for (const api of ['InstallStatusActivity','android.intent.action.INSTALL_PACKAGE',
    ...(!installer?['canRequestPackageInstalls','android.settings.MANAGE_UNKNOWN_APP_SOURCES']:[])]) {
    assert.ok(!references(api), api);
  }
  if(installer){
    for(const api of ['canRequestPackageInstalls','android.settings.MANAGE_UNKNOWN_APP_SOURCES','MobileUpdateFiles','MobileInstallerActivity','MobileUpdateActivity'])assert.ok(references(api),api);
  }
});
