import {pushAreas,sampleCounts} from '../section-codes.js';

export const areaNames={
  runtimeError:'Ошибка приложения',runtimePromise:'Ошибка асинхронной операции',
  webUpdate:'Версия веб-приложения',apkUpdate:'Проверка APK',storageUpdate:'Переход на новую версию',
  workerUpdate:'Обновление службы уведомлений',notificationSync:'Проверка показанных уведомлений',
  'activity/notifications':'Сверка уведомлений','entry/publish':'Публикация записи','security/read':'Чтение предупреждения',
  'group-topic/order':'Порядок тем','group-topic/pin':'Закрепление темы группы','topic/move':'Перенос темы',
  'topic/pin':'Закрепление темы','topic/archive-news':'Архив новостей',
  StaffDesk:'Раздел сотрудника',OwnerAI:'Команда ИИ',Poker:'Покер',VideoRecorder:'Запись видео',VoiceRecorder:'Запись голоса',
  LocalPdf:'Открытие PDF',MaterialEditor:'Правка материалов',TeamSettings:'Управление командой',FestTeamSettings:'Настройки команды',
  CollectionsPage:'Коллекции',Assistants:'Помощники',AvatarEditor:'Правка фото',AccountPassword:'Настройка входа',EmailAccess:'Вход по почте',
  MaterialDetail:'Просмотр материала',TaskDetail:'Просмотр задачи',SecurityAlerts:'Безопасность',Letters:'Письма',
  Coffeehouses:'Кофейни',TopicForm:'Форма темы',MaterialForm:'Форма материала',TaskForm:'Форма задачи',
  ProfileForm:'Изменение профиля',OwnerProfile:'Профиль владельца',EmailLoginSettings:'Настройки почты',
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
export const stages={check:'Проверка',js:'Загрузка кода',css:'Загрузка оформления',render:'Отображение экрана',headers:'Ожидание ответа',
  body:'Чтение ответа',stream:'Получена часть данных',write:'Отправка',server:'Обработка на сервере',done:'Повтор'};
export const reasons={
  invalidVersion:'Некорректные данные о версии',blockedStorage:'Не удалось сохранить или прочитать отметку обновления',
  staleBuild:'После попытки обновления открылась прежняя версия',browserFailed:'Браузер не выполнил операцию',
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
  reference:'Не найдено значение',range:'Значение вне диапазона',other:'Внутренняя ошибка',recovered:'Повторная проверка прошла',visible:'Показана ошибка раздела'};
export const networks={unknown:'Сеть неизвестна',wifi:'Wi-Fi',cellular:'Мобильная сеть',offline:'Без сети'};
export const clients={web:'Браузер',android:'Android',standalone:'С рабочего стола',server:'Сервер'};

export function linkLabel(row){
  return row.from&&row.from!==row.link?networks[row.from]+' → '+networks[row.link]:networks[row.link];
}
export function contextLabel(row){
  return [(row.from==='wifi'&&row.link==='cellular'||row.from==='cellular'&&row.link==='wifi')&&'Смена сети по данным устройства',
    row.offlineDuring&&'Был сигнал потери связи',row.readDuring&&'За это время другой запрос получил ответ'].filter(Boolean).join(' · ');
}
export const versions={live:'Как на сервере',prior:'Отличается от текущей',current:'Совпала при приёме',other:'Другая при приёме'};
export function stageLabel(row){
  if(pushAreas.has(row.area))return 'Отправка';
  if(row.area==='runtimeError'||row.area==='runtimePromise')return 'Необработанная ошибка';
  return stages[row.stage];
}
export const emptyFilters={surface:'',link:'',version:'',text:''};
const normalize=value=>value.toLowerCase().replaceAll('ё','е');
export function diagnosticList(items,{surface,link,version,text},currentBuild){
  // Search the text displayed in the panel. Pasted codes contain a separator,
  // and a three-digit HTTP status must not match a build or group identifier.
  const words=normalize(text.trim()).split(/\s+/).filter(word=>word&&word!=='/');
  const groups=new Map(),matches=[],mobile={timeout:0,network:0};
  const known=/^[a-f0-9]{64}$/.test(currentBuild);
  for(const row of items){
    if(surface&&row.surface!==surface||link&&(row.surface==='server'||row.link!==link&&row.from!==link))continue;
    if(version==='live'||version==='prior'){
      if(!known||!/^[a-f0-9]{64}$/.test(row.build)||(row.build===currentBuild)!==(version==='live'))continue;
    }else if(version&&(row.build==='other'?'other':'current')!==version)continue;
    if(words.length){
      const label=normalize([row.area,areaNames[row.area],row.stage,stageLabel(row),row.cause,reasons[row.cause],
        clients[row.surface],row.surface!=='server'?linkLabel(row):'',contextLabel(row),row.status?'HTTP '+row.status:'',
        row.incident,row.build==='other'?'':row.build].join(' '));
      if(!words.every(word=>/^[1-5]\d\d$/.test(word)?row.status===Number(word):label.includes(word)))continue;
    }
    if(row.surface!=='server'&&(row.from==='cellular'||row.link==='cellular')){
      if(row.cause==='deadline')mobile.timeout++;
      if(row.cause==='network')mobile.network++;
    }
    matches.push(row);
    if(!groups.has(row.incident))groups.set(row.incident,[]);
    groups.get(row.incident).push(row);
  }
  return {groups:[...groups],count:matches.length,counts:sampleCounts(matches),mobile};
}
export function headline(rows){
  return rows.find(row=>!['recovered','replaced','slow'].includes(row.cause))||
    rows.find(row=>row.cause!=='recovered')||rows[0];
}
