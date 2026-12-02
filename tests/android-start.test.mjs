import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {unzipSync} from 'fflate';

test('Android launches the canonical web entry without bundling or requesting the retired dashboard', async () => {
  const dir = new URL('../android/', import.meta.url);
  const {file} = JSON.parse(await readFile(new URL('release.json', dir)));
  const apk = await readFile(new URL('artifacts/' + file, dir));
  const dex = Buffer.from(unzipSync(apk, {filter: entry => entry.name === 'classes.dex'})['classes.dex']);
  assert.ok(dex.includes(Buffer.from('https://desk.oktabrew.ru/\0')));
  for (const legacy of ['Мой день', 'mobile/home', 'loadHome', 'showHome', 'Загружаем рабочий день']) {
    assert.equal(dex.includes(Buffer.from(legacy)), false, legacy);
  }
});
