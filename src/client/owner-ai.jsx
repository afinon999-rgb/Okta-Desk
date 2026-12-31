import PrestoChat from './presto-chat.jsx';
import OwnerPresto from './owner-presto.jsx';
import DiagnosticPanel from './diagnostic-panel.jsx';
import React, {useEffect, useRef, useState} from 'react';
import {BotMessageSquare, Send} from 'lucide-react';
import {api, Field, Select, Dialog, FormError, Empty, MetaTime} from './ui.jsx';

import {apiWithTimeout} from './api.js';
import {pollWhileVisible, refreshRequests} from './refresh.js';

const labels = {queued:'Ожидает компьютера', running:'В работе', paused:'Пауза', stopped:'Остановлено', completed:'Завершено'};
const finished = job => ['completed', 'stopped'].includes(job.status);

export default function OwnerAI({brew}) {
  const [diagnostics,showDiagnostics]=useState(false);
  const [jobs, setJobs] = useState([]);
  const [selected, select] = useState('');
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
    if (typeof result.paired === 'boolean') {
      setDevice({paired:result.paired, online:result.online});
      if (!result.code_pending) setPairCode('');
    }
  }
  const id = useRef(crypto.randomUUID());
  const mounted = useRef(true), pendingRead = useRef(null), working = useRef(false);

  const [reads] = useState(refreshRequests);

  function cancelReads(){
    reads.invalidate();
    pendingRead.current?.abort();
    pendingRead.current=null;
  }
  function load() {
    if (document.hidden || working.current || !mounted.current) return;
    return reads.run(async current => {
      if (!current() || document.hidden || working.current || !mounted.current) return;
      const request=apiWithTimeout('owner-ai');
      pendingRead.current=request;
      try {
        const result = await request.result;
        if (current() && mounted.current && !working.current) {
          apply(result);
          setConnectionError('');
        }
      } catch (e) {
        if (current() && mounted.current) setConnectionError(e.message);
      } finally {
        if(pendingRead.current===request)pendingRead.current=null;
        if (current() && mounted.current) setLoading(false);
      }
    }, true);
  }
  useEffect(() => {
    mounted.current = true;
    const stop = pollWhileVisible(5000, load, cancelReads);
    return () => { mounted.current = false; cancelReads(); stop(); };
  }, []);

  async function send(action, jobId) {
    if (working.current) return;
    working.current = true;
    cancelReads();
    setBusy(action);
    setError('');
    try {
      const result = await api('owner-ai', {
        action, id:jobId || id.current,
        ...(action === 'pair' && device.paired ? {replace:true} : {}),
        ...(action === 'create' ? {prompt:(checkOnly ? '[Проверка] ' : '') + prompt} : {})
      });
      if (!mounted.current) return;
      apply(result);
      if (result.code) {setPairCode(result.code); setCodeExpires(result.expires);}
      if (action === 'revoke') setPairCode('');
      if (action === 'create') {
        select(id.current);
        id.current = crypto.randomUUID();
        setPrompt('');
      }
      setConfirm(null);
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      working.current = false;
      if (mounted.current) setBusy('');
      load();
    }
  }

  const job = jobs.find(item => item.id === selected) || jobs[0];
  const stopLabel = confirm?.action === 'pair' ? 'Заменить компьютер' : confirm?.action === 'revoke' ? 'Отозвать' : confirm?.action === 'stop-all' ? 'Остановить всё' : 'Остановить';
  return <section className="desk-work owner-ai">
    {connectionError && <div className="connection-error" role="alert"><span>{connectionError}</span><button className="button secondary" onClick={load}>Повторить</button></div>}
    <div className="owner-ai-top">
      <div className="owner-ai-private"><BotMessageSquare size={22}/><span>Видно только вам</span><span className="muted" role="status">{loading ? 'Проверяем связь' : connectionError ? 'Статус компьютера неизвестен' : device.online ? 'Компьютер на связи' : device.paired ? 'Компьютер не в сети' : 'Компьютер не подключён'}</span></div>
      {brew&&<><PrestoChat/><OwnerPresto/></>}
      {brew&&<button type="button" className="button secondary" onClick={()=>showDiagnostics(true)}>Диагностика</button>}
      {brew&&diagnostics&&<DiagnosticPanel close={()=>showDiagnostics(false)}/>}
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
    {loading ? <p role="status">Загружаем поручения…</p> : !jobs.length && !connectionError ? <Empty title="Поручений пока нет"/> : null}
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
    {!!jobs.length && <div>
      <div className="owner-ai-history-heading"><h3>История поручений</h3>{jobs.some(item => !finished(item)) && <button className="button secondary" disabled={!!busy} onClick={() => {setError(''); setConfirm({action:'stop-all', id:crypto.randomUUID()});}}>Остановить всё</button>}</div>
      <div className="desk-records owner-ai-history">{jobs.map(item => <button key={item.id} className={'owner-ai-record' + (job?.id === item.id ? ' selected' : '')} aria-pressed={job?.id === item.id} onClick={() => select(item.id)}>
        <span className="owner-ai-record-prompt">{item.prompt}</span><span className="owner-ai-meta"><span>{labels[item.status]}</span><MetaTime at={item.created}/></span>
      </button>)}</div>
    </div>}
    {confirm && <Dialog title={stopLabel + '?'} onClose={() => {if (!busy) {setConfirm(null); setError('');}}}>
      <FormError message={error}/><p>{confirm.action === 'pair' ? 'Прежний компьютер потеряет доступ. Текущие этапы будут приостановлены.' : confirm.action === 'revoke' ? 'Компьютер потеряет доступ к поручениям. Для продолжения понадобится новое сопряжение.' : 'Текущий процесс будет прерван. Поздний ответ не сохранится.'}</p>
      <div className="owner-ai-actions"><button className="button secondary" disabled={!!busy} onClick={() => {setConfirm(null); setError('');}}>Отмена</button><button className="button danger-bg" disabled={!!busy} onClick={() => send(confirm.action, confirm.id)}>{stopLabel}</button></div>
    </Dialog>}
  </section>;
}
