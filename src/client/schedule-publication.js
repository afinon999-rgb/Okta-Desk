import {branchLabel} from '../collections.js';

const barBranches=['kirova','oktyabrya','essentuki'];
export const kitchenColors={
  oktyabrya:{name:'красный',value:'#ff0000'},kirova:{name:'фиолетовый',value:'#9900ff'},
  essentuki:{name:'синий',value:'#0000ff'},'internal:prep-kitchen':{name:'коричневый',value:'#783f04'}
};
export const departmentBranches={
  kitchen:[...barBranches,'internal:prep-kitchen','kitchen_unassigned'],
  bar:barBranches
};

export function schedulePointLabel(branch,locations){
  if(branch==='all')return 'Все точки';
  if(branch==='pyatigorsk')return 'Пятигорск · обе точки';
  if(branch==='internal:prep-kitchen')return 'Заготовочный цех';
  if(branch==='kitchen_unassigned')return 'Точка не уточнена';
  if(branch==='oktyabrya')return '40 лет Октября';
  const place=locations.find(item=>item.id===branch);
  const label=branchLabel(branch,locations);
  return place?.city==='moscow'?'Домодедово · '+label:label;
}

function canSelect(area,branch,locations){
  return branch==='all'||departmentBranches[area].includes(branch)||
    (area==='bar'&&branch==='pyatigorsk')||locations.some(place=>place.id===branch);
}

export function scheduleSelection(viewer,id,locations,previous=''){
  const area=viewer.profile?.area==='bar'&&viewer.workplace!=='internal:prep-kitchen'?'bar':'kitchen';
  if(id==='sheet-kitchen')return {area:'kitchen',branch:'all'};
  if(id==='sheet-pyatigorsk')return {area:'bar',branch:'pyatigorsk'};
  if(id==='sheet-essentuki')return {area:'bar',branch:'essentuki'};
  for(const department of Object.keys(departmentBranches)){
    if(id===department)return {area:department,branch:'all'};
    if(id?.startsWith(department+':')){
      const branch=id.slice(department.length+1);
      return {area:department,branch:canSelect(department,branch,locations)?branch:'all'};
    }
  }
  const branch=id==='local'?previous||viewer.workplace:id||viewer.workplace;
  return {area,branch:canSelect(area,branch,locations)?branch:'all'};
}

export function scheduleRoute(area,branch){
  return branch==='all'?area:area+':'+branch;
}
const nameOrder=new Intl.Collator('ru',{numeric:true});
export function unassignedKitchenCells(rows,dates){
  const cells=new Map();
  for(const row of rows){
    if(row.area==='kitchen'&&row.branch==='kitchen_unassigned'&&Number.isInteger(row.line)&&row.line>0&&dates.includes(row.day)){
      cells.set(row.day+'/'+row.line,{day:row.day,line:row.line});
    }
  }
  return [...cells.values()].sort((a,b)=>a.day.localeCompare(b.day)||a.line-b.line);
}

export function publishedPeople(rows,branch,area,dates){
  const people=new Map(),identities=new Map();
  for(const row of rows){
    if(row.branch!==branch||row.area!==area||!dates.includes(row.day))continue;
    const key=row.line?row.name+'#'+row.line:row.name;
    if(!people.has(key)){
      people.set(key,{name:row.name,cells:new Map(),line:row.line});
      identities.set(row.name,(identities.get(row.name)||0)+1);
    }
    people.get(key).cells.set(row.day,row.code);
  }
  return [...people.values()].sort((a,b)=>nameOrder.compare(a.name,b.name)||(a.line||0)-(b.line||0))
    .map(({name,cells,line})=>[name,cells,...(identities.get(name)>1?[line]:[])]);
}
