import { createWriteStream } from 'node:fs';
import { mkdir,open,rename,rm,stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';

// Hosted requests use R2. In preview an atomic rename creates a new inode/version.
export function localBucket(folder) {
  function location(key) {
    if(!/^(?:files\/[a-f0-9-]+\/[a-f0-9-]+|chat\/[a-f0-9-]{36})$/.test(key))throw new Error('Invalid local file key');
    return path.join(folder,key);
  }
  const meta=s=>({size:Number(s.size),version:[s.ino,s.mtimeNs,s.size].join('-'),etag:[s.ino,s.mtimeNs,s.size].join('-')});
  return {
    async head(key){
      try{return meta(await stat(location(key),{bigint:true}));}catch(e){if(e.code==='ENOENT')return null;throw e;}
    },
    async put(key,body){
      const final=location(key),temp=final+'.'+randomUUID()+'.part';await mkdir(path.dirname(final),{recursive:true});
      try {
        await pipeline(body instanceof ArrayBuffer||ArrayBuffer.isView(body)?Readable.from([Buffer.from(body)]):Readable.fromWeb(body),createWriteStream(temp,{flags:'wx'}));
        await rename(temp,final);
      } finally {await rm(temp,{force:true});}
      return meta(await stat(final,{bigint:true}));
    },
    async get(key,options) {
      let fd;
      try{fd=await open(location(key),'r');}catch(e){if(e.code==='ENOENT')return null;throw e;}
      try{
        const m=meta(await fd.stat({bigint:true}));
        if(options?.onlyIf?.etagMatches&&m.etag!==options.onlyIf.etagMatches){await fd.close();return m;}
        const range=options?.range;
        const body=Readable.toWeb(fd.createReadStream(range?{start:range.offset,end:range.offset+range.length-1}:{}));
        return {...m,body,arrayBuffer:()=>new Response(body).arrayBuffer()};
      }catch(e){await fd.close();throw e;}
    },
    async delete(keys) {await Promise.all((Array.isArray(keys)?keys:[keys]).map(key=>rm(location(key),{force:true})));}
  };
}
