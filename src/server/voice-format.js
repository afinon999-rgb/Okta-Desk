import {voiceByteLimit,voiceDurationLimit} from '../voice-notes.js';
import {ApiError} from './common.js';

function valid(ok){
  if(!ok)throw new ApiError(415,'Не удалось проверить аудиозапись. Запишите голосовое сообщение ещё раз.');
}
const text=(b,start,length)=>String.fromCharCode(...b.subarray(start,start+length));
const word=(b,p)=>b[p]*256+b[p+1];
const uint=(b,p)=>word(b,p)*65536+word(b,p+2);
function uint64(b,p){
  const value=uint(b,p)*4294967296+uint(b,p+4);valid(Number.isSafeInteger(value));return value;
}
// Encoders finish the current packet even when recording stops at the time limit.
const encodedLimit=voiceDurationLimit+120;
function one(items,id){const matches=items.filter(x=>x.id===id);valid(matches.length===1);return matches[0];}

function verifyAac(b){
  let boxCount=0;
  function boxes(start,end){
    const out=[];
    for(let p=start;p<end;){
      valid(p+8<=end&&++boxCount<65536);
      const id=text(b,p+4,4);let length=uint(b,p),header=8;
      if(length===1){valid(p+16<=end);length=uint64(b,p+8);header=16;}
      if(!length){valid(id==='mdat');length=end-p;}
      valid(length>=header&&p+length<=end);
      out.push({id,offset:p,start:p+header,end:p+length});p+=length;
    }
    return out;
  }
  const children=box=>boxes(box.start,box.end);
  function times(box){
    const p=box.start,v=b[p];valid((v===0||v===1)&&box.end-p>=(v?32:20));
    const scale=uint(b,p+(v?20:12)),offset=p+(v?24:16);
    const unknown=uint(b,offset)===0xffffffff&&(!v||uint(b,offset+4)===0xffffffff);
    const duration=unknown?0:v?uint64(b,offset):uint(b,offset);
    valid(scale>0&&1000*duration/scale<=encodedLimit);return scale;
  }
  function descriptor(p,end,tag){
    valid(p<end&&b[p++]===tag);let length=0;
    for(let i=0;i<4;i++){
      valid(p<end);const n=b[p++];length=128*length+(n&127);
      if(!(n&128)){valid(p+length<=end);return {start:p,end:p+length};}
    }
    valid(false);
  }
  function aacSampleDescription(stsd){
    const p=stsd.start;valid(p+8<=stsd.end&&uint(b,p+4)===1);
    const entries=boxes(p+8,stsd.end);valid(entries.length===1);
    const sample=one(entries,'mp4a'),s=sample.start;
    valid(s+28<=sample.end&&word(b,s+6)===1&&word(b,s+8)===0&&[1,2].includes(word(b,s+16)));
    const config=one(boxes(s+28,sample.end),'esds');
    const es=descriptor(config.start+4,config.end,3);
    valid(es.start+3<=es.end&&!(b[es.start+2]&0xe0)); // no external URL or dependency
    const dec=descriptor(es.start+3,es.end,4);
    valid(dec.start+13<=dec.end&&b[dec.start]===0x40&&b[dec.start+1]>>2===5);
    const asc=descriptor(dec.start+13,dec.end,5);
    valid(asc.start+2<=asc.end&&[2,5,29].includes(b[asc.start]>>3)); // AAC-LC or HE-AAC
  }
  const root=boxes(0,b.length);
  valid(root[0]?.id==='ftyp'&&root.every(x=>['ftyp','moov','mdat','moof','free','wide','mfra','sidx','styp'].includes(x.id)));
  const brand=one(root,'ftyp');valid(brand.end-brand.start>=8&&brand.end-brand.start<=256&&(brand.end-brand.start)%4===0);
  for(const box of root){
    if(box.id==='free'||box.id==='wide')valid(b.subarray(box.start,box.end).every(n=>n===0));
  }
  const moov=children(one(root,'moov'));times(one(moov,'mvhd'));
  const trak=children(one(moov,'trak')),tkhd=one(trak,'tkhd');
  valid(tkhd.end-tkhd.start>=32);
  const track=uint(b,tkhd.start+(b[tkhd.start]===1?20:12));valid(track>0);
  const mdia=children(one(trak,'mdia')),handler=one(mdia,'hdlr');
  valid(handler.end-handler.start>=12&&text(b,handler.start+8,4)==='soun');
  const scale=times(one(mdia,'mdhd'));
  const minf=children(one(mdia,'minf')),dref=one(children(one(minf,'dinf')),'dref');
  valid(dref.end-dref.start===20&&uint(b,dref.start+4)===1&&uint(b,dref.start+8)===12&&text(b,dref.start+12,4)==='url '&&uint(b,dref.start+16)===1);
  const table=children(one(minf,'stbl'));aacSampleDescription(one(table,'stsd'));
  const size=one(table,'stsz'),time=one(table,'stts');
  valid(size.end-size.start>=12&&time.end-time.start>=8);
  const fixed=uint(b,size.start+4),samples=uint(b,size.start+8),periods=uint(b,time.start+4);
  valid(samples<=20000&&size.end-size.start===12+(fixed?0:samples*4)&&time.end-time.start===8+periods*8);
  const sizeOfSample=i=>fixed||uint(b,size.start+12+i*4);
  let bytes=0,ticks=0,timed=0;
  for(let i=0;i<samples;i++){
    const n=sizeOfSample(i);valid(n>0&&n<=8192);bytes+=n;
  }
  const spans=[];
  if(samples){
    const offsets=table.filter(x=>x.id==='stco'||x.id==='co64');valid(offsets.length===1);
    const chunk=offsets[0],map=one(table,'stsc');
    valid(chunk.end-chunk.start>=8&&map.end-map.start>=8);
    const width=chunk.id==='stco'?4:8,count=uint(b,chunk.start+4),rules=uint(b,map.start+4);
    valid(count>0&&count<=samples&&chunk.end-chunk.start===8+count*width&&rules>0&&rules<=count&&map.end-map.start===8+rules*12);
    let i=0;
    for(let r=0;r<rules;r++){
      const row=map.start+8+r*12,first=uint(b,row),perChunk=uint(b,row+4),next=r+1===rules?count+1:uint(b,row+12);
      valid((r||first===1)&&first>0&&next>first&&next<=count+1&&perChunk>0&&uint(b,row+8)===1);
      for(let j=first;j<next;j++){
        const p=chunk.start+8+(j-1)*width,start=width===4?uint(b,p):uint64(b,p);
        valid(perChunk<=samples-i);let end=start;
        for(let k=0;k<perChunk;k++)end+=sizeOfSample(i++);
        spans.push({start,end});
      }
    }
    valid(i===samples);
  }
  for(let i=0;i<periods;i++){
    const count=uint(b,time.start+8+i*8),delta=uint(b,time.start+12+i*8);
    valid(count>0&&delta>0);timed+=count;ticks+=count*delta;
  }
  valid(timed===samples);
  const fragments=root.filter(x=>x.id==='moof');
  if(fragments.length){
    const defaults=one(children(one(moov,'mvex')),'trex');
    valid(defaults.end-defaults.start>=24&&uint(b,defaults.start+4)===track);
    for(const frag of fragments){
      const traf=children(one(children(frag),'traf')),head=one(traf,'tfhd');
      valid(head.end-head.start>=8&&uint(b,head.start+4)===track);
      const flags=uint(b,head.start)&0xffffff;
      const dataBase=flags&1?uint64(b,head.start+8):frag.offset;
      let at=head.start+8+((flags&1)?8:0)+((flags&2)?4:0);
      const skip=(flags&8?4:0)+(flags&16?4:0)+(flags&32?4:0);
      valid(at+skip===head.end);
      const duration=flags&8?uint(b,at):uint(b,defaults.start+12);if(flags&8)at+=4;
      const sampleSize=flags&16?uint(b,at):uint(b,defaults.start+16);
      const base=traf.find(x=>x.id==='tfdt');
      let decodeTime=ticks;
      if(base){valid(base.end-base.start===(b[base.start]===1?12:8));decodeTime=b[base.start]===1?uint64(b,base.start+4):uint(b,base.start+4);}
      const runs=traf.filter(x=>x.id==='trun');valid(runs.length>0);
      let dataEnd=dataBase;
      for(const run of runs){
        valid(run.end-run.start>=8);const f=uint(b,run.start)&0xffffff,n=uint(b,run.start+4);
        let p=run.start+8+(f&1?4:0)+(f&4?4:0);
        const stride=(f&256?4:0)+(f&512?4:0)+(f&1024?4:0)+(f&2048?4:0);
        valid(n>0&&timed+n<=20000&&p+n*stride===run.end);
        const start=f&1?dataBase+(uint(b,run.start+8)|0):dataEnd;
        dataEnd=start;
        for(let i=0;i<n;i++,p+=stride){
          const delta=f&256?uint(b,p):duration,length=f&512?uint(b,p+(f&256?4:0)):sampleSize;
          valid(delta>0&&length>0&&length<=8192);
          ticks+=delta;decodeTime+=delta;bytes+=length;dataEnd+=length;
        }
        spans.push({start,end:dataEnd});
        timed+=n;valid(decodeTime*1000/scale<=encodedLimit);
      }
    }
  }
  const media=root.filter(x=>x.id==='mdat');
  valid(timed>0&&ticks>0&&ticks*1000/scale<=encodedLimit&&bytes===media.reduce((sum,x)=>sum+x.end-x.start,0));
  spans.sort((a,b)=>a.start-b.start);
  let i=0;
  for(const box of media){
    let offset=box.start;
    while(i<spans.length&&spans[i].start===offset&&spans[i].end<=box.end)offset=spans[i++].end;
    valid(offset===box.end);
  }
  valid(i===spans.length);
}

const ebmlHeader=0x1a45dfa3,segment=0x18538067,info=0x1549a966,tracks=0x1654ae6b,entry=0xae,cluster=0x1f43b675;
const segmentChildren=[info,tracks,cluster,0x114d9b74,0x1c53bb6b,0x1254c367];
function verifyOpus(b){
  let elements=0,track=0,scale=1000000,duration,packetTime=0,prevTime=-Infinity,latestTime=0;
  function vint(p,end,id=false){
    valid(p<end&&b[p]);let mask=128,len=1;
    while(!(mask&b[p])){mask>>=1;len++;}
    valid(len<=(id?4:8)&&p+len<=end);
    let n=id?b[p]:b[p]&(mask-1),unknown=!id&&n===mask-1;
    for(let i=1;i<len;i++){n=n*256+b[p+i];unknown=unknown&&b[p+i]===255;}
    valid(unknown||Number.isSafeInteger(n));return {n:unknown?-1:n,next:p+len};
  }
  function element(p,end){
    valid(++elements<=50000);
    const id=vint(p,end,true),size=vint(id.next,end);
    const unknown=size.n===-1,stop=unknown?end:size.next+size.n;
    valid(stop<=end&&(!unknown||[segment,cluster].includes(id.n)));
    return {id:id.n,start:size.next,end:stop,unknown};
  }
  function number(x){
    valid(x.end>x.start&&x.end-x.start<=8);let n=0;
    for(let i=x.start;i<x.end;i++)n=256*n+b[i];
    valid(Number.isSafeInteger(n));return n;
  }
  function float(x){
    const len=x.end-x.start,v=new DataView(b.buffer,b.byteOffset+x.start,len);
    valid(len===4||len===8);const n=len===4?v.getFloat32(0):v.getFloat64(0);valid(Number.isFinite(n));return n;
  }
  function children(x){
    const items=[];
    for(let p=x.start;p<x.end;){const child=element(p,x.end);items.push(child);p=child.end;}
    return items;
  }
  function packet(x,base){
    const channel=vint(x.start,x.end);valid(channel.n===track&&channel.next+4<x.end);
    const p=channel.next,flags=b[p+2];valid(!(flags&6)); // browser Opus is not container-laced
    const relative=(word(b,p)<<16)>>16,stamp=(base+relative)*scale/1e6;
    const toc=b[p+3],config=toc>>3,form=toc&3;
    const frame=config>=16?2.5*(2**(config&3)):config<12?[10,20,40,60][config&3]:10*(1+(config&1));
    const count=form===0?1:form===3?(b[p+4]&63):2;
    const ms=frame*count;valid(ms>0&&ms<=120&&stamp>=-120&&stamp>=prevTime);
    valid(x.end-(p+3)<=1275*count+512);
    packetTime+=ms;latestTime=Math.max(latestTime,stamp+ms);prevTime=stamp;
    valid(packetTime<=encodedLimit&&latestTime<=encodedLimit);
  }
  const header=element(0,b.length);valid(header.id===ebmlHeader);
  const doc=one(children(header),0x4282);valid(doc.end-doc.start===4&&text(b,doc.start,4)==='webm');
  const seg=element(header.end,b.length);valid(seg.id===segment&&seg.end===b.length);
  let sawInfo=false,sawTracks=false;
  for(let at=seg.start;at<seg.end;){
    const x=element(at,seg.end);at=x.end;
    valid(segmentChildren.includes(x.id)||x.id===0xec||x.id===0xbf);
    if(x.id===info){
      valid(!sawInfo&&!sawTracks);sawInfo=true;
      const items=children(x),unit=items.find(v=>v.id===0x2ad7b1),time=items.find(v=>v.id===0x4489);
      if(unit)scale=number(unit);valid(scale>0);
      if(time){duration=float(time)*scale/1e6;valid(duration>=0&&duration<=encodedLimit);}
    }else if(x.id===tracks){
      valid(sawInfo&&!sawTracks);sawTracks=true;
      const items=children(one(children(x),entry)),codec=one(items,0x86),privateData=one(items,0x63a2);
      track=number(one(items,0xd7));
      valid(track>0&&number(one(items,0x83))===2&&codec.end-codec.start===6&&text(b,codec.start,6)==='A_OPUS');
      valid(!items.some(v=>[0xe0,0x6d80].includes(v.id))&&privateData.end-privateData.start===19&&text(b,privateData.start,8)==='OpusHead');
      const channels=b[privateData.start+9];valid([1,2].includes(channels)&&b[privateData.start+8]===1&&b[privateData.start+18]===0);
      const audio=children(one(items,0xe1)),channel=audio.find(v=>v.id===0x9f);
      valid((channel?number(channel):1)===channels);
    }else if(x.id===cluster){
      valid(sawTracks);let base=null;
      for(let p=x.start;p<x.end;){
        const c=element(p,x.end);
        // In a streaming recording the next segment child terminates an unsized cluster.
        if(x.unknown&&segmentChildren.includes(c.id)){at=p;break;}
        if(c.id===0xe7){valid(base===null);base=number(c);}
        else if(c.id===0xa3||c.id===0xa0){
          valid(base!==null);packet(c.id===0xa3?c:one(children(c),0xa1),base);
        }else valid([0xe8,0xec,0xbf,0xa7,0xab].includes(c.id));
        p=c.end;
      }
    }else valid(x.end-x.start<=65536);
  }
  valid(packetTime>0);
  if(duration!==undefined)valid(Math.abs(duration-latestTime)<=250);
}

export function inspectVoiceFormat(buffer,declaredMime){
  const b=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer);
  valid(b.length>16&&b.length<=voiceByteLimit&&typeof declaredMime==='string');
  const mime=declaredMime.split(';')[0].trim().toLowerCase();
  if(mime==='audio/mp4')verifyAac(b);
  else if(mime==='audio/webm')verifyOpus(b);
  else valid(false);
  return mime;
}
