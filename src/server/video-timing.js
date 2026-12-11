import {videoDurationLimit} from '../video-notes.js';
import {check} from './common.js';

// A recording stopped at the limit can finish one more audio packet or video frame.
const maximum=videoDurationLimit+250;
const valid=ok=>check(ok,'Не удалось проверить длительность видео. Сохраните запись как MP4 или WebM.',415);
function within(ms){valid(Number.isFinite(ms)&&ms>=0);check(ms<=maximum,'Видеокружок длиннее одной минуты.',413);}

export function isoVideoClock(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),tracks=new Map(),defaults=new Map();
  const word=p=>view.getUint32(p);
  const extended=p=>{const n=word(p)*4294967296+word(p+4);valid(Number.isSafeInteger(n));return n;};
  let track=null,fragment=null,timed=false;
  function observe(id,start,end,parent){
    const length=end-start,version=bytes[start];
    if(id==='trak'&&parent==='moov')track={end:0};
    if(id==='traf'&&parent==='moof')fragment=null;
    if(id==='tkhd'&&parent==='trak'){
      const offset=version===1?20:12;valid(track&&version<=1&&length>=offset+4);
      tracks.set(word(start+offset),track);
    }
    if(id==='mvhd'||id==='mdhd'){
      const offset=version===1?20:12;valid(version<=1&&length>=offset+(version?12:8));
      const scale=word(start+offset),time=start+offset+4;valid(scale>0);
      if(id==='mdhd'&&track)track.scale=scale;
      const unknown=word(time)===0xffffffff&&(!version||word(time+4)===0xffffffff);
      if(!unknown){
        const ticks=version?extended(time):word(time);within(ticks*1000/scale);timed ||= ticks>0;
      }
    }
    if(id==='stts'&&parent==='stbl'){
      valid(track?.scale&&length>=8);const count=word(start+4);valid(count<20000&&length===8+8*count);
      let ticks=0;
      for(let pos=start+8;pos<end;pos+=8)ticks+=word(pos)*word(pos+4);
      within(ticks*1000/track.scale);timed ||= ticks>0;
    }
    if(id==='trex'&&parent==='mvex'){
      valid(length>=24);defaults.set(word(start+4),word(start+12));
    }
    if(id==='tfhd'&&parent==='traf'){
      valid(length>=8);const flags=word(start)&0xffffff,key=word(start+4);
      const offset=start+8+(flags&1?8:0)+(flags&2?4:0);valid(offset+(flags&8?4:0)<=end);
      const owner=tracks.get(key);valid(owner?.scale);
      fragment={owner,base:owner.end,duration:flags&8?word(offset):defaults.get(key)||0};
    }
    if(id==='tfdt'&&parent==='traf'){
      valid(fragment&&version<=1&&length>=(version?12:8));
      fragment.base=version?extended(start+4):word(start+4);
      within(fragment.base*1000/fragment.owner.scale);
    }
    if(id==='trun'&&parent==='traf'){
      valid(fragment&&length>=8);const flags=word(start)&0xffffff,count=word(start+4);
      const width=[256,512,1024,2048].filter(bit=>flags&bit).length*4;
      const first=start+8+(flags&1?4:0)+(flags&4?4:0);
      valid(count<=20000&&first+count*width===end);
      let ticks=0;
      if(flags&256){for(let i=0;i<count;i++)ticks+=word(first+i*width);}
      else ticks=count*fragment.duration;
      fragment.base+=ticks;fragment.owner.end=fragment.base;
      within(fragment.base*1000/fragment.owner.scale);timed ||= fragment.base>0;
    }
  }
  return {observe,finish:()=>valid(timed)};
}

export function webmVideoClock(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let scale=1000000,declared=0,cluster=0,last=0;
  function integer(start,end){valid(end>start&&end-start<=8);let n=0;for(let i=start;i<end;i++)n=n*256+bytes[i];valid(Number.isSafeInteger(n));return n;}
  function observe(id,start,end,parent){
    if(id===0x2ad7b1&&parent===0x1549a966){scale=integer(start,end);valid(scale>0);}
    if(id===0x4489&&parent===0x1549a966){
      valid([4,8].includes(end-start));declared=end-start===4?view.getFloat32(start):view.getFloat64(start);
      valid(Number.isFinite(declared)&&declared>=0);
    }
    if(id===0xe7&&parent===0x1f43b675)cluster=integer(start,end);
    if((id===0xa3&&parent===0x1f43b675)||(id===0xa1&&parent===0xa0)){
      let width=1,bit=128;while(width<=8&&!(bytes[start]&bit)){width++;bit>>=1;}
      valid(width<=8&&start+width+3<end);
      last=Math.max(last,cluster+view.getInt16(start+width));
    }
  }
  return {observe,finish:()=>within(Math.max(declared,last)*scale/1000000)};
}
