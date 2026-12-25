import React from 'react';
import {Search,X} from 'lucide-react';
import {IconButton} from './ui.jsx';

export const qFilter = (s,q) => s.toLocaleLowerCase('ru-RU').includes(q.trim().toLocaleLowerCase('ru-RU'));

export function SearchBox({value,onChange,placeholder,initialFocus=false,icon=true,onSubmit,maxLength}) {
  return <div className="search-box">{icon&&<Search size={17} aria-hidden="true"/>}
    <input type="search" maxLength={maxLength} aria-label={placeholder} data-initial-focus={initialFocus || undefined}
      value={value} placeholder={placeholder} onKeyDown={event=>{if(onSubmit&&event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();onSubmit();}}} onChange={event=>onChange(event.target.value)}/>
    {value && <IconButton icon={X} label="Очистить поиск" onClick={()=>onChange('')}/>}
  </div>;
}
