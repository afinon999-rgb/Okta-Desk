import React,{useId,useRef,useState} from 'react';
import {Select} from './choice-field.jsx';
import {Bold,Table2} from 'lucide-react';
import {baseStyle,compactRuns,lessonFileLink,materialColors,materialSizes,readMaterialText,runSlice,validMaterialText,writeMaterialText} from '../material-text.js';

export function MaterialText({value}){
  const {runs,table,link}=readMaterialText(value);
  return <div className="material-prose">{runs.length>0&&<div className="material-paragraph">{runs.map((r,i)=><span key={i} className={'text-size-'+r.size+' text-color-'+r.color}>{r.bold?<strong>{r.text}</strong>:r.text}</span>)}</div>}
    {table.length>0&&<div className="material-table-scroll"><table aria-label="Таблица материала"><tbody>{table.map((row,i)=><tr key={i}>{row.map((cell,j)=>i===0?<th scope="col" key={j}>{cell}</th>:<td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>}
    {link&&<a className="button secondary" href={link} target="_blank" rel="noopener noreferrer">Открыть файл урока</a>}
  </div>;
}
export function MaterialTextEditor({label,value='',onChange,maxLength,required=false,rows=5,placeholder,withTable=false}){
  const {runs,table,link=''}=readMaterialText(value),plain=runs.map(r=>r.text).join('');
  const [style,setStyle]=useState(baseStyle),[error,setError]=useState('');
  const field=useRef(null),selection=useRef([0,0]),id=useId();
  const [linkDraft,setLinkDraft]=useState(link);
  function save(nextRuns,nextTable=table,nextLink=link){
    const value=writeMaterialText(nextRuns,nextTable,nextLink);
    if(!validMaterialText(value,maxLength,withTable)){setError('Превышен допустимый объём текста или оформления.');return false;}
    setError('');onChange(value);return true;
  }
  function remember(){
    const el=field.current;if(!el)return;
    const a=el.selectionStart,b=el.selectionEnd;
    selection.current=[a,b];
    const cursor=runSlice(runs,a===b?Math.max(0,a-1):a,a===b?Math.max(1,a):a+1)[0];
    if(cursor)setStyle({bold:cursor.bold,size:cursor.size,color:cursor.color});
  }
  function format(change){
    const [a,b]=selection.current,next={...style,...change};setStyle(next);
    if(a!==b)save([...runSlice(runs,0,a),...runSlice(runs,a,b).map(r=>({...r,...change})),...runSlice(runs,b,Infinity)]);
    field.current?.focus();field.current?.setSelectionRange(a,b);
  }
  function edit(e){
    const next=e.target.value,caret=e.target.selectionStart;
    let start=0,suffix=0;
    while(start<caret&&start<plain.length&&plain[start]===next[start])start++;
    while(suffix<plain.length-start&&suffix<next.length-start&&plain[plain.length-1-suffix]===next[next.length-1-suffix])suffix++;
    const inserted=next.slice(start,next.length-suffix);
    const ok=save([...runSlice(runs,0,start),{...style,text:inserted},...runSlice(runs,plain.length-suffix,Infinity)]);
    if(ok)selection.current=[caret,caret];
  }
  function changeLink(raw){
    setLinkDraft(raw);
    if(!raw.trim()){save(runs,table,'');return;}
    if(lessonFileLink(raw)){save(runs,table,lessonFileLink(raw));return;}
    setError('Вставьте полную ссылку на файл в Google Диске, Яндекс Диске или OneDrive.');
  }
  return <div className="material-editor"><label htmlFor={id}>{label}</label>
    <div className="material-format" role="group" aria-label="Оформление текста">
      <button type="button" aria-label="Жирный" aria-pressed={style.bold} onMouseDown={e=>e.preventDefault()} onClick={()=>format({bold:!style.bold})}><Bold size={16}/></button>
      <Select aria-label="Размер шрифта" value={style.size} onChange={e=>format({size:e.target.value})}>{Object.entries(materialSizes).map(([v,n])=><option key={v} value={v}>{n}</option>)}</Select>
      <Select aria-label="Цвет текста" value={style.color} onChange={e=>format({color:e.target.value})}>{Object.entries(materialColors).map(([v,n])=><option key={v} value={v}>{n}</option>)}</Select>
    </div>
    <textarea id={id} ref={field} rows={rows} value={plain} maxLength={maxLength} required={required} placeholder={placeholder} onChange={edit} onSelect={remember}/>
    {runs.some(r=>r.bold||r.color!=='ink'||r.size!=='normal')&&<div className="material-preview" aria-label="Предпросмотр оформления"><MaterialText value={writeMaterialText(compactRuns(runs))}/></div>}
    {withTable&&(table.length?<div className="lesson-table-editor"><div className="material-table-scroll"><table aria-label="Редактор таблицы"><tbody>{table.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}><input value={cell} maxLength={1000} aria-label={'Строка '+(i+1)+', столбец '+(j+1)} onChange={e=>save(runs,table.map((r,k)=>k===i?r.map((x,l)=>l===j?e.target.value:x):r))}/></td>)}</tr>)}</tbody></table></div>
      <div className="button-row"><button type="button" disabled={table.length>=100} onClick={()=>save(runs,[...table,table[0].map(()=>'')])}>Добавить строку</button>
      <button type="button" disabled={table[0].length>=12} onClick={()=>save(runs,table.map(r=>[...r,'']))}>Добавить столбец</button>
      <button type="button" onClick={()=>save(runs,[])}>Убрать таблицу</button></div></div>:
      <button className="button secondary" type="button" onClick={()=>save(runs,[['',''],['','']])}><Table2 size={16}/>Добавить таблицу</button>)}
    {withTable&&<label>Ссылка на файл в облаке<input type="url" maxLength={1500} value={linkDraft} ref={el=>{el?.setCustomValidity(linkDraft&&!lessonFileLink(linkDraft)?'Проверьте ссылку на файл.':'');}} onChange={e=>changeLink(e.target.value)}/></label>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
