import {readDeviceSetting,writeDeviceSetting} from './mobile-settings.js';
import {useEffect,useRef,useState} from 'react';

export const rosterRowKey=([name,,line])=>JSON.stringify([name,line??null]);

function readOrder(key){
  try{
    const saved=JSON.parse(readDeviceSetting(key));
    if(Array.isArray(saved))return saved.filter(item=>typeof item==='string');
  }catch{}
  return [];
}

export function useScheduleRowOrder(people,storageKey,table){
  const [saved,setSaved]=useState(()=>readOrder(storageKey));
  const [drag,setDrag]=useState(null);
  const pointer=useRef(null);
  useEffect(()=>()=>clearTimeout(pointer.current?.timer),[]);

  const rank=new Map(saved.map((id,index)=>[id,index]));
  const rows=[...people].sort((a,b)=>(rank.get(rosterRowKey(a))??saved.length)-(rank.get(rosterRowKey(b))??saved.length));
  const keys=rows.map(rosterRowKey);

  function move(from,to){
    const origin=keys.indexOf(from),target=keys.indexOf(to);
    if(origin<0||target<0||from===to)return;
    const next=[...keys];
    next.splice(origin,1);
    next.splice(target,0,from);
    const visible=new Set(keys);
    const order=[...next,...saved.filter(key=>!visible.has(key))];
    setSaved(order);
    writeDeviceSetting(storageKey,JSON.stringify(order));
  }
  function cancel(){
    clearTimeout(pointer.current?.timer);
    pointer.current=null;
    setDrag(null);
  }
  function start(event,key){
    if(event.button!==0||!event.isPrimary)return;
    cancel();
    const press={id:event.pointerId,key,x:event.clientX,y:event.clientY,target:key,active:false};
    pointer.current=press;
    event.currentTarget.setPointerCapture(event.pointerId);
    if(event.pointerType==='mouse'){
      event.preventDefault();
      event.currentTarget.focus({preventScroll:true});
      press.active=true;
      setDrag({key,target:key});
      return;
    }
    press.timer=setTimeout(()=>{
      if(pointer.current!==press)return;
      press.active=true;
      setDrag({key,target:key});
    },350);
  }
  function target(event){
    const row=document.elementFromPoint(event.clientX,event.clientY)?.closest('tr[data-roster-row]');
    return row&&table.current?.contains(row)?row.dataset.rosterRow:null;
  }
  function track(event){
    const press=pointer.current;
    if(press?.id!==event.pointerId)return;
    if(!press.active){
      if(Math.hypot(event.clientX-press.x,event.clientY-press.y)>8)cancel();
      return;
    }
    const next=target(event);
    if(next===press.target)return;
    press.target=next;
    setDrag({key:press.key,target:next});
  }
  function finish(event){
    const press=pointer.current;
    if(press?.id!==event.pointerId)return;
    if(press.active)move(press.key,target(event));
    cancel();
  }
  function keyMove(event,key){
    if(event.key!=='ArrowUp'&&event.key!=='ArrowDown')return;
    event.preventDefault();
    const next=keys[keys.indexOf(key)+(event.key==='ArrowUp'?-1:1)];
    if(next)move(key,next);
  }
  return {rows,drag,start,track,finish,cancel,keyMove};
}
