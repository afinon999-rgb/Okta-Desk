import {newsStatement} from './bulletin.js';
import {mentionPageStatements} from './mentions.js';

export async function mobileHome(db,v){
  const viewer={id:v.id,name:v.name,role:v.profile?.title||v.role_label,format:v.active_format,
    access:v.staff_access,registration:v.needs_registration,approval:v.staff_approval};
  if(!v.staff_access||v.active_format!=='brew')return {viewer};
  const [count,mentions,news]=await db.batch([...mentionPageStatements(db,v,Number.MAX_SAFE_INTEGER,false,3),newsStatement(db,v.active_format,null,3)]);
  const item=row=>({seq:row.seq,topic_id:row.topic_id,topic:row.topic||row.topic_title,
    region:row.region,body:(row.body||row.file_name||row.material_title||'Прикреплённый материал').slice(0,250),
    author:row.author||row.name,created_at:row.created_at});
  return {viewer,mentions:{total:count.results[0].total,items:mentions.results.map(item)},news:news.results.slice(0,3).map(item)};
}
