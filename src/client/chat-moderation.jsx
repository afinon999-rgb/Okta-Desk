import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ChevronLeft, ChevronRight, LockKeyhole} from 'lucide-react';
import {Avatar, Dialog, Field, FormError, Select, api} from './ui.jsx';
import {SearchBox, qFilter} from './search-box.jsx';

const deadline = new Intl.DateTimeFormat('ru-RU', {
  timeZone:'Europe/Moscow', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'
});

function muteLabel(mute) {
  if (!mute) return 'Может писать';
  return mute.until ? `Только чтение до ${deadline.format(mute.until)} МСК` : 'Только чтение до отмены';
}

export function ReadOnlyChat({mute,children}) {
  return <div className="chat-readonly chat-mute-notice" role="status">
    <LockKeyhole size={18} aria-hidden="true"/><span><strong>Вам доступно только чтение</strong>
    <small>{mute.until ? `Отправка откроется ${deadline.format(mute.until)} МСК.` : 'Руководитель может снова разрешить отправку.'}</small></span>
    {children}
  </div>;
}

export function ChatModeration({topic, region, scope, onClose}) {
  const [members, setMembers] = useState(null), [selected, setSelected] = useState('');
  const [query, setQuery] = useState(''), [duration, setDuration] = useState('hour');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef(false), request = useRef(0), heading = useRef(null), list = useRef(null), lastSelected = useRef('');
  const path = 'chat/moderation?' + new URLSearchParams({topic_id:topic.id, region});
  const load = useCallback(async () => {
    const revision = ++request.current;
    try {
      const data = await api(path);
      if (request.current === revision) {
        setMembers(data.members);
        setSelected(id => data.members.some(person => person.id === id) ? id : '');
      }
    } catch (err) {
      if (request.current === revision) {
        setError(err.message);
        if ([403,404].includes(err.status)) { setMembers(null); setSelected(''); }
      }
    }
  }, [path]);
  useEffect(() => {
    load();
    return () => { ++request.current; };
  }, [load]);
  const member = members?.find(person => person.id === selected);
  const nextExpiry = members?.reduce((first, person) => Math.min(first, person.mute?.until ?? Infinity), Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(load, Math.max(0, nextExpiry - Date.now()) + 200);
    return () => clearTimeout(timer);
  }, [load, nextExpiry]);
  useEffect(() => {
    if (selected) heading.current?.focus();
    else if (lastSelected.current) [...(list.current?.children || [])].find(button => button.dataset.member === lastSelected.current)?.focus();
  }, [selected]);
  async function save(choice) {
    if (!member || pending.current) return;
    pending.current = true;
    ++request.current;
    setBusy(true); setError('');
    try {
      const updated = await api(path, {topic_id:topic.id, member_id:member.id, duration:choice, version:member.version});
      setMembers(items => items?.map(person => person.id === member.id ? {...person, mute:updated.mute, version:updated.version} : person));
      await load();
    } catch (err) {
      setError(err.message);
      if ([403,404,409].includes(err.status)) await load();
    } finally { pending.current = false; setBusy(false); }
  }
  const filtered = members?.filter(person => qFilter(`${person.name} ${person.role_label}`, query));
  return <Dialog title="Кто может писать" onClose={() => { if (!pending.current) onClose(); }}>
    <div className="chat-moderation">
      <p className="moderation-scope">{scope}</p>
      {member ? <>
        <button type="button" className="text-button moderation-back" disabled={busy} onClick={() => { setError(''); setSelected(''); }}><ChevronLeft size={17}/>К списку сотрудников</button>
        <div className="moderation-person"><Avatar id={member.id} version={member.avatar_version} name={member.name}/><div><h3 tabIndex={-1} ref={heading}>{member.name}</h3><small>{member.role_label}</small></div></div>
        <p className="moderation-status" role="status">{muteLabel(member.mute)}</p>
        <Field label={member.mute ? 'Изменить срок ограничения' : 'Ограничить отправку в этом чате'}><Select disabled={busy} value={duration} onChange={event => setDuration(event.target.value)}>
          <option value="hour">На 1 час</option><option value="day">На 24 часа</option><option value="unlimited">До отмены</option>
        </Select></Field>
        <div className="moderation-actions">
          {member.mute && <button type="button" className="button primary" disabled={busy} onClick={() => save('off')}>Разрешить отправку</button>}
          <button type="button" className={'button '+(member.mute ? 'secondary' : 'primary')} disabled={busy} onClick={() => save(duration)}>{member.mute ? 'Сохранить срок' : 'Ограничить отправку'}</button>
        </div>
      </> : <>
        <SearchBox value={query} onChange={setQuery} placeholder="Имя или должность"/>
        {members && <div className="moderation-list" ref={list}>
          {filtered.map(person => <button type="button" key={person.id} data-member={person.id} onClick={() => {
            lastSelected.current = person.id; setSelected(person.id); setDuration('hour'); setError('');
          }}><Avatar small id={person.id} version={person.avatar_version} name={person.name}/><span><strong>{person.name}</strong><small>{person.role_label}{person.mute && <> · {muteLabel(person.mute)}</>}</small></span><ChevronRight size={17} aria-hidden="true"/></button>)}
        </div>}
        {!members && !error && <p className="muted" role="status">Загружаем сотрудников…</p>}
        {members && !filtered.length && <p className="muted" role="status">{query ? 'Сотрудники не найдены.' : 'В этом чате нет сотрудников, для которых вы можете изменить доступ.'}</p>}
      </>}
      <FormError message={error}/>
      {error && !members && <button type="button" className="button secondary" onClick={() => { setError(''); load(); }}>Повторить</button>}
    </div>
  </Dialog>;
}
