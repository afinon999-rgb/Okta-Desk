import {sqliteTable,text,integer,primaryKey} from 'drizzle-orm/sqlite-core';
import {members} from './schema.js';

export const employmentStarts=sqliteTable('employment_starts',{
  member_id:text().primaryKey().references(()=>members.id,{onDelete:'cascade'}),
  start_day:text().notNull(),
  updated_by:text().notNull().references(()=>members.id),
  updated_at:integer().notNull()
});
export const staffMerits=sqliteTable('staff_merits',{
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  badge:text().notNull(),
  reason:text().notNull(),
  awarded_by:text().notNull().references(()=>members.id),
  awarded_at:integer().notNull()
},table=>[primaryKey({columns:[table.member_id,table.badge]})]);
