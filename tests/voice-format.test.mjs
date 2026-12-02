import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {inspectVoiceFormat} from '../src/server/voice-format.js';
import {voiceByteLimit} from '../src/voice-notes.js';

const read=name=>readFileSync(new URL('./fixtures/'+name,import.meta.url));
const aac=read('voice-aac.mp4'),fragment=read('voice-fragmented.mp4');
const webm=read('voice-opus.webm'),chrome=read('voice-chromium.webm');
const reject=(bytes,mime)=>assert.throws(()=>inspectVoiceFormat(bytes,mime),{status:415});
function change(bytes,needle,edit){
  const copy=Buffer.from(bytes),offset=copy.indexOf(needle);
  assert.notEqual(offset,-1);
  edit(copy,offset);return copy;
}

test('accepts mono AAC and streaming Opus with codec-specific MIME declarations',()=>{
  // AAC fixtures are a 0.3 second FFmpeg sine wave, ordinary and fragmented.
  // Opus fixtures are an FFmpeg live stream and a real Chrome MediaRecorder
  // recording of a Web Audio oscillator, using an unbounded segment and cluster.
  for(const mp4 of [aac,fragment])assert.equal(inspectVoiceFormat(mp4,'audio/mp4;codecs=mp4a.40.2'),'audio/mp4');
  for(const opus of [webm,chrome])assert.equal(inspectVoiceFormat(opus,'audio/webm;codecs=opus'),'audio/webm');
});

test('checks declaration, body limit, container boundaries and one supported audio track',()=>{
  reject(aac,'audio/webm');reject(chrome,'application/octet-stream');
  reject(Buffer.alloc(voiceByteLimit+1),'audio/mp4');
  reject(read('blue-frame.mp4'),'audio/mp4');
  for(const [bytes,mime] of [[aac,'audio/mp4'],[fragment,'audio/mp4'],[chrome,'audio/webm']]){
    reject(bytes.subarray(0,bytes.length-7),mime);
    reject(Buffer.concat([bytes,Buffer.from('trailing non-media bytes')]),mime);
  }
  reject(change(aac,'soun',(b,p)=>b.write('vide',p)),'audio/mp4');
  reject(change(aac,'mp4a',(b,p)=>b.write('ac-3',p)),'audio/mp4');
  reject(change(chrome,'A_OPUS',(b,p)=>b.write('A_FAKE',p)),'audio/webm');
  reject(change(chrome,'OpusHead',(b,p)=>b[p+9]=12),'audio/webm');
});

test('validates packet duration, local sample addresses and fragment data coverage',()=>{
  reject(change(aac,'mdhd',(b,p)=>b.writeUInt32BE(48000*150,p+20)),'audio/mp4');
  reject(change(fragment,'tfdt',(b,p)=>b.writeBigUInt64BE(48000n*180n,p+8)),'audio/mp4');
  reject(change(aac,'stco',(b,p)=>b.writeUInt32BE(1,p+12)),'audio/mp4');
  reject(change(fragment,'trun',(b,p)=>b.writeUInt32BE(0,p+12)),'audio/mp4');
  reject(change(aac,'url ',(b,p)=>b.writeUInt32BE(0,p+4)),'audio/mp4');
  const delayed=change(chrome,Buffer.from([0xe7,0x81,0,0xa3]),(b,p)=>b.writeUInt16BE(32000,p+7));
  reject(change(delayed,Buffer.from([0x2a,0xd7,0xb1,0x83]),(b,p)=>b.fill(255,p+4,p+7)),'audio/webm');
});
