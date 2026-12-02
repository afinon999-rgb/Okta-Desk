import {useEffect,useState} from 'react';
import {api} from './api.js';

export function useRecipeSearch(query,area='*',enabled=true){
  const [result,setResult]=useState(null);
  const key=enabled&&(query.trim()||area!=='*')?'recipes?'+new URLSearchParams({search:query.trim().slice(0,150),area}):'';
  useEffect(()=>{
    if(!key)return;
    let active=true;
    const timer=setTimeout(()=>api(key).then(value=>{if(active)setResult({key,regions:value.regions});}).catch(()=>{if(active)setResult(null);}),220);
    return ()=>{active=false;clearTimeout(timer);};
  },[key]);
  return key&&result?.key===key?result.regions:null;
}
