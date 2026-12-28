// Temporary storage adapter for the single-process v167 host. Use as the base
// BUCKET below the worker's segmentedBucket and all its normal ACL checks.
import {s3Bucket} from '/srv/okta-desk/current/dist/reg-ru/s3.mjs';
import {constants as fs} from 'node:fs';
import {open,lstat,mkdir,readFile,link,unlink,statfs} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import path from 'node:path';

const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const valid=new RegExp('^(chat/'+uuid+'|files/'+uuid+'/'+uuid+')$');
const maxBytes=170*1024*1024,reserve=8*1024**3;
let allocated=0;
const pending=new Map();
function requireSafe(value){if(!value)throw Error('Storage bridge refused unsafe operation');}
function serialize(file,task){
  const operation=(pending.get(file)||Promise.resolve()).catch(()=>{}).then(task);
  pending.set(file,operation);
  return operation.finally(()=>{if(pending.get(file)===operation)pending.delete(file);});
}
async function privateDir(dir){
  const st=await lstat(dir);
  requireSafe(st.isDirectory()&&st.uid===process.geteuid()&&(st.mode&0o777)===0o700);
  return st;
}
async function syncDir(dir){
  const fd=await open(dir,fs.O_RDONLY|fs.O_DIRECTORY|fs.O_NOFOLLOW);
  try{await fd.sync();}finally{await fd.close();}
}
// Restoring a byte-identical backup can change the inode and timestamps.
// Keep the manifest version stable. Inode and times are only cache hints.
const hashes=new Map();
async function metadata(fd,hash){
  const st=await fd.stat({bigint:true});
  requireSafe(st.isFile()&&st.uid===BigInt(process.geteuid())&&(st.mode&0o777n)===0o600n&&st.size>0n&&st.size<=BigInt(maxBytes));
  const size=Number(st.size);
  const mark=[st.dev,st.ino,st.ctimeNs,st.mtimeNs,st.size].join('-');
  let tag=hashes.get(mark);
  if(!tag){
    if(!hash){
      hash=createHash('sha256');
      const buf=Buffer.allocUnsafe(Math.min(size,128*1024));
      for(let pos=0;pos<size;){
        const {bytesRead}=await fd.read(buf,0,Math.min(size-pos,buf.length),pos);
        requireSafe(bytesRead>0);hash.update(buf.subarray(0,bytesRead));pos+=bytesRead;
      }
    }
    tag='local-'+hash.digest('hex');
    if(hashes.size>=512)hashes.delete(hashes.keys().next().value);
    hashes.set(mark,tag);
  }
  return {version:tag,etag:tag,size};
}
async function localHead(file){
  let fd;
  try{fd=await open(file,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);return await metadata(fd);}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
  finally{await fd?.close();}
}
async function readLocal(file,{range,onlyIf}={}){
  const fd=await open(file,fs.O_RDONLY|fs.O_NOFOLLOW);
  try{
    const meta=await metadata(fd);
    if(onlyIf?.etagMatches&&onlyIf.etagMatches!==meta.etag){await fd.close();return null;}
    if(range)requireSafe(Number.isSafeInteger(range.offset)&&range.offset>=0&&Number.isSafeInteger(range.length)&&range.length>0&&range.offset+range.length<=meta.size);
    const body=Readable.toWeb(fd.createReadStream(range?{start:range.offset,end:range.offset+range.length-1}:{}));
    return {...meta,body,arrayBuffer:()=>new Response(body).arrayBuffer()};
  }catch(e){await fd.close();throw e;}
}
async function writeLocal(dir,file,body,declaredSize,checkLease){
  const stream=body instanceof ReadableStream;
  requireSafe(stream||body instanceof ArrayBuffer||ArrayBuffer.isView(body));
  const size=declaredSize??(stream?undefined:body.byteLength);
  const ceiling=size??maxBytes; // Forwarded chat bodies may be streams without a length.
  requireSafe(Number.isSafeInteger(ceiling)&&ceiling>0&&ceiling<=maxBytes);
  if(!stream)requireSafe(size===body.byteLength);
  const temp=path.join(dir,'.'+randomUUID()+'.part');
  const disk=await statfs(dir);
  const reservation=Math.ceil(ceiling/disk.bsize)*disk.bsize+65536;
  requireSafe(disk.bavail*disk.bsize>=reserve+allocated+reservation);
  allocated+=reservation;
  try{
    const fd=await open(temp,'wx',0o600);
    try{
      const hash=createHash('sha256');
      let written=0;
      const chunks=stream?body:[body instanceof ArrayBuffer?new Uint8Array(body):new Uint8Array(body.buffer,body.byteOffset,body.byteLength)];
      for await(const chunk of chunks){
        requireSafe(chunk instanceof Uint8Array&&written+chunk.byteLength<=ceiling);
        hash.update(chunk);
        for(let offset=0;offset<chunk.byteLength;){
          const {bytesWritten}=await fd.write(chunk,offset,chunk.byteLength-offset);
          requireSafe(bytesWritten>0);offset+=bytesWritten;written+=bytesWritten;
        }
      }
      requireSafe(written>0&&(size===undefined||size===written));
      await fd.sync();
      const meta=await metadata(fd,hash);
      requireSafe(meta.size===written);
      await checkLease();
      // Same filesystem, atomic no-clobber publication. Never replace a live attachment.
      await link(temp,file);
      await syncDir(dir);
      return meta;
    }finally{
      try{await fd.close();}finally{await unlink(temp);}
    }
  }finally{allocated-=reservation;}
}

export async function bridge(source,db,send=fetch){
  const state=source.OKTA_DATA_DIR;
  requireSafe(path.isAbsolute(state));
  const parent=await privateDir(state);
  const identity=JSON.stringify([source.OKTA_S3_ENDPOINT,source.OKTA_S3_REGION,source.OKTA_S3_BUCKET]);
  requireSafe(await readFile(path.join(state,'storage-backend.json'),'utf8')===identity);
  const root=source.OKTA_S3_ENDPOINT+'/'+source.OKTA_S3_BUCKET;
  const dir=path.join(state,'pending-attachments-v1');
  const remote=s3Bucket(source,send);
  let online=false,denied=false,cleaned=false;
  // verify() checks versioning and lifecycle before PUT, deletes its own
  // random probe in finally, and validates all access controls on success.
  const probe=s3Bucket(source,async req=>{
    const response=await send(req);
    if(req.method==='PUT'&&response.status===403){
      const error=(await response.clone().text()).trim();
      denied=error==='AccessDenied'||/<Code>\s*AccessDenied\s*<\/Code>/.test(error);
    }
    if(req.method==='DELETE'&&[200,204,404].includes(response.status))cleaned=true;
    return response;
  });
  try{await probe.verify();online=true;}
  catch(error){if(!denied||!cleaned)throw error;}
  await mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const first=await privateDir(dir);
  requireSafe(first.dev===parent.dev);
  await syncDir(state);
  async function location(key){
    requireSafe(typeof key==='string'&&valid.test(key));
    const st=await privateDir(dir);
    requireSafe(st.dev===first.dev&&st.ino===first.ino);
    return path.join(dir,key.replaceAll('/','_'));
  }
  async function forbidAnonymous(url,method){
    const res=await send(new Request(url,{method,redirect:'error',signal:AbortSignal.timeout(10000)}));
    await res.body?.cancel();
    requireSafe([401,403,404].includes(res.status));
  }
  if(!online){
    // Use a pre-existing, non-buffered attachment. Read only object metadata.
    let seq=0;
    for(;;){
      const row=await db.prepare("SELECT object_key,size,message_seq FROM chat_files WHERE message_seq>? AND object_key LIKE 'chat/%' ORDER BY message_seq LIMIT 1").bind(seq).first();
      requireSafe(row&&row.message_seq>seq);
      seq=row.message_seq;
      const key=row.object_key;
      if(await localHead(await location(key)))continue;
      const meta=await remote.head(key);
      if(!meta)continue;
      requireSafe(meta.size===row.size);
      await forbidAnonymous(root+'/'+key,'HEAD');
      await forbidAnonymous(root+'?list-type=2&max-keys=0','GET');
      break;
    }
  }
  let verifying;
  function verify(){
    return verifying??=remote.verify().then(()=>{
      if(!online)console.log('STORAGE_REMOTE_WRITES_READY');
      online=true;
    }).finally(()=>{verifying=undefined;});
  }
  if(!online){
    console.warn('STORAGE_PRIVATE_BUFFER_ACTIVE');
    const retry=()=>setTimeout(()=>verify().catch(retry),300000).unref();
    retry();
  }
  return {
    verify,
    async head(key){
      const file=await location(key);
      return serialize(file,async()=>await localHead(file)??remote.head(key));
    },
    async get(key,options){
      const file=await location(key);
      return serialize(file,async()=>await localHead(file)?readLocal(file,options):remote.get(key,options));
    },
    async put(key,body,options={}){
      const file=await location(key);
      return serialize(file,async()=>{
        requireSafe(!await localHead(file));
        if(online)return remote.put(key,body,options);
        // Only new user attachments have a live database lease. The bot
        // wrapping key and Drive credentials must never share the DB disk.
        const checkLease=async()=>requireSafe(await db.prepare('SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>?').bind(key,Date.now()).first());
        await checkLease();
        requireSafe(!await remote.head(key));
        return writeLocal(dir,file,body,options.declaredSize,checkLease);
      });
    },
    async delete(input){
      const keys=[...new Set(Array.isArray(input)?input:[input])];
      const files=await Promise.all(keys.map(location));
      for(const [index,file] of files.entries()){
        await serialize(file,async()=>{
          if(await localHead(file)){await unlink(file);await syncDir(dir);return;}
          if(await remote.head(keys[index]))await remote.delete(keys[index]);
        });
      }
    }
  };
}
