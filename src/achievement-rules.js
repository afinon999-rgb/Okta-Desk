import {isLeader,roleProfile} from './roles.js';

export const meritNames={
  mentor:'Наставник',
  quality:'Мастер своего дела',
  teamwork:'Опора команды',
  initiative:'Инициатива'
};

export const workTracks={
  tasks:{
    title:'Задачи смены',units:['задача','задачи','задач'],
    description:'Засчитывается личная отметка о выполнении рабочей задачи. Повторяющаяся задача учитывается отдельно за каждый день.',
    levels:[[1,'Первая задача'],[10,'В ритме смены'],[50,'Опора смены']]
  },
  invoices:{
    title:'Архив накладных',units:['накладная','накладные','накладных'],
    description:'Засчитывается опубликованная запись в архиве. Несколько снимков одной накладной дают один результат.',
    levels:[[1,'Первая накладная'],[5,'Точность в деталях'],[25,'Хранитель архива']]
  },
  training:{
    title:'Обучение команды',units:['урок','урока','уроков'],
    description:'Засчитывается опубликованный авторский урок для кухни или бара с текстом, фото или видео.',
    levels:[[1,'Первый урок'],[3,'Автор уроков'],[10,'Школа мастерства']]
  }
};

export const pokerTracks={
  wins:{
    title:'Победы за столом',units:['раздача','раздачи','раздач'],
    description:'Засчитывается раздача с коллегами, в которой выплата превысила ваш вклад в банк. При дележе банка считается только раздача с прибылью.',
    levels:[[1,'Первая победа'],[10,'Десяток побед'],[50,'Пятьдесят побед']]
  },
  growth:{
    title:'Рост игрового банка',units:['день','дня','дней'],
    description:'День засчитывается после полуночи по Москве, если суммарная прибыль от живой игры достигла нового рекорда. Первый рекорд должен быть выше нуля. Все выигрыши и потери входят в расчёт.',
    levels:[[1,'Первый рекорд'],[3,'Три рекордных дня'],[10,'Десять рекордных дней']]
  }
};

function trackProgress(tracks,kind,count){
  const level=tracks[kind].levels.filter(([target])=>count>=target).length;
  return {kind,count,level};
}

export const workProgress=(kind,count)=>trackProgress(workTracks,kind,count);
export const pokerProgress=(kind,count)=>trackProgress(pokerTracks,kind,count);

export function supervises(viewer,person){
  if(!isLeader(viewer)||!person||person.role==='assistant'||!person.home_format)return false;
  if(person.home_format!=='brew'&&!person.dual_access&&!person.is_owner)return false;
  if(viewer.is_owner)return true;
  if(viewer.id===person.id||person.is_owner||person.is_lead)return false;
  const area=roleProfile(viewer).area;
  return area==='all'||area===person.role_area||(area==='kitchen'&&person.role_area==='service');
}
