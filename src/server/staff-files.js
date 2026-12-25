import {checkedMaterial,inspectObject,openInspectedObject} from './inspected-files.js';
import {canDo,canDownloadWorkFiles,materialAreas} from '../roles.js';
import {ApiError,check,json} from './common.js';
import {maxScanPixels,scanPreview} from './scan-preview.js';
import {attachmentRecord,serveUpload,rangeFor} from './media.js';

// An authorized player must receive the media to display it. Keep file exports and
// document originals separate from that inline presentation.
function inlineRequest(req,mime) {
  const dest=req.headers.get('Sec-Fetch-Dest');
  const expected=mime.startsWith('image/')?'image':mime.startsWith('video/')?'video':null;
  check(expected&&req.headers.get('Sec-Fetch-Site')!=='cross-site'&&!new URL(req.url).searchParams.has('download')&&req.headers.get('Sec-Fetch-Mode')!=='navigate'&&
    (!dest||dest===expected||dest==='empty'),'Доступен только просмотр внутри приложения.',403);
}
export async function staffAttachment(req,env,id,viewer,preview){
  const f=await attachmentRecord(env.DB,id,viewer.active_format);
  if(f.kind==='training')check(materialAreas(viewer,'training').includes(f.area),'Уроки этого направления закрыты для вашей роли.',403);
  if(preview)inlineRequest(req,f.mime);
  else check(!['training','guide-media'].includes(f.kind)?canDownloadWorkFiles(viewer):canDo(viewer,'files.download'),'Скачивание оригинала закрыто для вашей роли.',403);
  const response=await serveUpload(req,env,id,viewer.active_format,f);
  if(preview){
    response.headers.set('Cross-Origin-Resource-Policy','same-origin');
    response.headers.set('Content-Disposition','inline');
  }
  return response;
}
export async function materialFile(req,env,id,viewer,preview){
  const row=await env.DB.prepare('SELECT file_name,file_type FROM materials WHERE id=? AND workspace=?').bind(id,viewer.active_format).first();
  check(row?.file_type,'Файл не найден.',404);
  if(preview)inlineRequest(req,row.file_type);
  else check(canDo(viewer,'files.download'),'Скачивание оригинала закрыто для вашей роли.',403);
  const raw=await env.DB.prepare('SELECT f.contents FROM files f JOIN materials m ON m.id=f.material_id WHERE m.id=? AND m.workspace=? AND m.file_name=? AND m.file_type=?').bind(id,viewer.active_format,row.file_name,row.file_type).first('contents');
  check(raw,'Файл не найден.',404);
  return materialResponse(req,row,raw,preview);
}
export async function botMaterialFile(req,db,id,workspace,guides,checklists){
  const row=await db.prepare(`SELECT m.file_name,m.file_type,f.contents FROM materials m JOIN files f ON f.material_id=m.id
    WHERE m.id=? AND m.workspace=? AND ((m.kind='guide' AND ?=1) OR (m.kind='checklist' AND ?=1))`)
    .bind(id,workspace,Number(guides),Number(checklists)).first();
  check(row?.contents&&row.file_type,'Файл не найден.',404);
  return materialResponse(req,row,row.contents,false);
}
async function materialResponse(req,row,raw,preview){
  const bytes=await checkedMaterial(row.file_name,row.file_type,raw);
  const headers={'Content-Type':row.file_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
    'Content-Disposition':preview?'inline':(row.file_type==='application/pdf'?'attachment':'inline')+"; filename*=UTF-8''"+encodeURIComponent(row.file_name)};
  const rawRange=req.headers.get('Range'),range=rawRange&&rangeFor(rawRange,bytes.length);
  headers['Accept-Ranges']='bytes';
  if(rawRange&&!range)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+bytes.length}});
  headers['Content-Length']=String(range?.length??bytes.length);
  if(range)headers['Content-Range']='bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+bytes.length;
  return new Response(req.method==='HEAD'?null:range?bytes.subarray(range.offset,range.offset+range.length):bytes,{status:range?206:200,headers});
}
export async function documentPage(env,viewer,params){
  const id=params.get('id'),source=params.get('source'),pageNumber=Number(params.get('page')||1);
  check(Number.isSafeInteger(pageNumber)&&pageNumber>0,'Некорректная страница.');
  let bytes;
  if(source==='material'){
    const row=await env.DB.prepare('SELECT f.contents,m.file_name,m.file_type FROM files f JOIN materials m ON m.id=f.material_id WHERE m.id=? AND m.workspace=? AND m.file_type=?').bind(id,viewer.active_format,'application/pdf').first();
    check(row,'Документ не найден.',404);
    bytes=await checkedMaterial(row.file_name,row.file_type,row.contents);
  }else{
    check(['training','invoices'].includes(source),'Неверный раздел.');
    const f=await attachmentRecord(env.DB,id,viewer.active_format);
    if(f.kind==='training')check(materialAreas(viewer,'training').includes(f.area),'Уроки этого направления закрыты для вашей роли.',403);
    check(f.kind===source&&f.mime==='application/pdf','Документ не найден.',404);
    check(env.BUCKET,'Файловое хранилище недоступно.',503);
    const object=await openInspectedObject(env.BUCKET,await inspectObject(env,f));
    check(object,'Документ не найден.',404);
    bytes=new Uint8Array(await object.arrayBuffer());
  }
  let pdf;
  try{
    const {getDocumentProxy,getResolvedPDFJS,registerImageDecoders}=await import('unpdf');
    registerImageDecoders();
    pdf=await getDocumentProxy(bytes,{isEvalSupported:false,useWasm:false,useWorkerFetch:false,disableFontFace:true,verbosity:0,maxImageSize:maxScanPixels,isOffscreenCanvasSupported:false,isImageDecoderSupported:false});
    check(pageNumber<=pdf.numPages,'Страница не найдена.',404);
    const page=await pdf.getPage(pageNumber),stream=page.streamTextContent().getReader();
    let text='';
    try{
      for(;;){
        const {value,done}=await stream.read();if(done)break;
        for(const item of value.items)if(typeof item.str==='string')text+=item.str+(item.hasEOL?'\n':' ');
        if(text.length>120000){text=text.slice(0,120000)+'…';break;}
      }
    }finally{await stream.cancel();}
    text=text.trim();
    let scan=null;
    if(!text)try{scan=await scanPreview(page,await getResolvedPDFJS());}catch{/* A missing image decoder must not hide the rest of the document. */}
    return json({page:pageNumber,pages:pdf.numPages,text,...scan&&{scan}});
  }catch(e){
    if(e instanceof ApiError)throw e;
    throw new ApiError(422,'Не удалось прочитать текст PDF. Откройте описание или обратитесь к автору.');
  }finally{if(pdf)await pdf.loadingTask.destroy();}
}
