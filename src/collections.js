import {prepWorkplace,trainingWorkplace} from './internal-workplaces.js';

export const branches = [
  {id:'essentuki',phone:'+79620090912',city:'essentuki',place:'Ессентуки',address:'ул. Кисловодская, 65Б',map:'31081200381'},
  {id:'kirova',phone:'+79064621805',city:'pyatigorsk',place:'Пятигорск',address:'ул. Кирова, 24',map:'203432147940'},
  {id:'oktyabrya',phone:'+79887057769',city:'pyatigorsk',place:'Пятигорск',address:'ул. 40 лет Октября, 58А',map:'67650592161'},
  {id:'yam',phone:'+79691111850',city:'moscow',place:'Домодедово',address:'село Ям, ул. Мезенцева, 9',map:'118220395999'}
];
const shortNames={essentuki:'Ессентуки',kirova:'Кирова',oktyabrya:'40 лет Окт.',yam:'Ям'};
export function branchLabel(id,locations=branches){
  if(id===prepWorkplace.id)return prepWorkplace.name;
  return shortNames[id]||locations.find(b=>b.id===id)?.address||(id?'Точка':'Без точки');
}
export function invoiceLocations(locations=[],workspace){
  const eligible=locations.filter(location=>location.id!==trainingWorkplace.id&&(location.id===prepWorkplace.id?workspace==='brew':!location.tasks_only));
  if(workspace==='brew')eligible.push({id:trainingWorkplace.id,place:trainingWorkplace.name,address:'Склад-тренинг',city:'',tasks_only:1});
  return eligible;
}
export function invoiceLocationDetail(location){
  if(location.id===trainingWorkplace.id)return 'Склад тренинг-центра';
  return location.id===prepWorkplace.id?'Заготовочный цех':location.address;
}
export const cities = {essentuki:'Ессентуки', pyatigorsk:'Пятигорск', moscow:'Москва'};
export const workAreas = {bar:'Бар',kitchen:'Кухня'};
export const sections = {training:'Обучение',invoices:'Накладные'};
export const branchById = id=>branches.find(branch=>branch.id===id);
export const photoLimit = 20*1024*1024, videoLimit = 80*1024*1024, maxFiles = 8;
export const avatarImageLimit=1024*1024;
export const trainingVideoLimit = 170*1024*1024;
export function collectionFileLimit(kind,mime){
  if(!mime.startsWith('video/'))return photoLimit;
  return ['training','guide-media'].includes(kind)?800*1024*1024:videoLimit;
}
const extensions = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',heic:'image/heic',heif:'image/heif',avif:'image/avif',mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
export const officeTypes=[extensions.docx,extensions.xlsx];
export function fileType(name,type) {
  const declared = (type||'').toLowerCase().split(';')[0];
  if (declared==='image/jpg') return 'image/jpeg';
  if (declared==='video/x-m4v') return 'video/mp4';
  return Object.values(extensions).includes(declared) ? declared : extensions[(name||'').toLowerCase().split('.').pop()] || '';
}
export function allowedFile(kind,type) {
  if(kind==='guide-media')return Object.values(extensions).includes(type)&&(type.startsWith('image/')||type.startsWith('video/')||type==='application/pdf');
  if(kind==='writeoff')return ['image/jpeg','image/png','image/webp'].includes(type);
  return Object.values(extensions).includes(type) && (type.startsWith('image/') ||
    (kind==='training' && type.startsWith('video/')) || ((kind==='training'||kind==='invoices') && (type==='application/pdf'||officeTypes.includes(type))));
}
export const botReaderScopes=['chat.lead.read','recipes.read','guides.read','checklists.read','writeoffs.read'];
export const diagnosticScope='diagnostics.read';
export function workScopeAvailable(code,format,channel){
  // Enabled separately on a specific existing connection, never via a work preset.
  if(code===diagnosticScope)return false;
  if(botReaderScopes.includes(code)){
    return channel==='api'&&(format==='brew'||code==='recipes.read');
  }
  return format==='brew'&&Object.hasOwn(scopeLabels,code)&&!code.startsWith('support.');
}
export const scopeLabels = {
  'diagnostics.read':'Читать диагностику сбоев',
  'shift.read':'Смотреть задачи и их выполнение',
  'chat.read':'Читать общие темы и сообщения',
  'chat.write':'Писать в темы от имени бота',
  'tasks.write':'Создавать напоминания',
  'training.read':'Читать уроки кухни и бара',
  'invoices.read':'Читать журнал накладных',
  'chat.lead.read':'Читать темы и сообщения руководства',
  'recipes.read':'Читать техкарты кухни и бара',
  'guides.read':'Читать инструкции',
  'checklists.read':'Читать чек-листы',
  'writeoffs.read':'Читать журнал списаний',
  'support.read':'Читать обращения и скриншоты, в Окта-Брю также коды сбоев',
  'support.manage':'Обрабатывать обращения и отвечать сотрудникам'
};
export function bytesLabel(size) {
  return size<1048576 ? Math.max(1,Math.round(size/1024))+' КБ' : new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(size/1048576)+' МБ';
}

export const invoicePayments={paid:'Оплачено',unpaid:'Не оплачено'};
export const inventoryUnits={kg:'кг',g:'г',l:'л',ml:'мл',pcs:'шт.'};

export const invoiceExportLimits = { files:32, bytes:256*1024*1024 };

export const formats = {brew:'Окта-Брю',fest:'Окта-Фест'};
export const chatRegions = {kmv:'КМВ',domodedovo:'Домодедово'};
export function phoneLabel(value){
  const d=(value||'').replace(/\D/g,'');
  return d.length===11&&d[0]==='7'?'+7 ('+d.slice(1,4)+') '+d.slice(4,7)+'-'+d.slice(7,9)+'-'+d.slice(9):value;
}
