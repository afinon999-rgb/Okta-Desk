import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Check,ChevronDown,Search,X} from 'lucide-react';

function fieldName(control){
  if(control.getAttribute('aria-label'))return control.getAttribute('aria-label');
  const label=control.closest('label');
  const caption=label?.querySelector(':scope > span:first-child:not(.selectbox), :scope > .sr-only');
  const plain=Array.from(label?.childNodes||[]).filter(node=>node.nodeType===3).map(node=>node.textContent).join(' ');
  return (caption?.textContent||plain).replace(/\*/g,'').trim()||'Выберите вариант';
}

function ChoiceDialog({id,control,trigger,name,close}){
  const dialog=useRef(null),list=useRef(null),search=useRef(null),prefix=useRef({text:'',time:0});
  const [query,setQuery]=useState('');
  const options=Array.from(control.options).filter(o=>!o.disabled&&!o.closest('optgroup[disabled]'));
  const norm=s=>s.trim().toLocaleLowerCase('ru').replaceAll('ё','е');
  const visible=options.filter(o=>norm(o.label+' '+(o.closest('optgroup')?.label||'')).includes(norm(query)));
  const searchable=options.length>=9;
  useLayoutEffect(()=>{
    const el=dialog.current;
    if(typeof el.showModal==='function')el.showModal();else el.setAttribute('open','');
    const selected=list.current?.querySelector('[aria-selected="true"]')||list.current?.querySelector('[role="option"]');
    (selected||el).focus({preventScroll:true});
    selected?.scrollIntoView({block:'nearest'});
    return ()=>{if(el.open&&typeof el.close==='function')el.close();if(trigger.isConnected)trigger.focus({preventScroll:true});};
  },[trigger]);
  function choose(option){
    if(!control.isConnected||control.matches(':disabled')||option.disabled)return;
    control.selectedIndex=option.index;
    control.dispatchEvent(new Event('input',{bubbles:true}));
    control.dispatchEvent(new Event('change',{bubbles:true}));
    close();
  }
  function keys(e){
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return;}
    const buttons=Array.from(list.current?.querySelectorAll('[role="option"]')||[]);
    if(!buttons.length||e.target===search.current&&e.key!=='ArrowDown')return;
    const at=buttons.indexOf(document.activeElement),last=buttons.length-1;
    let next;
    if(e.key==='ArrowDown')next=Math.min(last,at+1);
    else if(e.key==='ArrowUp')next=Math.max(0,at-1);
    else if(e.key==='Home')next=0;
    else if(e.key==='End')next=last;
    else if(e.key.length===1&&e.key!==' '&&!e.altKey&&!e.ctrlKey&&!e.metaKey){
      const now=Date.now(),q=norm((now-prefix.current.time>700?'':prefix.current.text)+e.key);
      prefix.current={text:q,time:now};next=visible.findIndex(o=>norm(o.label).startsWith(q));
    }else return;
    if(next>=0){e.preventDefault();buttons[next].focus();}
  }
  return createPortal(<dialog ref={dialog} id={id} data-desk-picker className="choice-dialog" aria-modal="true" aria-labelledby={id+'-title'} tabIndex={-1}
    onCancel={e=>{e.preventDefault();close();}} onKeyDown={keys} onClick={e=>{if(e.target===dialog.current)close();}}>
    <div className="choice-panel">
      <header><h2 id={id+'-title'}>{name}</h2><button type="button" className="choice-close" aria-label="Закрыть список" onClick={close}><X size={19}/></button></header>
      {searchable&&<label className="choice-search"><Search size={17} aria-hidden="true"/><input ref={search} value={query} onChange={e=>setQuery(e.target.value)} aria-label="Поиск по списку" placeholder="Поиск по списку"/></label>}
      <div className="choice-list" role="listbox" ref={list} aria-label={name}>
        {visible.map((option,i)=>{
          const group=option.closest('optgroup')?.label,selected=option.index===control.selectedIndex;
          return <React.Fragment key={option.index}>
            {group&&group!==visible[i-1]?.closest('optgroup')?.label&&<div className="choice-group" role="presentation">{group}</div>}
            <button type="button" role="option" aria-selected={selected} onClick={()=>choose(option)}>
              <span>{option.label}</span><i aria-hidden="true">{selected&&<Check size={16} strokeWidth={2.6}/>}</i>
            </button>
          </React.Fragment>;
        })}
        {!visible.length&&<p role="status">Варианты не найдены</p>}
      </div>
    </div>
  </dialog>,document.body);
}

export function Select({children,onChange,onInvalid,...props}){
  const native=useRef(null),trigger=useRef(null),id=useId();
  const [open,setOpen]=useState(false),[invalid,setInvalid]=useState(false);
  const [label,setLabel]=useState({name:'',value:''});
  function sync(){
    const el=native.current;
    if(!el)return;
    const name=fieldName(el),value=el.selectedOptions[0]?.label||'';
    setLabel(old=>old.name===name&&old.value===value?old:{name,value});
  }
  useLayoutEffect(sync,[children,props.value,props['aria-label']]);
  useEffect(()=>{
    const form=native.current?.form;
    const reset=()=>queueMicrotask(()=>{sync();setInvalid(false);});
    form?.addEventListener('reset',reset);
    return ()=>form?.removeEventListener('reset',reset);
  },[]);
  useEffect(()=>{if(props.disabled)setOpen(false);},[props.disabled]);
  function show(){if(native.current&&!native.current.matches(':disabled'))setOpen(true);}
  return <span className="selectbox desk-select">
    <button ref={trigger} type="button" className="choice-trigger" role="combobox" disabled={props.disabled} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open?id:undefined} aria-label={[label.name,label.value].filter(Boolean).join(', ')}
      aria-required={props.required||undefined} aria-invalid={invalid||undefined} aria-describedby={props['aria-describedby']}
      onClick={show} onKeyDown={e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();show();}}}/>
    <select {...props} tabIndex={-1} aria-hidden="true" ref={native}
      onChange={e=>{sync();setInvalid(false);onChange?.(e);}}
      onInvalid={e=>{onInvalid?.(e);e.preventDefault();setInvalid(true);if(native.current.form?.querySelector(':invalid')===native.current){trigger.current.focus();show();}}}>
      {children}
    </select><ChevronDown size={16} aria-hidden="true"/>
    {open&&!props.disabled&&<ChoiceDialog control={native.current} trigger={trigger.current} id={id} name={label.name} close={()=>setOpen(false)}/>}
  </span>;
}
