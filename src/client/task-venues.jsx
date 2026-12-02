import React,{useEffect,useState} from 'react';
import {MapPin} from 'lucide-react';
import {branchLabel} from '../collections.js';

export function useTaskVenue(viewer,route,tasks){
  const key=viewer?.active_format==='brew'?'okta-task-venue/'+viewer.id:'';
  const [memory,setMemory]=useState({key:'',id:''});
  const locations=viewer?.task_locations||viewer?.locations||[];
  const valid=id=>locations.some(place=>place.id===id);
  const fromLink=route.name==='tasks'&&(tasks?.find(t=>t.id===route.id)?.branch||route.branch);
  let saved=memory.key===key?memory.id:'';
  if(key&&memory.key!==key){try{saved=sessionStorage.getItem(key)||'';}catch{}}
  const branch=valid(fromLink)?fromLink:valid(saved)?saved:'';
  useEffect(()=>{if(key&&branch){try{sessionStorage.setItem(key,branch);}catch{}setMemory(old=>old.id===branch&&old.key===key?old:{key,id:branch});}},[branch,key]);
  return branch;
}
export function atVenue(board,branch){
  if(!board)return board;
  const tasks=branch?board.tasks.filter(t=>t.branch===branch):[];
  const ids=new Set(tasks.map(t=>t.id));
  return {...board,tasks,completions:board.completions.filter(c=>ids.has(c.task_id))};
}
export function VenuePicker({locations,branch,choose,workplaces=[],label='Точка для задач'}){
  const selected=locations.find(p=>p.id===branch);
  const mine=new Set(workplaces.map(p=>p.id));
  const ordered=[...locations.filter(p=>mine.has(p.id)),...locations.filter(p=>!mine.has(p.id))];
  return <section className="task-venues" aria-label="Выбор точки"><h2><MapPin size={17}/>{branch?'Точка':'Выберите точку'}</h2>
    <div role="group" aria-label={label}>{ordered.map(place=><button type="button" key={place.id} aria-pressed={branch===place.id} title={[place.place,place.address].filter(Boolean).join(' · ')}
      onClick={()=>choose(place.id)}>{branchLabel(place.id,locations)}{mine.has(place.id)&&<small>Моя точка</small>}</button>)}</div>{selected&&<small className="selected-venue-address">{[selected.place,selected.address].filter(Boolean).join(' · ')}</small>}</section>;
}
