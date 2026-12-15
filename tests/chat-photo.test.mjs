import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareChatJpeg,canPrepareChatJpeg} from '../src/client/chat-photo.js';
import {chatFileLimit} from '../src/chat-files.js';
import {api} from '../src/client/api.js';

const sample=Buffer.from(/const jpeg=Buffer.from\('([^']+)'/.exec(readFileSync(new URL('./file-safety.test.mjs',import.meta.url),'utf8'))[1],'base64');

test('JPEG recovery is offered only for the structural JPEG rejection',()=>{
  const file=new File([sample],'photo.jpg',{type:'image/jpeg'});
  assert.ok(canPrepareChatJpeg({status:415,code:'unsupported_file_structure'},file));
  for(const error of [{status:500,code:'unsupported_file_structure'},{status:415},{status:415,code:'other'}])assert.ok(!canPrepareChatJpeg(error,file));
  assert.ok(!canPrepareChatJpeg({status:415,code:'unsupported_file_structure'},new File([sample],'film.mp4')));
});
test('JPEG recovery rejects oversized sources, invalid headers and excessive pixels before decoding',async()=>{
  for(const file of [new File(['no'],'photo.jpg'),new File([sample],'film.mp4'),new File([],'empty.jpg'),new File([new Uint8Array(chatFileLimit+1)],'huge.jpg')])await assert.rejects(prepareChatJpeg(file));
  const huge=Buffer.from(sample),sof=huge.indexOf(Buffer.from([255,192]));
  huge.writeUInt16BE(12000,sof+5);huge.writeUInt16BE(12000,sof+7);
  await assert.rejects(prepareChatJpeg(new File([huge],'huge.jpg')),/70 мегапикселей/);
});
test('API retains only the known structural error code for recovery',async t=>{
  const previous=globalThis.fetch;t.after(()=>globalThis.fetch=previous);
  globalThis.fetch=async()=>new Response(JSON.stringify({error:'Bad photo',code:'unsupported_file_structure'}),{status:415});
  await assert.rejects(api('chat-file-message',{}),e=>e.status===415&&e.code==='unsupported_file_structure');
  globalThis.fetch=async()=>new Response(JSON.stringify({error:'Other',code:'unexpected'}),{status:415});
  await assert.rejects(api('chat-file-message',{}),e=>e.status===415&&e.code===undefined);
});
