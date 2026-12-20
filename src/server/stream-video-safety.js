import {ApiError} from './common.js';
const invalid=()=>{throw new ApiError(415,'Файл повреждён или содержит неподдерживаемые элементы. Сохраните его в обычном формате и попробуйте ещё раз.','unsupported_file_structure');};
const requireValid=value=>{if(!value)invalid();};
// Same container rules as file-safety.js. Header pages stay bounded independently of media size.
export function pagedVideoReader(size,read){
  const pages=new Map(),width=8*1024*1024;
  async function bytes(offset,length){
    requireValid(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(length)&&length>=0&&length<=2048&&offset+length<=size);
    const result=new Uint8Array(length);let written=0;
    while(written<length){const at=offset+written,base=Math.floor(at/width)*width;
      if(!pages.has(base)){const page=await read(base,Math.min(width,size-base));requireValid(page.length===Math.min(width,size-base));if(pages.size===2)pages.delete(pages.keys().next().value);pages.set(base,page);}
      const page=pages.get(base),part=page.subarray(at-base,Math.min(page.length,at-base+length-written));result.set(part,written);written+=part.length;
    }return result;
  }
  return {size,byte:async p=>(await bytes(p,1))[0],u32:async p=>new DataView((await bytes(p,4)).buffer).getUint32(0),
    ascii:async(a,b)=>String.fromCharCode(...await bytes(a,b-a)),at:async(p,value)=>String.fromCharCode(...await bytes(p,value.length))===value};
}
export async function validateStreamVideo(size,mime,read){
  requireValid(size>0&&['video/mp4','video/quicktime','video/webm'].includes(mime));
  const reader=pagedVideoReader(size,read);
  if(mime==='video/webm')await webm(reader);else await isoMedia(reader,mime);
}
async function isoMedia(r,mime,clock){
  let nBoxes=0,brands=[],data=false,track=false,header=false,description=false,meta=false,items=false,offsets=false,primary=false;
  const nested=new Set(['moov','trak','mdia','minf','dinf','stbl','meta']);
  if(clock)for(const id of ['mvex','moof','traf'])nested.add(id);
  async function boxes(p,end,parent,depth){
    requireValid(depth<=5);
    while(p<end){
      requireValid(++nBoxes<=65536&&p+8<=end);let n=(await r.u32(p)),head=8;
      const id=(await r.ascii(p+4,p+8));
      if(n===1){requireValid(p+16<=end&&(await r.u32(p+8))===0);n=(await r.u32(p+12));head=16;}
      if(n===0)n=end-p;
      const start=p+head,next=p+n;requireValid(n>=head&&next<=end);
      if(!parent)requireValid(['ftyp','moov','mdat','free','skip','wide','uuid','meta','moof','mfra','sidx','styp','pdin','prft','emsg','pnot'].includes(id));
      if(id==='ftyp'){
        requireValid(!parent&&!brands.length&&next-start>=8&&(next-start)%4===0&&next-start<=1024);
        brands.push((await r.ascii(start,start+4)));for(let i=start+8;i<next;i+=4)brands.push((await r.ascii(i,i+4)));
      }
      if(id==='mdat'&&!parent||id==='idat'&&parent==='meta')data ||= next>start;
      if(id==='stsd'&&parent==='stbl'){
        requireValid(next-start>=16&&(await r.u32(start+4))>0);const size=(await r.u32(start+8));
        requireValid(size>=8&&start+8+size<=next);
        description ||= ['avc1','avc3','hev1','hvc1','mp4v','vp08','vp09','av01','jpeg','mjpg','apch','apcn','ap4h'].includes((await r.ascii(start+12,start+16)));
      }
      if(id==='dref'){
        requireValid(parent==='dinf'&&next-start>=8);let item=start+8;
        const count=(await r.u32(start+4));requireValid(count<=64);
        for(let i=0;i<count;i++){
          requireValid(item+12<=next);const size=(await r.u32(item));
          // Only self-contained entries: Chromium URL may have one NUL; Apple alias must have no payload.
          requireValid((await r.u32(item+8))===1&&((await r.at(item+4,'url '))&&(size===12||size===13&&item+13<=next&&(await r.byte(item+12))===0)||size===12&&(await r.at(item+4,'alis'))));
          item+=size;
        }
        requireValid(item===next);
      }
      if(id==='mvhd'&&parent==='moov'&&next-start>=20)header=true;
      if(id==='hdlr'&&parent==='mdia'&&next-start>=12&&(await r.at(start+8,'vide')))track=true;
      if(id==='iinf'&&parent==='meta'&&next-start>=6)items=true;
      if(id==='iloc'&&parent==='meta'&&next-start>=8)offsets=true;
      if(id==='pitm'&&parent==='meta'&&next-start>=6)primary=true;
      clock?.observe(id,start,next,parent);
      if(nested.has(id)){if(id==='meta')meta=true;await boxes(start+(id==='meta'&&!(mime.startsWith('video/')&&next-start>=8&&(await r.at(start+4,'hdlr')))?4:0),next,id,depth+1);}
      p=next;
    }
    requireValid(p===end);
  }
  await boxes(0,r.size,'',0);clock?.finish();
  if(mime.startsWith('image/')){
    const allowed=mime==='image/avif'?['avif','avis']:['heic','heix','hevc','hevx','mif1','msf1'];
    requireValid(data&&meta&&items&&offsets&&primary&&brands.some(x=>allowed.includes(x)));
  }else{
    requireValid(data&&track&&header&&description&&(mime==='video/quicktime'?(!brands.length||brands.some(x=>['qt  ','isom','mp42'].includes(x))):brands.some(x=>/^(isom|iso[2-9]|mp4[12v]|avc1|M4V |MSNV|dash|qt  |3gp.)$/.test(x))));
  }
}
async function webm(r,clock){
  let blocks=0,doc=false,segment=false,video=false,tracks=false,cluster=false,media=false,codec=false;
  async function vint(p,identifier){
    const start=(await r.byte(p));requireValid(start);let n=1,bit=128;
    while(!(start&bit)){bit>>=1;n++;}
    requireValid(n<=(identifier?4:8)&&p+n<=r.size);
    let value=identifier?start:start&(bit-1),unknown=!identifier&&value===bit-1;
    for(let i=1;i<n;i++){value=value*256+(await r.byte(p+i));unknown=unknown&&(await r.byte(p+i))===255;}
    requireValid(unknown||Number.isSafeInteger(value));return [unknown?-1:value,p+n];
  }
  async function walk(p,end,parent,depth,unknownSize=false){
    requireValid(depth<=5);
    while(p<end){
      requireValid(++blocks<=400000);
      const [id,sizePos]=await vint(p,true),[length,start]=await vint(sizePos,false);
      // A new segment-level element terminates a streaming, unknown-sized Cluster.
      if(unknownSize&&parent===0x1f43b675&&[0x1f43b675,0x1c53bb6b,0x1254c367,0x114d9b74,0x1549a966,0x1654ae6b].includes(id))return p;
      const next=length===-1?end:start+length;requireValid(length!==-1||[0x18538067,0x1f43b675].includes(id));
      requireValid(next<=end&&(parent!==0||[0x1a45dfa3,0x18538067,0xec].includes(id)));
      requireValid(![0x1941a469,0x61a7,0x4675,0x6d80].includes(id));
      if(id===0x86&&parent===0xae&&length<=12)codec ||= ['V_VP8','V_VP9','V_AV1'].includes((await r.ascii(start,next)));
      if(id===0x4282&&parent===0x1a45dfa3)doc=length===4&&(await r.at(start,'webm'));
      if(id===0x18538067){requireValid(!parent&&doc&&!segment);segment=true;}
      if(id===0x1654ae6b&&parent===0x18538067)tracks=true;
      if(id===0x83&&parent===0xae&&length===1&&(await r.byte(start))===1)video=true;
      if(id===0x1f43b675&&parent===0x18538067)cluster=true;
      if((id===0xa3&&parent===0x1f43b675||id===0xa1&&parent===0xa0)&&length>4)media=true;
      clock?.observe(id,start,next,parent);
      if((clock&&id===0x1549a966)||[0x1a45dfa3,0x18538067,0x1654ae6b,0xae,0x1f43b675,0xa0].includes(id))p=await walk(start,next,id,depth+1,length===-1);
      else p=next;
    }
    requireValid(p===end);return p;
  }
  await walk(0,r.size,0,0);clock?.finish();requireValid(doc&&segment&&tracks&&video&&codec&&cluster&&media);
}
