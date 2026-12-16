// Reporting only. Amounts stay in integer kopecks, never calculate or alter rates.
export const payrollPlaces=[['','Все точки'],['oktyabrya','ПТГ1 · 40 лет'],['kirova','ПТГ2 · Цветник'],['essentuki','Ессентуки'],['yam','Домодедово'],['internal:prep-kitchen','ЗЦ']];
export const payrollAreas=[['','Все'],['bar','Бар'],['kitchen','Кухня']];
const cents=value=>Number.isSafeInteger(value)?value:null;
const matches=(actual,chosen)=>!chosen||(chosen==='@none'?!actual:actual===chosen);
export function payrollBreakdown(report,branch='',area=''){
  const buckets=new Map(),employees=[];
  let known=0,unknown=0,withdrawn=0,sourceTotal=0,sourceUnknown=false;
  const accept=row=>matches(row.branch,branch)&&matches(row.area,area);
  for(const person of report.employees){
    const source=cents(person.total);if(source===null)sourceUnknown=true;else sourceTotal+=source;
    const lines=person.lines||[],manual=person.manual||[];
    const entries=[...lines.map(row=>({...row,status:'ready',origin:'schedule'})),...manual.filter(row=>row.action!=='add-person')];
    for(const row of entries){
      const key=JSON.stringify([row.branch||'',row.area||'']);
      if(!buckets.has(key))buckets.set(key,{branch:row.branch||'',area:row.area||'',known:0,unknown:0,withdrawn:0,bonuses:0});
      const bucket=buckets.get(key);
      if(row.status==='withdrawn'){bucket.withdrawn++;if(accept(row))withdrawn++;continue;}
      const amount=cents(row.paid);
      if(amount===null){bucket.unknown++;if(accept(row))unknown++;}
      else{bucket.known+=amount;if(row.action==='bonus')bucket.bonuses+=amount;if(accept(row))known+=amount;}
    }
    const visibleLines=lines.filter(accept),visibleManual=manual.filter(accept);
    // Pending diagnostics without a priced line have no reliable location.
    const loosePending=(person.pending||[]).length-lines.filter(row=>cents(row.paid)===null).length;
    if(branch||area){
      if(!visibleLines.length&&!visibleManual.length)continue;
      const active=[...visibleLines,...visibleManual.filter(row=>row.status==='ready'&&row.action!=='add-person')];
      const paid=active.filter(row=>cents(row.paid)!==null);
      employees.push({...person,lines:visibleLines,manual:visibleManual,total:paid.reduce((sum,row)=>sum+row.paid,0),
        bar:active.filter(row=>row.area==='bar').reduce((sum,row)=>sum+(row.units||0),0),
        kitchen:active.filter(row=>row.area==='kitchen').reduce((sum,row)=>sum+(row.units||0),0),
        unpaid:active.filter(row=>row.paid===0).reduce((sum,row)=>sum+(row.units||0),0),
        bonuses:active.filter(row=>row.action==='bonus'&&cents(row.paid)!==null).reduce((sum,row)=>sum+row.paid,0),
        pending:active.filter(row=>cents(row.paid)===null).map(row=>(row.day||row.date||'')+' · '+(row.code||'Ручная запись')+' · Сумма требует уточнения')});
    }else employees.push(person);
    if(loosePending>0&&!branch&&!area)unknown+=loosePending;
  }
  const allKnown=[...buckets.values()].reduce((sum,row)=>sum+row.known,0);
  return {employees,known,unknown,withdrawn,buckets:[...buckets.values()].filter(accept),
    sourceTotal:sourceUnknown?null:sourceTotal,difference:sourceUnknown?null:sourceTotal-allKnown,
    unmatched:(report.unmatched||[]).filter(accept),review:(report.review||[]).filter(accept)};
}
