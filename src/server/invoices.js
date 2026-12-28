import {inspectObject,openInspectedObject} from './inspected-files.js';
import { Zip, ZipPassThrough } from 'fflate';
import { validDay } from '../shared.js';
import { invoiceExportLimits,invoiceLocationDetail } from '../collections.js';
import { check,list,str } from './common.js';
import { attachFiles,uuid } from './media.js';

const readyInvoices = "e.kind='invoices' AND e.status='ready'";
const joinFiles = ' JOIN board_uploads f ON f.entry_id=e.id AND f.object_key IS NOT NULL ';

export async function invoiceFolders(db,v) {
  const rows=await list(db.prepare('SELECT e.branch,COUNT(DISTINCT e.id) AS documents,COUNT(f.id) AS files,MAX(e.day) AS last_day FROM board_entries e'+joinFiles+'WHERE '+readyInvoices+' AND e.workspace=? GROUP BY e.branch').bind(v.active_format));
  return {folders:v.locations.map(({id})=>rows.find(r=>r.branch===id)||{branch:id,documents:0,files:0,last_day:null})};
}

// SQLite's built-in NOCASE only folds ASCII. Match literal Cyrillic and Latin letters in both cases.
function searchPattern(text) {
  const escape={'[':'[[]','?':'[?]','*':'[*]'};
  return '*'+Array.from(text,ch=>{
    if(escape[ch])return escape[ch];
    const upper=ch.toUpperCase(),lower=ch.toLowerCase();
    return upper!==lower&&upper.length===1&&lower.length===1?'['+lower+upper+']':ch;
  }).join('')+'*';
}

function fileFormat(alias,format){
  if(!format)return '';
  check(['photo','pdf'].includes(format),'Выберите формат документа.');
  return ' AND '+alias+(format==='pdf'?".mime='application/pdf'":".mime LIKE 'image/%'");
}

function invoiceFilter(params,v) {
  check(v.locations.some(b=>b.id===params.branch),'Выберите точку для накладных.');
  const parts=[readyInvoices,'e.branch=?','e.workspace=?'],args=[params.branch,v.active_format];
  for(const [field,op] of [['from','>='],['to','<=']]){
    if(!params[field])continue;
    check(validDay(params[field]),'Выберите правильную дату.');
    parts.push('e.day'+op+'?');args.push(params[field]);
  }
  check(!params.from||!params.to||params.from<=params.to,'Начальная дата должна быть раньше конечной или совпадать с ней.');
  const format=fileFormat('x',params.format);
  if(format)parts.push('EXISTS(SELECT 1 FROM board_uploads x WHERE x.entry_id=e.id'+format+')');
  const query=str(params.q,100,false);
  if(query){
    const pattern=searchPattern(query);
    parts.push('(e.title GLOB ? OR e.body GLOB ? OR EXISTS(SELECT 1 FROM board_uploads x WHERE x.entry_id=e.id'+format+' AND x.name GLOB ?))');
    args.push(pattern,pattern,pattern);
  }
  return {where:parts.join(' AND '),args};
}

export async function invoiceArchive(db,params,v) {
  const {where,args}=invoiceFilter(params,v);
  let page=where;
  const pageArgs=[...args];
  if(params.cursor){
    const [day,stamp,id,...rest]=params.cursor.split('.');
    check(!rest.length&&validDay(day)&&/^\d{10,16}$/.test(stamp),'Неизвестная страница.');
    page+=' AND (e.day,e.created_at,e.id)<(?,?,?)';pageArgs.push(day,Number(stamp),uuid(id));
  }
  const rows=db.prepare("SELECT e.id,e.signature AS revision,e.kind,CASE WHEN e.area IN ('paid','unpaid') THEN e.area END AS payment,e.branch,e.day,e.title,e.body,e.author,e.created_at,COALESCE(NULLIF(trim(r.full_name),''),m.name) AS author_name FROM board_entries e JOIN members m ON m.id=e.author LEFT JOIN staff_registration r ON r.member_id=m.id WHERE "+page+' ORDER BY e.day DESC,e.created_at DESC,e.id DESC LIMIT 25').bind(...pageArgs);
  const summary=db.prepare('SELECT COUNT(DISTINCT e.id) AS documents,COUNT(f.id) AS files,COALESCE(SUM(f.size),0) AS bytes FROM board_entries e'+joinFiles+'WHERE '+where+fileFormat('f',params.format)).bind(...args);
  const batch=await db.batch(params.cursor?[rows]:[rows,summary]);
  const found=batch[0].results,entries=found.slice(0,24);
  await attachFiles(db,entries);
  if(params.format)for(const e of entries)e.files=e.files.filter(f=>params.format==='pdf'?f.mime==='application/pdf':f.mime.startsWith('image/'));
  const last=entries.at(-1);
  return {entries,summary:batch[1]?.results[0],cursor:found.length>24?[last.day,last.created_at,last.id].join('.'):null};
}

function safeName(name) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g,'_').replace(/^[. ]+|[. ]+$/g,'').slice(0,150)||'Документ';
}

// Feed one R2 chunk per pull. ZIP stores the original photos and PDFs without recompression.
async function* zipFiles(files,bucket,single) {
  const chunks=[];
  const zip=new Zip((error,bytes)=>{if(error)throw error;chunks.push(bytes);});
  try{
    for(const f of files){
      const object=await openInspectedObject(bucket,f.verified);
      check(object,'Один из файлов больше недоступен.',404);
      const folder=single?'':f.day+'/'+safeName(f.title||'Накладная')+'_'+f.entry_id+'/';
      const entry=new ZipPassThrough(folder+String(f.position+1).padStart(2,'0')+'-'+safeName(f.name));
      zip.add(entry);
      const reader=object.body.getReader();
      try{
        while(true){
          const {done,value}=await reader.read();
          entry.push(done?new Uint8Array():value,done);
          while(chunks.length)yield chunks.shift();
          if(done)break;
        }
      }finally{await reader.cancel();reader.releaseLock();}
    }
    zip.end();
    while(chunks.length)yield chunks.shift();
  }finally{zip.terminate();}
}

export async function downloadInvoices(env,params,v) {
  check(env.BUCKET,'Файловое хранилище временно недоступно.',503);
  const {where,args}=invoiceFilter(params,v);
  const single=Boolean(params.id),limit=invoiceExportLimits;
  if(single)args.push(uuid(params.id));
  const files=await list(env.DB.prepare('SELECT f.id,e.id AS entry_id,e.day,e.title,e.kind,e.workspace,f.name,f.mime,f.size,f.position,f.object_key FROM board_entries e'+joinFiles+'WHERE '+where+fileFormat('f',params.format)+(single?' AND e.id=?':'')+' ORDER BY e.day DESC,e.id,f.position LIMIT ?').bind(...args,limit.files+1));
  check(files.length,'Документы для скачивания не найдены.',404);
  check(files.length<=limit.files&&files.reduce((sum,f)=>sum+f.size,0)<=limit.bytes,'Для одного ZIP выберите меньше файлов или сократите период.',413);
  // Validate every entry before a ZIP response can start. Open each pinned
  // object again while streaming so a replacement cannot enter the archive.
  for(const file of files)file.verified=await inspectObject(env,file);
  const generator=zipFiles(files,env.BUCKET,single);
  const stream=new ReadableStream({
    async pull(controller){
      const {done,value}=await generator.next();
      if(done)controller.close();else controller.enqueue(value);
    },
    cancel(){return generator.return();}
  });
  const name=(single?files[0].day+' '+safeName(files[0].title||'Накладная'):'Накладные '+safeName(invoiceLocationDetail(v.locations.find(b=>b.id===params.branch))))+'.zip';
  return new Response(stream,{headers:{
    'Content-Type':'application/zip','Content-Disposition':"attachment; filename=\"okta-invoices.zip\"; filename*=UTF-8''"+encodeURIComponent(name).replace(/'/g,'%27'),
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'
  }});
}
