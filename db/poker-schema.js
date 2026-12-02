import { integer, primaryKey, sqliteTable, text, index, check } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { members } from './schema.js';

export const pokerCalendar = sqliteTable('poker_calendar', {
  id: integer().primaryKey(), activated_on: text().notNull(), reset_on: text().notNull().default('')
}, t=>[check('poker_calendar_singleton',sql`${t.id} = 1`)]);

export const pokerTables = sqliteTable('poker_tables', {
  id: integer().primaryKey(), version: integer().notNull().default(0), state: text().notNull(),
  seated: integer().notNull().default(0), phase: text().notNull().default('waiting'),
  pot: integer().notNull().default(0), due_at: integer()
}, t => [check('poker_table_number', sql`${t.id} BETWEEN 1 AND 3`),check('poker_table_version', sql`${t.version} >= 0`)]);

export const pokerWallets = sqliteTable('poker_wallets', {
  member_id: text().primaryKey().references(()=>members.id,{onDelete:'cascade'}),
  balance: integer().notNull(), daily_day: text().notNull(), table_id: integer().references(()=>pokerTables.id)
}, t=>[check('poker_wallet_balance',sql`${t.balance} >= 0`)]);

export const pokerCommands = sqliteTable('poker_commands', {
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  request_id:text().notNull(), table_id:integer().notNull(), created_at:integer().notNull()
},t=>[primaryKey({columns:[t.member_id,t.request_id]}),index('poker_command_age').on(t.member_id,t.created_at)]);

export const pokerAchievementDays = sqliteTable('poker_achievement_days', {
  member_id: text().notNull().references(()=>pokerWallets.member_id,{onDelete:'cascade'}),
  day: text().notNull(),
  wins: integer().notNull(),
  net_chips: integer().notNull()
}, t=>[primaryKey({columns:[t.member_id,t.day]}),check('poker_daily_wins',sql`${t.wins} >= 0`)]);
