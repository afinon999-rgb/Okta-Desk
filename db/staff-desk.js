import {index,integer,sqliteTable,text} from 'drizzle-orm/sqlite-core';
import {sql} from 'drizzle-orm';
import {members} from './schema.js';

export const supportReports=sqliteTable('support_reports',{
  seq:integer().primaryKey({autoIncrement:true}),id:text().notNull().unique(),workspace:text().notNull(),
  author:text().references(()=>members.id,{onDelete:'set null'}),description:text().notNull(),status:text().notNull().default('new'),
  response:text().notNull().default(''),version:integer().notNull().default(1),created_at:integer().notNull(),updated_at:integer().notNull(),
  verification:text().notNull().default('none'),feedback:text().notNull().default(''),
  object_key:text().unique(),mime:text(),size:integer(),digest:text()
},t=>[index('support_author').on(t.author,t.seq),index('support_workspace').on(t.workspace,t.seq),index('support_queue').on(t.status,t.seq)]);

export const supportReportMessages=sqliteTable('support_report_messages',{
  seq:integer().primaryKey({autoIncrement:true}),
  token:text().notNull().unique(),
  report_id:text().notNull().references(()=>supportReports.id,{onDelete:'cascade'}),
  author:text().references(()=>members.id,{onDelete:'set null'}),
  side:text().notNull(),body:text().notNull(),created_at:integer().notNull()
},t=>[index('support_report_message_page').on(t.report_id,t.seq)]);

export const personalNotes=sqliteTable('personal_notes',{
  id:text().primaryKey(),author:text().notNull().references(()=>members.id,{onDelete:'cascade'}),body:text().notNull(),
  due_at:integer(),done:integer().notNull().default(0),next_push:integer(),version:integer().notNull().default(1),created_at:integer().notNull(),updated_at:integer().notNull()
},t=>[index('personal_note_author').on(t.author,t.done,t.due_at),index('personal_note_push').on(t.next_push).where(sql`${t.next_push} IS NOT NULL`)]);
