import test from 'node:test';
import assert from 'node:assert/strict';
import {captureMime,fileDuration,voiceFileMime} from '../src/client/voice-capture.js';

test('the recorder requires a supported codec and accepts the system audio picker’s conventional declarations',()=>{
  assert.equal(captureMime(undefined),'');
  assert.equal(captureMime({isTypeSupported:()=>false}),'');
  assert.equal(captureMime({isTypeSupported:type=>type==='audio/mp4'}),'audio/mp4');
  for(const [type,name,expected] of [['audio/webm;codecs=opus','note.webm','audio/webm'],['audio/x-m4a','note.m4a','audio/mp4'],['','note.weba','audio/webm'],['video/mp4','note.mp4',''],['audio/mpeg','note.m4a','']]){
    assert.equal(voiceFileMime({type,name}),expected);
  }
});

test('fallback preview releases its metadata reader on completion, unknown duration and dismissal',async t=>{
  let audio;
  t.mock.method(globalThis,'setTimeout',()=>1);t.mock.method(globalThis,'clearTimeout',()=>{});
  const old=globalThis.Audio;t.after(()=>{if(old)globalThis.Audio=old;else delete globalThis.Audio;});
  globalThis.Audio=class {constructor(){audio=this;}removeAttribute(name){assert.equal(name,'src');this.src='';}load(){this.released=true;}};
  for(const duration of [1.25,Infinity,0]){
    const result=fileDuration('blob:note',new AbortController().signal);audio.duration=duration;audio.onloadedmetadata();
    if(duration===1.25)assert.equal(await result,1250);else await assert.rejects(result,/длительность/);
    assert.equal(audio.released,true);assert.equal(audio.src,'');
  }
  const controller=new AbortController(),result=fileDuration('blob:note',controller.signal);controller.abort();await assert.rejects(result);assert.equal(audio.released,true);
});
