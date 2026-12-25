import {watchExpenseDraftStore,expenseDraftKey,clearSentExpenseDraft,updateExpenseCategory} from './expense-drafts.js';
import React,{useCallback,useEffect,useRef,useState,useReducer} from 'react';
import {ArrowLeft,ArrowRight,ChevronDown,CarFront,Check,Coffee,Dices,House,LockKeyhole,Pencil,Pill,Plus,ReceiptText,Search,Send,ShoppingBag,ShoppingBasket,Ticket,TramFront,Trash2,UserPlus,Users,Wallet,X} from 'lucide-react';
import {expenseCategories,maxExpenseKopecks,parseExpenseMessage,suggestExpenseCategory} from '../expense-categories.js';
import {cafeDay,titleDay} from '../shared.js';
import {api,Dialog,Empty,Field,FormError,IconButton,SaveButton,Select,useSubmit} from './ui.jsx';
import {DateInput} from './date-input.jsx';

const categoryIcons={pharmacy:Pill,cafe:Coffee,groceries:ShoppingBasket,shops:ShoppingBag,car:CarFront,transport:TramFront,home:House,leisure:Ticket,casino:Dices};
const wholeRubles=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:0});
const fractionalRubles=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'});
const monthName=new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'});
const shortDay={day:'numeric',month:'short'};
const money=kopecks=>(kopecks%100?fractionalRubles:wholeRubles).format(kopecks/100);
const walletTitle=wallet=>wallet.scope==='personal'?'Личные расходы':wallet.can_manage?'Мой общий счёт':'Общий · владелец '+wallet.owner_name;
const walletStorageKey=viewerId=>'okta-expense-wallet/'+viewerId;
function storedWallet(viewerId){
  try{return window.localStorage.getItem(walletStorageKey(viewerId))||'';}catch{return '';}
}
function rememberWallet(viewerId,id){
  try{if(id)window.localStorage.setItem(walletStorageKey(viewerId),id);else window.localStorage.removeItem(walletStorageKey(viewerId));}catch{}
}
function chooseWallet(wallets,{preferred='',current='',stored=''}={}){
  const available=id=>wallets.find(wallet=>wallet.id===id)?.id;
  const invited=wallets.filter(wallet=>wallet.scope==='shared'&&!wallet.can_manage);
  return available(preferred)??available(current)??available(stored)
    ??(invited.length===1?invited[0].id:undefined)??wallets[0]?.id??'';
}

function shiftMonth(month,delta){
  const [year,number]=month.split('-').map(Number);
  return new Date(Date.UTC(year,number-1+delta,1)).toISOString().slice(0,7);
}
function parseAmount(value){
  const match=/^(\d+|\d{1,3}(?: \d{3})+)(?:[,.](\d{1,2}))?$/.exec(value.trim().replace(/[\u00a0\u202f]/g,' '));
  if(!match)return 0;
  return Number(match[1].replaceAll(' ',''))*100+Number((match[2]||'').padEnd(2,'0'));
}
function CategoryIcon({category}){
  const Icon=categoryIcons[category]||Wallet;
  return <span className={'expense-icon expense-'+category}><Icon size={18} strokeWidth={1.8} aria-hidden="true"/></span>;
}

function MonthControl({month,setMonth}){
  const label=monthName.format(new Date(month+'-01T12:00:00Z')).replace(/\s*г\.$/,'');
  return <div className="expense-month" role="group" aria-label="Месяц расходов">
    <IconButton icon={ArrowLeft} label="Предыдущий месяц" disabled={month<='2000-01'} onClick={()=>setMonth(shiftMonth(month,-1))}/>
    <span>{label}</span>
    <IconButton icon={ArrowRight} label="Следующий месяц" disabled={month>='2099-12'} onClick={()=>setMonth(shiftMonth(month,1))}/>
  </div>;
}

function useExpenseChoice(wallet,description){
  const [choice,setChoice]=useState(null);
  useEffect(()=>{let live=true;setChoice(null);const timer=setTimeout(()=>{if(description.trim())api('expenses/suggestion',{wallet:wallet.id,description}).then(value=>{if(live)setChoice(value);}).catch(()=>{});},150);return()=>{live=false;clearTimeout(timer);};},[wallet.id,description]);
  return choice||{category:suggestExpenseCategory(description),learned:false};
}
function ExpenseEditor({wallet,month,draft,entry,close,saved}){
  const today=cafeDay();
  const [day,setDay]=useState(entry?.day||draft?.day||(today.startsWith(month)?today:month+'-01'));
  const [amount,setAmount]=useState((entry||draft)?.amount_kopecks?String((entry||draft).amount_kopecks/100).replace('.',','):'');
  const [description,setDescription]=useState((entry||draft)?.description||'');
  const [{category,forget,explicit},changeCategory]=useReducer(updateExpenseCategory,{category:entry?.category??null,forget:false,explicit:false});
  const [id]=useState(()=>crypto.randomUUID());
  const choice=useExpenseChoice(wallet,description),suggestion=forget?suggestExpenseCategory(description):choice.category;
  const form=useSubmit(()=>{
    const kopecks=parseAmount(amount);
    if(!kopecks)throw Error('Введите сумму больше нуля в рублях, например 249,90.');
    if(kopecks>maxExpenseKopecks)throw Error('Максимальная сумма покупки '+money(maxExpenseKopecks)+'.');
    return api('expenses',{action:entry?'edit':'add',id:entry?.id||id,wallet:wallet.id,amount_kopecks:kopecks,
      description:description.trim(),category:forget&&category===null?suggestExpenseCategory(description):category??'auto',forget_choice:forget,learn_choice:explicit,day,...(entry?{revision:entry.revision}:{})});
  },()=>saved(day),{confirmSave:true});
  return <Dialog busy={form.busy} title={entry?'Изменить расход':'Новый расход'} onClose={()=>{if(!form.busy)close();}}>
    <form className="form expense-form" onSubmit={form.submit}><fieldset className="submit-fields" disabled={form.busy||form.confirmed}>
      <p className="expense-destination">{wallet.scope==='personal'?<LockKeyhole size={16}/>:<Users size={16}/>} {walletTitle(wallet)}</p>
      <Field label="Сумма, ₽" requiredMark><input name="amount" type="text" inputMode="decimal" autoComplete="off" placeholder="0,00" maxLength={18} required value={amount} onChange={e=>setAmount(e.target.value)}/></Field>
      <Field label="На что потратили" requiredMark><input name="description" placeholder="Например, кофе в пекарне" maxLength={240} required value={description} onChange={e=>{setDescription(e.target.value);changeCategory({type:'description'});}}/></Field>
      <div className="expense-form-grid">
        <DateInput name="day" label="Дата покупки" required requiredMark value={day} onChange={setDay}/>
        {choice.learned&&!forget&&<small>По вашему выбору</small>}
        <Field label="Категория"><Select name="category" value={category??suggestion} onChange={e=>changeCategory({type:'choose',category:e.target.value})}>
          {Object.entries(expenseCategories).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </Select></Field>
      </div>
      {!forget&&(category!==null||choice.learned)&&<button type="button" className="text-button" onClick={()=>changeCategory({type:'reset'})}>Определить по описанию</button>}
      {forget&&choice.learned&&<small role="status">Запомнённый выбор для этого описания сбросится при сохранении.</small>}
      </fieldset><FormError message={form.error}/>
      <SaveButton busy={form.busy} busyLabel={form.confirmed?'Обновляем…':undefined} disabled={!description.trim()||!amount.trim()}>{form.confirmed?'Обновить список':entry?'Сохранить изменения':'Добавить расход'}</SaveButton>
    </form>
  </Dialog>;
}

function SpendingBreakdown({data,closed}){
  const groups=[...data.categories].sort((a,b)=>b.amount_kopecks-a.amount_kopecks);
  return <details className="expense-balance panel" aria-label="Расходы за месяц">
    <summary className="expense-total"><span>{closed?'Итог за месяц':'Потрачено за месяц'}</span><strong>{money(data.total_kopecks)}</strong><ChevronDown className="expense-expand" size={18} aria-hidden="true"/></summary>
    {groups.length>0&&<ul className="expense-breakdown" aria-label="Суммы по категориям">
      {groups.map(row=><li key={row.category}>
        <CategoryIcon category={row.category}/>
        <div className="expense-breakdown-line">
          <div><span>{expenseCategories[row.category]}</span><strong>{money(row.amount_kopecks)}</strong></div>
          <span className={'expense-track expense-'+row.category} aria-hidden="true"><i style={{width:(100*row.amount_kopecks/data.total_kopecks)+'%'}}/></span>
        </div>
      </li>)}
    </ul>}
  </details>;
}

function PeopleDialog({members,close,onChanged}){
  const [query,setQuery]=useState(''),[search,setSearch]=useState(null),[selection,setSelection]=useState(null);
  const [remove,setRemove]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const inviteId=useRef(''),lock=useRef(false);
  const text=query.trim();
  useEffect(()=>{
    if(text.length<2||selection)return;
    let active=true;
    const timer=setTimeout(async()=>{
      try{const result=await api('expenses/people?'+new URLSearchParams({q:text}));if(active)setSearch({text,items:result.items});}
      catch(e){if(active)setSearch({text,error:e.message});}
    },250);
    return ()=>{active=false;clearTimeout(timer);};
  },[text,selection]);

  async function change(command){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      await api('expenses',command);
      await onChanged();
      setNotice(command.action==='invite'?'Приглашение отправлено':'Доступ отозван');
      setRemove(null);setSelection(null);setSearch(null);setQuery('');
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const results=search?.text===text?search:null;
  return <Dialog title="Участники общих расходов" onClose={()=>{if(!busy)close();}}>
    <div className="expense-people">
      <p className="muted">После принятия приглашения участник увидит все общие траты и сможет добавлять свои. Личные расходы доступны только вам.</p>
      <Field label="Найти сотрудника"><span className="expense-search"><Search size={17} aria-hidden="true"/><input type="search" value={query} disabled={busy} placeholder="Имя, фамилия или точная почта" onChange={e=>{setQuery(e.target.value);setSelection(null);setError('');setNotice('');}}/></span></Field>
      {!selection&&text.length>=2&&<div className="expense-search-results" aria-label="Найденные сотрудники">
        {results?.error?<FormError message={results.error}/>:!results?<p role="status">Поиск…</p>:
          results.items.length===0?<p role="status">Никого не нашли</p>:results.items.map(person=>{
            const member=members.find(m=>m.member_id===person.id);
            return <button type="button" key={person.id} disabled={busy||Boolean(member)} onClick={()=>{inviteId.current=crypto.randomUUID();setSelection(person);setQuery(person.name);setError('');}}>
              <span>{person.name}</span>{member?<small>{member.status==='pending'?'Уже приглашён':'Участвует'}</small>:<UserPlus size={16}/>}
            </button>;
          })}
      </div>}
      {selection&&<button className="button primary" disabled={busy} onClick={()=>change({action:'invite',member_id:selection.id,id:inviteId.current})}><UserPlus size={16}/>Отправить приглашение</button>}
      <FormError message={error}/>{notice&&<p className="expense-notice" role="status">{notice}</p>}
      {members.length>0&&<section><h3>Участники и приглашения</h3><ul className="expense-members">
        {members.map(member=><li key={member.id}><div><strong>{member.name}</strong><small>{member.status==='pending'?'Приглашение ожидает ответа':'Совместный учёт'}</small></div>
          {remove===member.id?<div className="expense-inline-actions"><button className="button secondary" disabled={busy} onClick={()=>change({action:'revoke',id:member.id})}>Отозвать доступ</button><IconButton icon={X} label="Отмена" disabled={busy} onClick={()=>setRemove(null)}/></div>:
            <IconButton icon={X} label={'Отозвать доступ · '+member.name} disabled={busy} onClick={()=>{setRemove(member.id);setError('');setNotice('');}}/>}
        </li>)}
      </ul></section>}
    </div>
  </Dialog>;
}

function ExpenseComposer({wallet,day,month,openEditor,added,drafts,draftKey}){
  const [chosenDay,setChosenDay]=useState(day);
  const effectiveDay=chosenDay.startsWith(month)?chosenDay:month+'-01';
  const [text,setDraftText]=useState(()=>drafts.get(draftKey)||''),requestId=useRef(null);
  const setText=value=>{if(value)drafts.set(draftKey,value);else drafts.delete(draftKey);setDraftText(value);};
  const parsed=parseExpenseMessage(text);
  const choice=useExpenseChoice(wallet,parsed?.description||'');
  const form=useSubmit(()=>{
    if(!parsed)throw Error('Укажите покупку и сумму, например «Аптека 850 ₽».');
    if(!requestId.current)requestId.current=crypto.randomUUID();
    return api('expenses',{action:'add',wallet:wallet.id,id:requestId.current,text:text.trim(),day:effectiveDay});
  },()=>{clearSentExpenseDraft(drafts,draftKey,text);setDraftText(drafts.get(draftKey)||'');requestId.current=null;added(effectiveDay);});
  return <form className="expense-composer panel" data-swipe-draft={Boolean(text.trim())} onSubmit={form.submit}>
    <label htmlFor="expense-message">Записать расход</label>
    <div className="expense-message-input"><input id="expense-message" value={text} maxLength={280} autoComplete="off" placeholder="Аптека 850 ₽" disabled={form.busy}
      onChange={e=>{setText(e.target.value);requestId.current=null;}} aria-describedby="expense-preview"/>
      <button className="button primary" aria-label="Отправить расход" title="Отправить расход" disabled={!parsed||form.busy}><Send size={18}/></button>
    </div>
    <div className="expense-composer-foot">
      <small id="expense-preview" aria-live="polite">{parsed?money(parsed.amount_kopecks)+' · '+expenseCategories[choice.category]+(choice.learned?' · По вашему выбору':''):text.trim()?'Введите название покупки и сумму':'Название покупки и сумма в рублях'}</small>
      <button type="button" className="text-button" disabled={form.busy} onClick={()=>openEditor({...parsed||{description:text.trim().slice(0,240)},day:effectiveDay})}>Подробно</button>
    </div>
    {month!==day.slice(0,7)&&<Field label="Дата расхода"><input type="date" required min={month+'-01'} max={month+'-'+new Date(Number(month.slice(0,4)),Number(month.slice(5)),0).getDate()} value={effectiveDay} disabled={form.busy} onChange={e=>{setChosenDay(e.target.value);requestId.current=null;}}/></Field>}
    <FormError message={form.error}/>
  </form>;
}

function MonthReceipt({summary,setMonth}){
  return <details className="expense-receipt">
    <summary><span><ReceiptText size={18}/><strong>Итог за {monthName.format(new Date(summary.month+'-01T12:00:00Z')).replace(/\s*г\.$/,'')}</strong></span>
      <b>{money(summary.total_kopecks)}</b><ChevronDown className="expense-expand" size={18} aria-hidden="true"/></summary>
    <button type="button" className="text-button" onClick={()=>setMonth(summary.month)}>Открыть записи месяца</button>
    {summary.categories.length>0?<ul>{summary.categories.map(group=><li key={group.category}><span>{expenseCategories[group.category]}</span><strong>{money(group.amount_kopecks)}</strong></li>)}</ul>:<p>За этот месяц расходов нет.</p>}
  </details>;
}

function DeleteExpense({wallet,entry,close,deleted}){
  const form=useSubmit(()=>api('expenses',{action:'delete',wallet:wallet.id,id:entry.id,revision:entry.revision}),deleted);
  return <Dialog title="Удалить расход?" onClose={()=>{if(!form.busy)close();}}>
    <div className="detail-stack"><p>{entry.description} · {money(entry.amount_kopecks)}</p>
      <FormError message={form.error}/><div className="button-row">
        <button className="button secondary" disabled={form.busy} onClick={close}>Отмена</button>
        <button className="button danger-bg" disabled={form.busy} onClick={form.submit}>{form.busy?'Удаляем…':'Удалить'}</button>
      </div>
    </div>
  </Dialog>;
}

function Ledger({wallet,month,setMonth,manage,closeManage,removed,viewerId,drafts}){
  const draftKey=expenseDraftKey(viewerId,wallet.id,month);
  const [page,setPage]=useState(null),[busy,setBusy]=useState(true),[error,setError]=useState(''),[editor,setEditor]=useState(null),[deleting,setDeleting]=useState(null);
  const [composerVersion,setComposerVersion]=useState(0);
  const sequence=useRef(0),pending=useRef(false),pageRef=useRef(null),scroll=useRef(null),position=useRef(null);
  const shared=wallet.scope==='shared';
  const load=useCallback(async(before=null,historyBefore=null)=>{
    const seq=++sequence.current;
    pending.current=true;setBusy(true);
    try{
      const params=new URLSearchParams({wallet:wallet.id,month});
      if(before!=null)params.set('before',String(before));
      if(historyBefore)params.set('history_before',historyBefore);
      const result=await api('expenses/ledger?'+params);
      // Refresh every already revealed month, so old pages survive focus/polling
      // while deletions and access changes still come from the current snapshot.
      const previous=pageRef.current;
      if(!before&&!historyBefore&&previous?.closed_months?.length>12){
        const oldest=previous.closed_months.at(-1).month;
        while(result.next_history_before&&result.closed_months.at(-1)?.month>oldest){
          if(sequence.current!==seq)return;
          params.set('history_before',result.next_history_before);
          const older=await api('expenses/ledger?'+params);
          result.closed_months.push(...older.closed_months);
          result.next_history_before=older.next_history_before;
        }
      }
      if(sequence.current!==seq)return;
      const old=pageRef.current;
      let next=result;
      if(old&&historyBefore){next={...old,closed_months:[...(old.closed_months||[]),...result.closed_months],next_history_before:result.next_history_before};}
      else if(old&&before!=null){
        const seen=new Set(old.items.map(item=>item.id));
        next={...old,items:[...old.items,...result.items.filter(item=>!seen.has(item.id))],next_before:result.next_before};
      }else if(old?.items.length&&result.items.some(item=>item.seq===old.items[0].seq)){
        const seen=new Set(result.items.map(item=>item.id));
        const older=old.items.filter(item=>!seen.has(item.id));
        if(older.length)next={...result,items:[...result.items,...older],next_before:old.next_before};
      }
      if(scroll.current){
        const box=scroll.current;
        position.current=before!=null?{top:box.scrollTop}:old&&box.scrollTop>50?{top:box.scrollTop,height:box.scrollHeight}:{top:0};
      }
      pageRef.current=next;setPage(next);setError('');
    }catch(e){
      if(sequence.current!==seq)return;
      setError(e.message);
      if(e.status===403||e.status===401||e.status===404){pageRef.current=null;setPage(null);closeManage();removed();}
    }finally{if(sequence.current===seq){pending.current=false;setBusy(false);}}
  },[wallet.id,month,closeManage,removed]);

  useEffect(()=>{
    load();
    const refresh=()=>{if(document.visibilityState==='visible'&&!pending.current)load();};
    document.addEventListener('visibilitychange',refresh);
    const timer=shared?setInterval(refresh,30000):null;
    return ()=>{sequence.current++;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[load,shared]);
  React.useLayoutEffect(()=>{
    const box=scroll.current;
    if(!box)return;
    const pos=position.current;position.current=null;
    box.scrollTop=pos?.height!=null?pos.top+box.scrollHeight-pos.height:pos?.top??0;
  },[page,shared]);

  function saved(day,clearComposer=false){
    setEditor(null);pageRef.current=null;
    if(clearComposer&&editor?.fromComposer){clearSentExpenseDraft(drafts,draftKey,editor.sentText);setComposerVersion(value=>value+1);}
    if(day.slice(0,7)!==month)setMonth(day.slice(0,7));
    else load();
  }
  const today=cafeDay(),currentMonth=today.slice(0,7),closed=month<currentMonth;
  function more(){return <button className="text-button expense-more" disabled={busy} onClick={()=>load(page.next_before)}>{shared?'Более ранние покупки':'Показать ещё'}</button>;}
  return <>
    <div className="expense-period"><MonthControl month={month} setMonth={setMonth}/>{month!==currentMonth&&<button className="text-button" onClick={()=>setMonth(currentMonth)}>Текущий месяц</button>}</div>
    <ExpenseComposer key={composerVersion} wallet={wallet} day={today} month={month} drafts={drafts} draftKey={draftKey} openEditor={draft=>setEditor({draft,fromComposer:true,sentText:drafts.get(draftKey)})} added={day=>saved(day)}/>
    <FormError message={error}/>
    {error&&<button className="button secondary" disabled={busy} onClick={()=>load()}>Повторить загрузку</button>}
    {!page&&busy&&<p role="status" className="muted">Загрузка расходов…</p>}
    {page&&<>
      <SpendingBreakdown data={page} closed={closed}/>
      <details className="expense-history panel expense-chat" open>
        <summary className="expense-history-head"><h2>{shared?'Чат общих расходов':'Чат личных расходов'}<ChevronDown className="expense-expand" size={18} aria-hidden="true"/></h2>
        </summary>
        {!page.items.length?<Empty icon={ReceiptText} title="Покупок за месяц пока нет"/>:
          <div className="expense-entries" ref={scroll} tabIndex={0} aria-label={shared?'История общих покупок':'История личных покупок'}>
            <ul>{page.items.map(item=><li key={item.id}>
              <CategoryIcon category={item.category}/><div className="expense-entry-copy">
                {shared&&<strong className="expense-author">{item.author_name}</strong>}
                <span className="expense-entry-title">{item.description}</span><small><time dateTime={item.day}>{titleDay(item.day,shortDay)}</time> · {expenseCategories[item.category]}</small>
                {item.author===viewerId&&suggestExpenseCategory(item.description)!=='other'&&suggestExpenseCategory(item.description)!==item.category&&<button type="button" className="text-button expense-category-suggestion" onClick={()=>setEditor({entry:item})}>Предложенная категория: {expenseCategories[suggestExpenseCategory(item.description)]}. Изменить</button>}
              </div><b>{money(item.amount_kopecks)}</b>
              {item.author===viewerId&&<div className="expense-entry-actions">
                <IconButton icon={Pencil} label={'Изменить расход · '+item.description} onClick={()=>setEditor({entry:item})}/>
                <IconButton icon={Trash2} label={'Удалить расход · '+item.description} onClick={()=>setDeleting(item)}/>
              </div>}
            </li>)}</ul>
            {page.next_before!=null&&more()}
          </div>}
      </details>
      {(page.closed_months||[]).filter(summary=>summary.month!==month).map(summary=><MonthReceipt key={summary.month} summary={summary} setMonth={setMonth}/>)}
      {page.next_history_before&&<button className="text-button" disabled={busy} onClick={()=>load(null,page.next_history_before)}>Более ранние месяцы</button>}
      {deleting&&<DeleteExpense wallet={wallet} entry={deleting} close={()=>setDeleting(null)} deleted={()=>{setDeleting(null);pageRef.current=null;load();}}/>}
      {manage&&shared&&wallet.can_manage&&<PeopleDialog members={page.members} close={closeManage} onChanged={()=>load()}/>}
    </>}
      {editor&&<ExpenseEditor wallet={wallet} month={month} draft={editor.draft} entry={editor.entry} close={()=>setEditor(null)} saved={day=>saved(day,true)}/>}
  </>;
}

export default function Expenses({viewer,onActivity}){
  const draftStore=useRef({viewer:viewer.id,entries:new Map()});
  if(draftStore.current.viewer!==viewer.id)draftStore.current={viewer:viewer.id,entries:new Map()};
  useEffect(()=>watchExpenseDraftStore(draftStore.current.entries),[viewer.id]);
  const [books,setBooks]=useState(null),[walletId,setWalletId]=useState(''),[month,setMonth]=useState(()=>cafeDay().slice(0,7));
  const [manage,setManage]=useState(false),[error,setError]=useState(''),[responding,setResponding]=useState(false);
  const current=useRef(0),lock=useRef(false),selection=useRef({viewer:viewer.id,wallet:'',revision:0});
  if(selection.current.viewer!==viewer.id)selection.current={viewer:viewer.id,wallet:'',revision:0};
  const load=useCallback(async(preferredWallet)=>{
    const id=++current.current,revision=selection.current.revision;
    try{
      const data=await api('expenses');
      if(current.current!==id)return;
      const selected=selection.current;
      const next=chooseWallet(data.wallets,{preferred:selected.revision===revision?preferredWallet:'',
        current:selected.wallet,stored:storedWallet(viewer.id)});
      selected.wallet=next;setWalletId(next);rememberWallet(viewer.id,next);
      setBooks(data);setError('');
    }catch(e){if(current.current===id)setError(e.message);}
  },[viewer.id]);
  useEffect(()=>{
    load();
    let lastMonth=cafeDay().slice(0,7);
    function updateMonth(){
      if(document.visibilityState!=='visible')return;
      const now=cafeDay().slice(0,7),previous=lastMonth;
      if(previous===now)return;
      lastMonth=now;
      setMonth(selected=>selected===previous?now:selected);
    }
    const refresh=()=>{if(document.visibilityState==='visible'){updateMonth();load();}};
    const timer=setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{current.current++;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[load,viewer.id]);
  const closeManage=useCallback(()=>setManage(false),[]);
  async function respond(invitation,answer){
    if(lock.current)return;
    const revision=selection.current.revision;
    lock.current=true;setResponding(true);setError('');
    try{
      await api('expenses',{action:answer,id:invitation.id});
      const accepted=answer==='accept'&&selection.current.revision===revision;
      if(accepted){selection.current.wallet=invitation.wallet_id;setWalletId(invitation.wallet_id);rememberWallet(viewer.id,invitation.wallet_id);}
      await load(accepted?invitation.wallet_id:undefined);onActivity?.();
    }
    catch(e){setError(e.message);}
    finally{lock.current=false;setResponding(false);}
  }
  function select(id){selection.current.revision++;selection.current.wallet=id;setWalletId(id);rememberWallet(viewer.id,id);}
  const wallet=books?.wallets.find(w=>w.id===walletId);
  const ownShared=books?.wallets.find(w=>w.scope==='shared'&&w.can_manage);
  return <div className="expenses-page">
    <header className="page-heading expense-heading"><h2>Мои расходы</h2>
      {ownShared&&wallet?.can_manage&&<button className="button secondary" onClick={()=>{select(ownShared.id);setManage(true);}}>
        <UserPlus size={17}/>{wallet.scope==='personal'?'Пригласить коллегу':'Участники'}
      </button>}
    </header>
    <FormError message={error}/>{error&&<button className="text-button" onClick={load}>Обновить раздел</button>}
    {!books&&!error&&<p role="status" className="muted">Загрузка…</p>}
    {books?.invitations.map(invitation=><section className="expense-invite panel" key={invitation.id}>
      <Users size={22} aria-hidden="true"/><div><h2>Приглашение в общие расходы</h2><p>{invitation.owner_name} приглашает вас вместе вести расходы.</p></div>
      <div className="expense-inline-actions"><button className="button primary" disabled={responding} onClick={()=>respond(invitation,'accept')}><Check size={16}/>Принять</button>
      <button className="button secondary" disabled={responding} onClick={()=>respond(invitation,'decline')}>Отклонить</button></div>
    </section>)}
    {books&&books.wallets.length===0&&books.invitations.length===0&&<Empty icon={Wallet} title="Общих расходов пока нет">Здесь появятся приглашения к совместному учёту.</Empty>}
    {books?.wallets.length>0&&<div className="expense-wallets" data-swipe-tabs role="group" aria-label="Выбор расходов">
      {['mine','invited'].filter(group=>group==='mine'||books.wallets.some(w=>!w.can_manage)).map(group=><div key={group} className="expense-wallet-group"><strong>{group==='mine'?'Мои счета':'По приглашению'}</strong>{books.wallets.filter(w=>group==='mine'?w.can_manage&&(w.scope==='personal'||w.id===walletId||!books.wallets.some(x=>!x.can_manage)||w.has_activity):!w.can_manage).map(w=><button type="button" key={w.id} aria-pressed={w.id===walletId} onClick={()=>{select(w.id);setManage(false);}}>
        {w.scope==='personal'?<LockKeyhole size={16}/>:<Users size={16}/>}<span>{walletTitle(w)}</span>
      </button>)}</div>)}
    </div>}
    {wallet&&<Ledger key={viewer.id+'/'+wallet.id+'/'+month} wallet={wallet} month={month} setMonth={setMonth} manage={manage} closeManage={closeManage} removed={load} viewerId={viewer.id} drafts={draftStore.current.entries}/>}
  </div>;
}
