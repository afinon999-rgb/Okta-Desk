import {useEffect,useState} from 'react';
import {api} from './api.js';
import {scheduleRecipeArea} from '../roles.js';

export function useRecipeSearch(viewer,query,area='*',enabled=true){
  const [result,setResult]=useState(null);
  const permitted=scheduleRecipeArea(viewer);
  const path=enabled&&permitted!=='none'&&(query.trim()||area!=='*')?'recipes/drive?'+new URLSearchParams({search:query.trim().slice(0,150),area}):'';
  const key=[viewer.id,viewer.active_format,permitted,path].join('/');
  useEffect(()=>{
    if(!path)return;
    let active=true;
    const timer=setTimeout(()=>api(path).then(value=>{if(active)setResult({key,sections:value.sections});}).catch(error=>{if(active)setResult({key,error:error.message});}),220);
    return ()=>{active=false;clearTimeout(timer);};
  },[key,path]);
  return path&&result?.key===key?result:{loading:Boolean(path)};
}
