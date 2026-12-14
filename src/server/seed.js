import { branches } from '../collections.js';
import {newsDesk} from '../broadcast.js';
import { cafeDay } from '../shared.js';
import {commonChatId} from '../topics.js';
const rooms = [
  ['handover','Передача смены','Остатки, заготовки и всё, что важно передать коллегам.','all',1,0],
  ['bar','Бар','Настройка кофе, напитки и работа за стойкой.','bar',0,0],
  ['kitchen','Кухня','Заготовки, подача блюд и вопросы к шефу.','kitchen',0,0],
  ['announcements','Объявления','Обновления и решения руководителей кофейни.','all',0,1],
  ['service','Хозяйственные вопросы','Инвентарь, уборка и расходные материалы.','service',0,0]
];
const cards = [
  ['open-bar','Открытие бара','bar','checklist','Подготовка рабочей станции перед первым заказом.','','Осмотрите рабочую поверхность и подготовьте чистый инвентарь.\nПроверьте наличие зерна, молока, чашек и расходников.\nПодготовьте кофемашину по инструкции производителя.\nПроверьте эспрессо по действующей техкарте.\nПередайте замечания в тему «Бар».','','/photos/shift.webp']
];
const reminders = [
  ['start-bar','Проверить настройку эспрессо','Сверьте результат с действующей техкартой вашего зерна.','bar','barista','open-bar','08:30'],
  ['prep','Проверить заготовки','Посмотрите остатки на станции и напишите в тему кухни, что нужно пополнить.','kitchen','cook',null,'11:00'],
  ['handoff','Передать смену','Оставьте в теме «Передача смены» всё, что нужно учесть коллегам.','all','everyone',null,'18:00']
];
async function seedOriginal(db) {
  if (await db.prepare("SELECT id FROM settings WHERE id='initial-v1'").first()) return;
  const now = Date.now(), stmts = [];
  for (const [id,title,desc,area,pin,official] of rooms) stmts.push(db.prepare('INSERT OR IGNORE INTO topics(id,title,description,area,pinned,official,created_at) VALUES(?,?,?,?,?,?,?)').bind(id,title,desc,area,pin,official,now));
  for (const card of cards) stmts.push(db.prepare('INSERT OR IGNORE INTO materials(id,title,area,kind,summary,ingredients,steps,yield_text,photo,version,updated_at,sample) VALUES(?,?,?,?,?,?,?,?,?,1,?,1)').bind(...card,now));
  for (const [id,title,details,area,audience,card,time] of reminders) stmts.push(db.prepare("INSERT OR IGNORE INTO tasks(id,title,details,area,audience,material_id,start_date,time,repeat_mode,updated_at,version,sample) VALUES(?,?,?,?,?,?,?,?,'daily',?,1,1)").bind(id,title,details,area,audience,card,cafeDay(now),time,now));
  stmts.push(db.prepare("INSERT OR IGNORE INTO settings(id) VALUES('initial-v1')"));
  await db.batch(stmts);
}

export async function seed(db) {
  // This system room is ensured independently of the one-time installation markers,
  // so existing coffee shops receive it without a schema migration or reseeding.
  await db.prepare(`INSERT OR IGNORE INTO topics(id,title,description,area,emoji,workspace,region,kind,department_access,official,created_at)
    VALUES('okta-cooks','Окта повара','Отдельный рабочий чат команды кухни.','kitchen','🐙','brew','both','department','kitchen',0,0),
    (?,'Общий чат двух форматов','Для сотрудников Окта-Брю и Окта-Фест.','all','💬','fest','both','topic',NULL,0,0)`).bind(commonChatId).run();
  const markers=(await db.prepare("SELECT id FROM settings WHERE id IN ('workspaces-v1','brew-news-v1')").all()).results;
  if(markers.length===2)return;
  const needsVenues=!markers.some(marker=>marker.id==='workspaces-v1');
  await seedOriginal(db);
  const statements=[];
  for(const venue of needsVenues?branches:[]){
    const workspace=venue.workspace||'brew';
    statements.push(db.prepare('INSERT OR IGNORE INTO venues(id,workspace,city,place,address,map,phone) VALUES(?,?,?,?,?,?,?)')
      .bind(venue.id,workspace,venue.city,venue.place,venue.address,venue.map||'',venue.phone||''));
    if(venue.phone)statements.push(db.prepare("UPDATE venues SET phone=? WHERE id=? AND workspace=? AND trim(COALESCE(phone,''))=''")
      .bind(venue.phone,venue.id,workspace));
  }
  statements.push(db.prepare("INSERT OR IGNORE INTO topics(id,title,description,area,emoji,workspace,region,kind,created_at) VALUES(?,?,?,'all','📣','brew','global','lead',0)")
    .bind(newsDesk,'Новости и обновления','Публикации видны всей команде на главной и в общих «Объявлениях» обоих регионов.'));
  statements.push(db.prepare("INSERT OR IGNORE INTO settings(id) VALUES ('workspaces-v1'),('brew-news-v1')"));
  await db.batch(statements);
}
