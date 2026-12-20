import {check} from './common.js';
export const segmentSize=8*1024*1024;
const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',keyPattern=new RegExp('^files/'+uuid+'/'+uuid+'$');
export const manifestId=key=>'segmented:'+key;
export function segmentedBucket(base,db){
  if(!base||base.segmented)return base;
  const known=new Map();
  async function manifest(key){
    const row=await db.prepare("SELECT body FROM board_entries WHERE id=? AND kind='segmented-file' AND branch=? AND status IN ('draft','ready')").bind(manifestId(key),key).first();
    if(!row)return null;
    const value=JSON.parse(row.body);
    check(Number.isSafeInteger(value.size)&&value.size>0&&value.size<=800*1024*1024&&Array.isArray(value.parts)&&value.parts.length<=100,'Повреждён манифест файла.',415);
    check(value.parts.every(p=>keyPattern.test(p.key)&&Number.isSafeInteger(p.size)&&p.size>0&&p.size<=segmentSize&&typeof p.version==='string'&&typeof p.etag==='string')&&value.parts.reduce((n,p)=>n+p.size,0)===value.size,'Повреждён манифест файла.',415);
    return value;
  }
  return {segmented:true,base,
    async head(key){const [m,h]=await Promise.all([manifest(key),base.head(key)]);if(h){if(known.size>128)known.clear();known.set(key,h);}return h?{...h,...m&&{size:m.size}}:null;},
    put:(...args)=>base.put(...args),
    async get(key,{range,onlyIf}={}){
      const m=await manifest(key),cached=known.get(key);
      if(!m&&(range&&range.length<=segmentSize||cached&&cached.size<=32*1024*1024&&onlyIf?.etagMatches===cached.etag||key.startsWith('chat/')))return base.get(key,{range,onlyIf});
      const head=await base.head(key);if(!head)return null;
      if(onlyIf?.etagMatches&&head.etag!==onlyIf.etagMatches)return head;
      const size=m?.size??head.size,meta={...head,size},start=range?.offset??0,length=range?.length??size;
      check(Number.isSafeInteger(start)&&Number.isSafeInteger(length)&&start>=0&&length>0&&start+length<=size,'Неверный диапазон.',416);
      let position=start,left=length,reader=null,readLength=0,received=0,canceled=false;
      async function close(){if(reader){const r=reader;reader=null;await r.cancel();r.releaseLock();}}
      const body=new ReadableStream({
        async pull(controller){
          try{
            if(!left){await close();controller.close();return;}
            if(!reader){
              let object=key,offset=position,version=head.version,etag=head.etag,objectSize=head.size,amount=Math.min(segmentSize,left);
              if(m){let baseOffset=0;const part=m.parts.find(p=>{if(position<baseOffset+p.size)return true;baseOffset+=p.size;return false;});check(part,'Сегмент файла недоступен.',415);object=part.key;offset=position-baseOffset;version=part.version;etag=part.etag;objectSize=part.size;amount=Math.min(amount,part.size-offset);}
              const got=await base.get(object,{range:{offset,length:amount},onlyIf:{etagMatches:etag}});
              if(canceled){await got?.body?.cancel();return;}
              if(!got?.body||got.etag!==etag||got.version!==version||got.size!==objectSize){await got?.body?.cancel();throw new Error('Версия сегмента изменилась.');}
              reader=got.body.getReader();readLength=amount;received=0;
            }
            const item=await reader.read();if(canceled)return;
            if(item.done){check(received===readLength,'Не удалось прочитать файл целиком.',415);await close();return;}
            check(received+item.value.byteLength<=readLength,'Размер сегмента изменился.',415);
            received+=item.value.byteLength;position+=item.value.byteLength;left-=item.value.byteLength;controller.enqueue(item.value);
            if(received===readLength)await close();
          }catch(error){await close();controller.error(error);}
        },async cancel(){canceled=true;await close();}
      },{highWaterMark:0});
      return {...meta,body,arrayBuffer:()=>new Response(body).arrayBuffer()};
    },
    async delete(keys){
      const batch=Array.isArray(keys),roots=batch?keys:[keys],manifests=await Promise.all(roots.map(manifest));
      const objects=[...new Set(roots.flatMap((key,i)=>[...(manifests[i]?.parts.map(p=>p.key)||[]),key]))];
      await base.delete(batch||manifests.some(Boolean)?objects:keys);
      for(let i=0;i<roots.length;i++){
        const key=roots[i],m=manifests[i];known.delete(key);
        if(m){await db.prepare('DELETE FROM voice_object_cleanup WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(m.parts.map(p=>p.key))).run();await db.prepare('DELETE FROM board_entries WHERE id=?').bind('upload:'+m.session).run();}
        await db.prepare("DELETE FROM board_entries WHERE id=? AND kind='segmented-file'").bind(manifestId(key)).run();
        await db.prepare('DELETE FROM file_inspections WHERE object_key=?').bind(key).run();
      }
    }
  };
}

const environments=new WeakMap();
export function mediaEnvironment(env){
  if(!env.BUCKET||env.BUCKET.segmented)return env;
  const bucket=segmentedBucket(env.BUCKET,env.DB);
  if(!Object.isFrozen(env)){env.BUCKET=bucket;return env;}
  const saved=environments.get(env);if(saved?.BUCKET.base===env.BUCKET)return saved;const next={...env,BUCKET:bucket};environments.set(env,next);return next;
}
