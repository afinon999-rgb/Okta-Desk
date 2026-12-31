import {pushAreas,sampleCounts} from '../section-codes.js';
import React,{useEffect,useRef,useState} from 'react';
import {api,Dialog,FormError,MetaTime} from './ui.jsx';

const areaNames={
  PhotoViewer:'Просмотр фото',mediaPlayer:'Просмотр видео',mediaFile:'Чтение выбранного файла',cameraCapture:'Камера и микрофон',
  pushAndroid:'Уведомления чата · Android', 'push/android':'Уведомления Android','push/device':'Подписка на уведомления',
  'push/test':'Проверка уведомлений','push/config':'Настройки уведомлений','activity/notices':'Оповещения',
  'entry/upload':'Файл дневника','uploads/begin':'Начало загрузки','uploads/part':'Часть файла',
  'uploads/status':'Проверка загрузки','uploads/finish':'Завершение загрузки','uploads/cancel':'Отмена загрузки',
  'document-page':'Страница документа','work-materials':'Материалы','home-materials':'Материалы на главной',
  'material/media':'Файл материала',support:'Обращения','support/messages':'Переписка по обращению',
  'support/update':'Ответ по обращению','support/feedback':'Проверка исправления','support/edit':'Изменение обращения',
  'invoice-folders':'Папки накладных','invoice-archive':'Архив накладных','invoice-edit':'Правка накладной',
  writeoffs:'Списания','writeoffs/edit':'Правка списания','writeoffs/remove':'Удаление списания',
  recipes:'Техкарты','recipes/drive':'Обновление техкарт',payroll:'Зарплата','payroll/matrix':'Расчёт зарплаты',
  'payroll/rates':'Ставки','expenses/ledger':'Журнал расходов',schedule:'График смен','schedule/published':'Опубликованный график',
  'schedule/source':'Источник графика','schedule/extra-hours':'Дополнительные часы','account/team':'Сотрудники',
  'account/staff-profile':'Карточка сотрудника','staff/applications':'Заявки на регистрацию','account/contact':'Контакт',
  'account/contact-directory':'Справочник','account/owner-directory':'Справочник владельца',achievements:'Достижения',
  'direct/scheduled':'Отложенные сообщения','direct/scheduled/cancel':'Отмена отправки','chat/participants':'Участники чата',
  'chat/forward-targets':'Получатели','chat/message-info':'Сведения о сообщении','chat/moderation':'Модерация',
  'mentions/target':'Переход к упоминанию',notebook:'Заметки','storage/usage':'Хранилище','topic/common-archive':'Архив',
  'letters/inbox':'Письма','letters/create':'Новое письмо','letters/reply':'Ответ на письмо',stickers:'Стикеры',
  'task/comments':'Комментарии к задаче',task:'Задача',done:'Отметка задачи',profile:'Профиль',
  'entry/remove':'Удаление записи','entry/restore':'Восстановление записи','message/pin':'Закрепление сообщения',
  'message/unread':'Непрочитанные','topic/remove':'Удаление темы',topic:'Тема','group-topic':'Тема группы',
  'direct/group':'Группа','direct/group-invite':'Приглашение в группу',
  pushApple:'Уведомления чата · Apple',pushWeb:'Уведомления чата · браузер',
  Chats:'Чат',thread:'Сообщения',tail:'Новые сообщения',history:'История чата',shared:'Архив чата',around:'Переход к сообщению',
  'chat/target':'Переход в чат','chat/search':'Поиск в чате',message:'Сообщение',save:'Сохранение',upload:'Загрузка файла',
  read:'Прочтение чата','mentions/read':'Прочтение упоминания','chat/forward':'Пересылка',direct:'Личный чат',
  'direct/group-member':'Участие в группе','topic/preference':'Настройки чата','message/reaction':'Реакция',
  'message/edit':'Правка сообщения','message/delete':'Удаление сообщения','voice-message':'Голосовое сообщение',
  'video-message':'Видеокружок','chat-file-message':'Сообщение с файлом',
  launch:'Запуск',state:'Обновление данных',activity:'Изменения',Materials:'Материалы',material:'Материал',Overview:'Главная',
  news:'Новости',Tasks:'Задачи',entries:'Дневник',warehouses:'Склад',expenses:'Расходы',section:'Раздел'
};
const stages={js:'Загрузка кода',css:'Загрузка оформления',render:'Отображение экрана',headers:'Ожидание ответа',
  body:'Чтение ответа',stream:'Получена часть данных',write:'Отправка',server:'Обработка на сервере',done:'Повтор'};
const reasons={
  noFrames:'Воспроизведение началось без изображения',decodeFailed:'Не удалось декодировать видео',
  unreadable:'Устройство не отдало файл',permissionDenied:'Доступ к камере или микрофону не получен',
  recorderFailed:'Не удалось начать или завершить запись',
  slow:'Загрузка заняла 10 секунд или дольше',httpFormat:'В ответе с ошибкой не удалось прочитать JSON',
  replaced:'Зависший запрос заменён после восстановления связи',unconfirmed:'Нет подтверждения тестового уведомления',
  pushCredentials:'Сервис отклонил данные авторизации',pushDeferred:'Сервис отложил приём уведомления',
  pushQueued:'Сервис отклонил отправку. Назначен повтор',pushGone:'Подписка устройства устарела',
  pushRefused:'Сервис отклонил отправку',pushUncertain:'Нет подтверждения приёма от сервиса',
  pushConfig:'Не удалось подготовить уведомление',db_busy:'База занята',disk_full:'На сервере закончилось место',network:'Не удалось получить данные',http:'Сервер вернул ошибку',incomplete:'Файл получен не полностью',
  deadline:'Истекло время ожидания',json:'Ответ не удалось разобрать',syntax:'Ошибка синтаксиса',type:'Ошибка типа данных',
  reference:'Не найдено значение',range:'Значение вне диапазона',other:'Внутренняя ошибка',recovered:'Повторное чтение прошло',visible:'Показана ошибка раздела'};
const networks={unknown:'Сеть неизвестна',wifi:'Wi-Fi',cellular:'Мобильная сеть',offline:'Без сети'};
const clients={web:'Браузер',android:'Android',standalone:'С рабочего стола',server:'Сервер'};

function Incident({rows,show,person,busy,canIdentify}){
  const first=rows[0];
  const push=pushAreas.has(first.area);
  return <article className="failure-record">
    <div className="owner-ai-history-heading"><strong>{areaNames[first.area]||'Данные раздела'}</strong><MetaTime at={first.at}/></div>
    <p>{push?'Отправка':stages[first.stage]} · {reasons[first.cause]}{first.status>=400?' (HTTP '+first.status+')':''}</p>
    <div className="owner-ai-meta">
      <span>{clients[first.surface]}</span>{first.surface!=='server'&&<span>{networks[first.link]}</span>}
      {rows.length>1&&<span>Событий в группе · {rows.length}</span>}
    </div>
    {push&&<p className="muted">Выборка ошибок отправки без привязки к сотруднику. Показ на устройстве проверить по ней нельзя.</p>}
    {!push&&canIdentify&&first.linked&&(person?<p>Профиль · <strong>{person}</strong></p>:
      <button type="button" className="text-button" disabled={busy} onClick={()=>show(first.incident)}>Показать сотрудника</button>)}
    <details>
      <summary>Технические данные</summary>
      <dl>
        <dt>Код сбоя</dt><dd>{first.incident}</dd>
        <dt>Сборка</dt><dd>{first.build==='other'?'Другая версия':first.build.slice(0,12)}</dd>
      </dl>
      {rows.map((row,index)=><p key={index}>{areaNames[row.area]||row.area} · {pushAreas.has(row.area)?'Отправка':stages[row.stage]} · {reasons[row.cause]}
        {' · '+clients[row.surface]}{row.surface!=='server'&&' · '+networks[row.link]+' · '+(row.seconds>=90?'90+':row.seconds)+' с'}{row.status?' · HTTP '+row.status:''}{row.file>=0?' · файл №'+row.file:''}
        {row.attempt?' · повтор '+row.attempt:''}{row.line?' · строка '+row.line+', позиция '+row.column:''}</p>)}
    </details>
  </article>;
}

export default function DiagnosticPanel({close}){
  const [data,setData]=useState(null),[person,setPerson]=useState(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[confirmed,confirm]=useState(false);
  const request=useRef();
  async function read(body){
    if(request.current)return;
    const controller=request.current=new AbortController();
    setBusy(true);setError('');setPerson(null);
    try{
      if(body){
        const result=await api('support/diagnostics/profile',body,controller.signal);
        if(body.incident){if(!document.hidden&&!controller.signal.aborted)setPerson({incident:body.incident,name:result.name});return;}
        confirm(false);setData(null);
      }
      setData(await api('support/diagnostics',null,controller.signal));
    }catch(e){if(!controller.signal.aborted)setError(e.message);}
    finally{if(controller===request.current){request.current=null;setBusy(false);}}
  }
  useEffect(()=>{
    read();
    const hide=()=>{if(document.hidden)setPerson(null);};
    document.addEventListener('visibilitychange',hide);
    return ()=>{document.removeEventListener('visibilitychange',hide);request.current?.abort();request.current=null;};
  },[]);
  useEffect(()=>{
    if(!person)return;
    const timer=setTimeout(()=>setPerson(null),30000);
    return ()=>clearTimeout(timer);
  },[person]);
  const groups=new Map();
  for(const row of data?.items||[]){
    if(!groups.has(row.incident))groups.set(row.incident,[]);
    groups.get(row.incident).push(row);
  }
  const counts=sampleCounts(data?.items||[]);
  return <Dialog title="Диагностика" onClose={close} className="failure-panel">
    <div className="owner-ai-history-heading">
      <strong>Последние 7 дней</strong>
      <button type="button" className="button secondary" onClick={()=>read()} disabled={busy}>{busy?'Загружаем…':'Обновить'}</button>
    </div>
    <p className="muted">Время по Москве с точностью до 5 минут. Если связь оборвалась, сведения могут прийти позже.</p>
    <FormError message={error}/>
    {data&&<>
      {data.canIdentify?<details className="failure-option">
        <summary>Связь с профилем · {data.enabled?'включена':'выключена'}</summary>
        <p>Только для помощи при сбое. После включения связь для новых сбоев на телефонах и в браузерах появится через 5–10 минут. Имя доступно лично вам до 24 часов или до перезапуска сервера. При отключении связи удаляются сразу.</p>
        {!data.enabled&&<label><input type="checkbox" checked={confirmed} onChange={event=>confirm(event.target.checked)}/>
          Подтверждаю полномочия для всех сотрудников Окта-Брю, основания обработки и ознакомление сотрудников с правилами диагностики.</label>}
        <button type="button" className="button secondary" disabled={busy||!data.enabled&&!confirmed}
          onClick={()=>read({mode:data.enabled?'disable':'enable-after-notice'})}>{data.enabled?'Отключить и удалить связи':'Включить для новых сбоев'}</button>
      </details>:<p className="muted">Чтобы управлять связью с профилем и смотреть имя, войдите по почте.</p>}
      {!groups.size&&<p>Сведений о сбоях пока нет.</p>}
      {!!groups.size&&<div className="failure-record">
        <strong>{data.truncated?'Последние 200 событий':'Событий за период · '+data.items.length}</strong>
        <dl className="failure-counts">
          <dt>Тайм-ауты</dt><dd>{counts.timeout}</dd>
          <dt>Медленные загрузки</dt><dd>{counts.slow}</dd>
          <dt>Ответы 5xx</dt><dd>{counts.unavailable}</dd>
          <dt>Мобильная сеть</dt><dd>{counts.cellular}</dd>
          <dt>Сеть неизвестна</dt><dd>{counts.unknown}</dd>
        </dl>
        <p className="muted">Одно событие может попасть в несколько строк. Успешный повтор относится только к своему запросу.</p>
      </div>}
      {Array.from(groups,([id,rows])=><Incident key={id} rows={rows} canIdentify={data.canIdentify} busy={busy} show={incident=>read({incident})}
        person={person?.incident===id?person.name:''}/>)}
    </>}
  </Dialog>;
}
