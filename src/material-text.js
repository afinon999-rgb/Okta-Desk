const prefix='OKTA-DOCUMENT/1\n';
export const materialColors={ink:'Основной',red:'Красный',green:'Зелёный',blue:'Синий',purple:'Фиолетовый'};
export const materialSizes={normal:'Обычный',small:'Мелкий',large:'Крупный',heading:'Заголовок'};
export const baseStyle={bold:false,size:'normal',color:'ink'};
const same=(a,b)=>a.bold===b.bold&&a.size===b.size&&a.color===b.color;
export function lessonFileLink(value){
  if(typeof value!=='string'||value.length>1500)return '';
  try{
    const url=new URL(value);
    const allowed=['docs.google.com','drive.google.com','disk.yandex.ru','disk.yandex.com','disk.360.yandex.ru','1drv.ms','onedrive.live.com'];
    return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&allowed.includes(url.hostname)&&url.pathname!=='/'?url.href:'';
  }catch{return '';}
}
export function compactRuns(runs){
  const result=[];
  for(const item of runs){
    if(!item.text)continue;
    const prev=result.at(-1);
    if(prev&&same(prev,item))prev.text+=item.text;
    else result.push({...item});
  }
  return result;
}
export function readMaterialText(value){
  if(typeof value==='string'&&value.startsWith(prefix)){
    try{
      const data=JSON.parse(value.slice(prefix.length));
      if((data.link===undefined||typeof data.link==='string'&&lessonFileLink(data.link)===data.link)&&Array.isArray(data.runs)&&data.runs.length<=600&&data.runs.every(r=>r&&Object.keys(r).length===4&&typeof r.text==='string'&&typeof r.bold==='boolean'&&Object.hasOwn(materialSizes,r.size)&&Object.hasOwn(materialColors,r.color))&&
        Array.isArray(data.table)&&data.table.length<=100&&data.table.every(row=>Array.isArray(row)&&row.length>0&&row.length<=12&&row.length===data.table[0].length&&row.every(cell=>typeof cell==='string'&&cell.length<=1000)))return data;
    }catch{}
  }
  return {runs:value?[{...baseStyle,text:value}]:[],table:[]};
}
export function writeMaterialText(runs,table=[],link=''){
  const clean=compactRuns(runs);
  if(!link&&!table.length&&clean.every(r=>same(r,baseStyle))){
    const plain=clean.map(r=>r.text).join('');
    if(!plain.startsWith(prefix))return plain;
  }
  return prefix+JSON.stringify({runs:clean,table,...link&&{link}});
}
export function materialTextLength(doc){
  return doc.runs.reduce((n,r)=>n+r.text.length,0)+doc.table.flat().reduce((n,c)=>n+c.length,0);
}
export function validMaterialText(value,max,allowTable=false){
  if(typeof value!=='string'||value.length>100000)return false;
  const doc=readMaterialText(value);
  return (!value.startsWith(prefix)||writeMaterialText(doc.runs,doc.table,doc.link)===value)&&
    (allowTable||!doc.table.length&&!doc.link)&&materialTextLength(doc)<=max;
}
export function runSlice(runs,start,end){
  let offset=0;
  return runs.flatMap(run=>{
    const from=Math.max(0,start-offset),to=Math.min(run.text.length,end-offset);
    offset+=run.text.length;
    return to>from?[{...run,text:run.text.slice(from,to)}]:[];
  });
}

export function plainMaterialText(value){
  const doc=readMaterialText(value);
  return [doc.runs.map(r=>r.text).join(''),...doc.table.map(row=>row.join(' · ')),doc.link].filter(Boolean).join('\n');
}
