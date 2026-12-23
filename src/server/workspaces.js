import {normalizeStaffPhone,phoneWrite} from './staff-phone.js';
import {genders,normalizeName,validFullName,validBirthDate} from '../registration.js';
import {signupRoles} from '../roles.js';
import { branches,formats,invoiceLocations } from '../collections.js';
import {internalWorkplaces,prepWorkplace} from '../internal-workplaces.js';
import { check,list,pick,str } from './common.js';

export function requireFormat(viewer,req){
  check(viewer.active_format,'Сначала выберите формат заведения.',409);
  const expected=req.headers.get('X-Okta-Format')||new URL(req.url).searchParams.get('workspace');
  check(!expected||expected===viewer.active_format,'Рабочий формат изменился. Обновите экран.',409);
}
export function googleSheetUrl(value){
  if(typeof value!=='string'||!value)return;
  let url;
  try{url=new URL(value);}catch{return;}
  if(url.origin!=='https://docs.google.com'||url.username||url.password)return;
  const sheetPath=/^\/spreadsheets\/d\/(?:[A-Za-z0-9_-]+\/(?:edit|view|preview|pubhtml)|e\/[A-Za-z0-9_-]+\/pubhtml)$/;
  if(sheetPath.test(url.pathname))return url.href;
}
export async function workplaceOptions(db,format){
  pick(format,formats);
  let rows=await list(db.prepare('SELECT id,place,address FROM venues WHERE workspace=? AND tasks_only=0 ORDER BY rowid').bind(format));
  // A fresh deployment seeds the same Brew locations after its first staff login.
  if(format==='brew'&&!rows.length&&!await db.prepare("SELECT 1 FROM settings WHERE id='workspaces-v1'").first())rows=branches;
  return rows.map(({id,place,address})=>({id,name:[place,address].filter(Boolean).join(' · ')}));
}
async function validateLocation(db,format,value,options){
  const typed=str(value,120);
  const department=internalWorkplaces.find(place=>place.id===typed);
  if(department)return {workplace:department.id,workplace_name:department.name};
  check(!typed.startsWith('internal:'),'Выберите внутреннее подразделение из списка.');
  if(options.length){
    const venue=options.find(v=>v.id===typed);
    check(venue,'Выберите основное место работы из списка этого формата.');
    return {workplace:venue.id,workplace_name:venue.name};
  }
  const name=typed.normalize('NFC').replace(/\s+/gu,' ');
  check(name.length>=2&&/\p{L}/u.test(name)&&!/[\p{Cc}\p{Cf}]/u.test(name),'Введите название или адрес места работы.');
  const otherBranch=(format!=='brew'&&branches.some(v=>v.id===name))||
    await db.prepare('SELECT 1 FROM venues WHERE workspace<>? AND id=? LIMIT 1').bind(format,name).first();
  check(!otherBranch,'Укажите название или адрес места работы в выбранном формате.');
  return {workplace:name,workplace_name:name};
}
export async function validateWorkplaces(db,format,b,existing=[]) {
  const ids=b.workplaces===undefined
    ?[b.workplace,...existing.slice(1).map(p=>p.id).filter(id=>id!==b.workplace)]
    :b.workplaces;
  check(Array.isArray(ids)&&ids.length>=1&&ids.length<=32,'Выберите хотя бы одно место работы (до 32).');
  const primary=b.workplace??ids[0];
  check(ids.includes(primary),'Основное место должно входить в выбранные точки.');
  const options=await workplaceOptions(db,format);
  const selected=await Promise.all([primary,...ids.filter(id=>id!==primary)].map(value=>validateLocation(db,format,value,options)));
  const places=selected.map(p=>({id:p.workplace,name:p.workplace_name}));
  check(new Set(places.map(p=>p.id)).size===ids.length,'Каждую точку можно выбрать один раз.');
  return {...selected[0],extra:JSON.stringify(places.slice(1)),workplaces:places};
}

export async function saveWorkplace(db,viewer,b,displayName){
  check(Object.keys(b).every(k=>k==='workplace'||k==='workplaces'),'Передайте только места работы.');
  const {workplace,workplace_name,extra,workplaces}=await validateWorkplaces(db,viewer.home_format,b,viewer.workplaces);
  const update=db.prepare(`UPDATE staff_registration SET workplace=?,workplace_name=?,extra_workplaces=? WHERE member_id=? AND approval_status='approved'
    AND EXISTS(SELECT 1 FROM members WHERE id=? AND home_format=?)`).bind(workplace,workplace_name,extra,viewer.id,viewer.id,viewer.home_format);
  const result=displayName===undefined?await update.run():(await db.batch([update,
    db.prepare('UPDATE members SET name=? WHERE id=? AND changes()=1').bind(displayName,viewer.id)]))[0];
  check(result.meta.changes,'Профиль изменился. Обновите страницу.',409);
  return {workplace,workplace_name,...(b.workplaces!==undefined&&{workplaces})};
}
export async function chooseFormat(db,viewer,b,first){
  const format=pick(b.format,formats);
  if(first){
    check(!viewer.home_format||viewer.home_format===format,'Формат уже выбран. Откройте настройки.',409);
    let role=viewer.role;
    if(viewer.needs_role){
      check(typeof b.role==='string'&&Object.hasOwn(signupRoles,b.role),'Выберите должность из списка сотрудников.');
      role=b.role;
    }else if(b.role!==undefined&&!viewer.is_owner){
      check(b.role===viewer.role,'Смена должности доступна владельцу.',403);
    }
    if(!viewer.needs_registration)return {format};

    const email=str(b.email,254).toLowerCase();
    check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)&&email===viewer.account_email,'Почта должна совпадать с адресом аккаунта, с которым вы вошли.');
    const name=normalizeName(b.full_name),phone=normalizeStaffPhone(b.phone,true);
    check(validFullName(name),'Введите фамилию и имя. Отчество добавьте, если оно есть.');
    check(validBirthDate(b.birth_date),'Укажите дату рождения в прошлом или сегодня.');
    check(typeof b.gender==='string'&&Object.hasOwn(genders,b.gender),'Выберите значение в поле «Пол».');

    const {workplace,workplace_name,extra}=await validateWorkplaces(db,format,b);
    const note=str(b.note,600,false);
    const pending="id=? AND (home_format IS NULL OR home_format=?)";
    const [application]=await db.batch([
      db.prepare(`INSERT OR IGNORE INTO staff_registration(member_id,email,full_name,birth_date,gender,workplace,workplace_name,extra_workplaces,approval_status,contact_note,contacted_at)
        SELECT id,?,?,?,?,?,?,?,?,?,? FROM members WHERE `+pending+`
        AND NOT EXISTS(SELECT 1 FROM staff_registration other WHERE lower(trim(other.email,char(9)||char(10)||char(13)||' '))=? AND other.member_id<>?)
        AND NOT EXISTS(SELECT 1 FROM local_accounts a WHERE a.email=? AND a.member_id<>?)`)
        .bind(email,name,b.birth_date,b.gender,workplace,workplace_name,extra,viewer.is_owner?'approved':'pending',note,Date.now(),viewer.id,format,email,viewer.id,email,viewer.id),
      db.prepare(`UPDATE members SET home_format=COALESCE(home_format,?),active_format=COALESCE(active_format,?),
        role=CASE WHEN role='member' AND role_confirmed=0 THEN ? ELSE role END,role_confirmed=1 WHERE `+pending+
        ' AND EXISTS(SELECT 1 FROM staff_registration p WHERE p.member_id=members.id AND lower(p.email)=?)')
        .bind(format,format,role,viewer.id,format,email),
      phoneWrite(db,viewer.id,phone,{conditional:true})
    ]);
    const selected=await db.prepare(`SELECT m.home_format,m.role,p.full_name,p.email,p.birth_date,p.gender,p.workplace,p.extra_workplaces
      FROM members m JOIN staff_registration p ON p.member_id=m.id WHERE m.id=?`).bind(viewer.id).first();
    check(selected,'Для этой почты уже подана анкета. Войдите по паролю или обратитесь к владельцу для восстановления.',409);
    check(selected.home_format===format&&selected.role===role&&selected.full_name===name&&selected.birth_date===b.birth_date&&
      selected.gender===b.gender&&selected.email===email&&selected.workplace===workplace&&selected.extra_workplaces===extra,'Регистрация уже сохранена. Обновите страницу.',409);
    return {format,...!viewer.is_owner&&application.meta.changes>0&&{createdApplication:true}};
  }else{
    const result=await db.prepare('UPDATE members SET active_format=? WHERE id=? AND home_format IS NOT NULL AND (home_format=? OR dual_access=1 OR ?=1)')
      .bind(format,viewer.id,format,viewer.is_owner?1:0).run();
    check(result.meta.changes,'Работу в двух форматах разрешает владелец.',403);
  }
  return {format};
}
export function locationsFor(db,workspace,includeInternal=false){return list(locationRows(db,workspace,includeInternal));}
export async function invoiceLocationsFor(db,workspace){
  return invoiceLocations(await locationsFor(db,workspace,true),workspace);
}
export function locationRows(db,workspace,includeTaskLocations=false){
  return db.prepare('SELECT id,city,CASE id WHEN ? THEN ? ELSE place END AS place,address,map,phone'+(includeTaskLocations?',tasks_only':'')+' FROM venues WHERE workspace=?'+
    (includeTaskLocations?'':' AND tasks_only=0')+' ORDER BY tasks_only,rowid').bind(prepWorkplace.id,prepWorkplace.name,workspace);
}
export async function updateVenue(db,v,b){
  check(v.is_owner,'Контакты точек редактирует владелец.',403);
  const digits=str(b.phone,30,false).replace(/[\s()+-]/g,'').replace(/^8(?=\d{10}$)/,'7');
  check(!digits||/^7\d{10}$/.test(digits),'Введите российский номер с кодом города или оператора.');
  const phone=digits?'+'+digits:'';
  const changed=await db.prepare('UPDATE venues SET phone=? WHERE id=? AND workspace=? AND tasks_only=0').bind(phone,str(b.id,80),v.active_format).run();
  check(changed.meta.changes,'Точка не найдена.',404);
  return {};
}
