import {sql} from 'drizzle-orm';
import {check,integer,primaryKey,sqliteTable,text} from 'drizzle-orm/sqlite-core';
import {members,topics} from './schema.js';

export const chatMutes=sqliteTable('chat_mutes',{
  topic_id:text().notNull().references(()=>topics.id,{onDelete:'cascade'}),
  region:text().notNull(),
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  moderator_id:text().references(()=>members.id,{onDelete:'set null'}),
  until:integer(),
  version:integer().notNull()
},table=>[
  primaryKey({columns:[table.topic_id,table.region,table.member_id]}),
  check('chat_mute_region',sql`${table.region} IN ('global','kmv','domodedovo')`),
  check('chat_mute_until',sql`${table.until} IS NULL OR ${table.until} >= 0`)
]);
