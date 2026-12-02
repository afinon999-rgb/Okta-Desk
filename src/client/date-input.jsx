import React,{useId,useLayoutEffect,useRef,useState} from 'react';
import {CalendarDays} from 'lucide-react';
import {dateInputError,displayDate,editDateText,readDateText} from './date-value.js';
import {RequiredMark} from './ui.jsx';

export function DateInput({label,'aria-label':ariaLabel,name,value,defaultValue='',onChange,min,max,required,requiredMark,disabled,autoComplete}){
  const id=useId(),input=useRef(null),caret=useRef(null);
  const [text,setText]=useState(()=>displayDate(value??defaultValue));
  const [touched,setTouched]=useState(false);
  const external=useRef(value);
  useLayoutEffect(()=>{
    if(value!==external.current){
      external.current=value;
      setText(displayDate(value));setTouched(false);
    }
  },[value]);
  const iso=readDateText(text),error=dateInputError(text,min,max,required);
  useLayoutEffect(()=>{input.current.setCustomValidity(error);},[error]);
  useLayoutEffect(()=>{
    if(caret.current!=null&&input.current===document.activeElement)input.current.setSelectionRange(caret.current,caret.current);
    caret.current=null;
  },[text]);

  function commit(next){
    setText(next);
    const iso=readDateText(next);
    if(!next||iso&&!dateInputError(next,min,max,required)){
      if(value!==undefined)external.current=iso;
      onChange?.(iso);
    }
  }
  function type(event){
    const field=event.currentTarget,raw=field.value;
    const next=editDateText(raw,event.nativeEvent.inputType?.startsWith('delete'));
    if(next!==raw){
      const end=field.selectionStart??raw.length;
      if(end===raw.length)caret.current=next.length;
      else{
        let digits=raw.slice(0,end).replace(/\D/g,'').length,position=0;
        while(digits&&position<next.length){if(/\d/.test(next[position]))digits--;position++;}
        caret.current=position;
      }
    }
    commit(next);
  }
  function blur(){
    setTouched(true);
    if(iso&&!error)setText(displayDate(iso));
  }
  function openCalendar(event){
    try{event.currentTarget.showPicker?.();}catch{}
  }
  const invalid=Boolean(touched&&error);
  return <div className={label?'field date-entry':'date-entry date-entry-inline'}>
    {label&&<label htmlFor={id}>{label}{requiredMark&&<RequiredMark/>}</label>}
    <div className="date-control"><input ref={input} id={id} type="text" name={name} value={text} inputMode="numeric" autoComplete={autoComplete}
      placeholder="ДД.ММ.ГГГГ" required={required} disabled={disabled} aria-label={ariaLabel} aria-invalid={invalid||undefined}
      aria-describedby={invalid?id+'-error':undefined} onChange={type} onBlur={blur} onInvalid={()=>setTouched(true)}/>
      <span className="date-calendar"><CalendarDays size={17} aria-hidden="true"/>
        <input type="date" value={iso} min={min} max={max} disabled={disabled} aria-label={'Выбрать в календаре · '+(label||ariaLabel||'Дата')}
          onClick={openCalendar} onKeyDown={e=>{if((e.key==='Enter'||e.key===' ')&&e.currentTarget.showPicker){e.preventDefault();openCalendar(e);}}}
          onChange={e=>{commit(displayDate(e.target.value));setTouched(false);}}/>
      </span>
    </div>
    {invalid&&<small id={id+'-error'} className="date-error" aria-live="polite">{error}</small>}
  </div>;
}
