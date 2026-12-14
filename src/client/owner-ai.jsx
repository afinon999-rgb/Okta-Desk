import React, {useEffect, useRef, useState} from 'react';
import {BotMessageSquare, Send} from 'lucide-react';
import {api, Field, Select, Dialog, FormError, Empty, MetaTime} from './ui.jsx';

const labels = {queued:'Ожидает компьютера', running:'В работе', paused:'Пауза', stopped:'Остановлено', completed:'Завершено'};
const finished = job => ['completed', 'stopped'].includes(job.status);

export default function OwnerAI() {
  const [jobs, setJobs] = useState([]);
  const [detail, setDetail] = useState(null);
  const [page, setPage] = useState({});
  const [counts, setCounts] = useState({all:0,active:0});
  const [queue, setQueue] = useState({paused:0,reason:''});
  const view = useRef({filter:'all'});
  function select(id) {view.current.selected=id; revision.current++; load();}
  function navigate(cursor, direction, filter=view.current.filter) {view.current={...view.current,cursor:cursor || '',direction,filter,selected:filter!==view.current.filter?'':view.current.selected,anchor:cursor && filter===view.current.filter?(view.current.anchor || page.anchor):''}; revision.current++;load();}
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [pairCode, setPairCode] = useState('');
  const [checkOnly, setCheckOnly] = useState(true);
  const [device, setDevice] = useState({paired:false, online:false});
  const [codeExpires, setCodeExpires] = useState(0);
  function apply(result) {
    if (result.jobs) setJobs(result.jobs);
    if (result.page) {setPage(result.page); if (view.current.cursor) view.current.anchor=result.page.anchor; else delete view.current.anchor;}
    if (result.selected) {setDetail(result.selected); view.current.selected=result.selected.id;} else if (result.selected === null) setDetail(null);
    if (result.counts) setCounts(result.counts);
    if (result.queue) setQueue(result.queue);
    if (typeof result.paired === 'boolean') {
      setDevice({paired:result.paired, online:result.online});
      if (!result.code_pending) setPairCode('');
    }
  }
  const id = useRef(crypto.randomUUID());
  const mounted = useRef(true), revision = useRef(0), working = useRef(false);

  async function load() {
    if (working.current) return;
    const rev = revision.current;
    try {
      const result = await api('owner-ai?' + new URLSearchParams(view.current));
      if (mounted.current && rev === revision.current && !working.current) {
        apply(result);
        setConnectionError('');
      }
    } catch (e) {
      if (mounted.current && rev === revision.current) setConnectionError(e.message);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, 5000);
    return () => { mounted.current = false; clearInterval(timer); };
  }, []);

  async function send(action, jobId) {
    if (working.current) return;
    working.current = true;
    revision.current++;
    setBusy(action);
    setError('');
    try {
      const result = await api('owner-ai', {
        action, id:jobId || id.current, pageQuery:action==='create'?{filter:'all',selected:id.current}:{...view.current},
        ...(action === 'pair' && device.paired ? {replace:true} : {}),
        ...(action === 'create' ? {prompt:(checkOnly ? '[Проверка] ' : '') + prompt} : {})
      });
      apply(result);
      if (result.code) {setPairCode(result.code); setCodeExpires(result.expires);}
      if (action === 'revoke') setPairCode('');
      if (action === 'create') {
        view.current={filter:'all',selected:id.current,anchor:result.page?.anchor};
        id.current = crypto.randomUUID();
        setPrompt('');
      }
      setConfirm(null);
    } catch (e) {
      setError(e.message);
    } finally {
      working.current = false;
      setBusy('');
    }
  }

  const job = detail;
  const stopLabel = confirm?.action === 'pair' ? 'Заменить компьютер' : confirm?.action === 'revoke' ? 'Отозвать' : confirm?.action === 'stop-all' ? 'Остановить всё' : 'Остановить';
  return <section className="desk-work owner-ai">
    {connectionError && <div className="connection-error" role="alert"><span>{connectionError}</span><button className="button secondary" onClick={load}>Повторить</button></div>}
    <div className="owner-ai-top">
      <div className="owner-ai-private"><BotMessageSquare size={22}/><span>Видно только вам</span><span className="muted" role="status">{loading ? 'Проверяем связь' : connectionError ? 'Статус компьютера неизвестен' : device.online ? 'Компьютер на связи' : device.paired ? 'Компьютер не в сети' : 'Компьютер не подключён'}</span></div>
      <details className="owner-ai-connection"><summary>Подключение</summary>
        <p className="muted">Для выполнения нужен подключённый компьютер в поддерживаемой стране.</p>
        <div className="owner-ai-actions">
          <button className="button secondary" disabled={!!busy} onClick={() => {setError(''); device.paired ? setConfirm({action:'pair', id:crypto.randomUUID()}) : send('pair', crypto.randomUUID());}}>Подключить компьютер</button>
          <button className="button secondary" disabled={!!busy} onClick={() => {setError(''); setConfirm({action:'revoke', id:crypto.randomUUID()});}}>Отозвать подключение</button>
        </div>
        {pairCode && !connectionError && codeExpires > Date.now() && <p>Одноразовый код на 5 минут: <code>{pairCode}</code></p>}
      </details>
    </div>
    <form className="form" onSubmit={event => {event.preventDefault(); send('create');}}>
      <Field label="Режим"><Select value={checkOnly ? 'check' : 'edit'} onChange={event => setCheckOnly(event.target.value === 'check')}>
        <option value="check">Проверка</option><option value="edit">Разработка</option>
      </Select></Field>
      <Field label="Что поручить команде?"><textarea required maxLength={11980} value={prompt} onChange={event => setPrompt(event.target.value)} rows={3}/></Field>
      <FormError message={error}/>
      <button className="button primary owner-ai-send" disabled={!!busy || !prompt.trim()}><Send size={18}/>{busy === 'create' ? 'Отправляем…' : 'Отправить'}</button>
    </form>
    <div className="owner-ai-actions owner-ai-queue-tools">
      <button disabled={!!busy} className="button secondary" aria-pressed={view.current.filter==='active'} onClick={()=>navigate('', '', 'active')}>Активные · {counts.active}</button>
      <button disabled={!!busy} className="button secondary" aria-pressed={view.current.filter==='all'} onClick={()=>navigate('', '', 'all')}>Все · {counts.all}</button>
      {counts.active>0 && <button className="button secondary" disabled={!!busy} onClick={()=>{setError('');setConfirm({action:'stop-all',id:crypto.randomUUID()});}}>Остановить всё</button>}
    </div>
    <p className="muted">Для экономии работает один исполнитель. При остатке Codex 20% или неизвестном лимите вся очередь ждёт вашего возобновления. Управление и простой не вызывают модели.</p>
    {!!queue.paused && <div role="status"><p>{queue.reason}</p><p className="muted">Управление и ожидание не вызывают модели. Уже подтверждённые этапы сохранены.</p><button className="button secondary" disabled={!!busy} onClick={()=>send('queue-resume',crypto.randomUUID())}>Возобновить очередь</button></div>}
    {loading ? <p role="status">Загружаем поручения…</p> : !jobs.length && !connectionError ? <Empty title={view.current.filter==='active'?'Нет активных поручений':'Поручений пока нет'}/> : null}
    {job && <article className="owner-ai-result">
      <h3>{job.prompt}</h3>
      <div className="owner-ai-meta" role="status"><span className="desk-status">{labels[job.status]}</span><span className="owner-ai-stage">Этап {Math.min(job.stage + 1, 5)} из 5</span><MetaTime at={job.created}/></div>
      {job.error && <p role="alert">{job.error}</p>}
      <div className="owner-ai-actions">
        {['queued', 'running'].includes(job.status) && <button className="button secondary" disabled={!!busy} onClick={() => send('pause', job.id)}>Пауза</button>}
        {job.status === 'paused' && <button className="button secondary" disabled={!!busy} onClick={() => send('resume', job.id)}>Продолжить</button>}
        {!finished(job) && <button className="button secondary" disabled={!!busy} onClick={() => {setError(''); setConfirm({action:'stop', id:job.id});}}>Остановить</button>}
      </div>
      <div className="desk-response"><h3>Результат</h3><div className="desk-verbatim">{job.result || 'Команда ещё не подготовила ответ.'}</div></div>
      <div><h3>Этапы команды</h3>
        {!job.events.length && <p className="muted">Подтверждённых этапов пока нет.</p>}
        {job.events.map((event, index) => <details className="owner-ai-event" key={index}>
          <summary>{index + 1}. {event.role} · {event.skipped ? 'Не требуется' : 'Выполнено'}</summary>
          <div className="desk-verbatim">{event.answer}</div>
          <p className="muted">{event.model} · {event.effort}</p>
          <details><summary>Технические данные</summary><code>{event.sha}</code></details>
        </details>)}
      </div>
    </article>}
    <div>
      <h3>История поручений</h3>
      <div className="desk-records owner-ai-history">{jobs.map(item => <button key={item.id} disabled={!!busy} className={'owner-ai-record' + (job?.id === item.id ? ' selected' : '')} aria-pressed={job?.id === item.id} onClick={() => select(item.id)}>
        <span className="owner-ai-record-prompt">{item.prompt}</span><span className="owner-ai-meta"><span>{labels[item.status]}</span><MetaTime at={item.created}/></span>
      </button>)}</div>
      {!jobs.length && !loading && <p className="muted">{view.current.filter==='active' && counts.active===0 ? 'Нет активных поручений' : 'На этой странице поручений нет.'}</p>}
      <div className="owner-ai-actions"><button className="button secondary" disabled={!page.newer || !!busy} onClick={()=>navigate(page.newer,'newer')}>Назад</button><button className="button secondary" disabled={!page.older || !!busy} onClick={()=>navigate(page.older,'older')}>Далее</button><button disabled={!!busy} className="button secondary" onClick={()=>{view.current={filter:view.current.filter,selected:view.current.selected};revision.current++;load();}}>К началу</button></div>
    </div>
    {confirm && <Dialog title={stopLabel + '?'} onClose={() => {if (!busy) {setConfirm(null); setError('');}}}>
      <FormError message={error}/><p>{confirm.action === 'pair' ? 'Прежний компьютер потеряет доступ. Текущие этапы будут приостановлены.' : confirm.action === 'revoke' ? 'Компьютер потеряет доступ к поручениям. Для продолжения понадобится новое сопряжение.' : 'Текущий процесс будет прерван. Поздний ответ не сохранится.'}</p>
      <div className="owner-ai-actions"><button className="button secondary" disabled={!!busy} onClick={() => {setConfirm(null); setError('');}}>Отмена</button><button className="button danger-bg" disabled={!!busy} onClick={() => send(confirm.action, confirm.id)}>{stopLabel}</button></div>
    </Dialog>}
  </section>;
}
