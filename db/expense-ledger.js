import {sql} from 'drizzle-orm';
import {check, index, integer, sqliteTable, text, uniqueIndex} from 'drizzle-orm/sqlite-core';
import {members} from './schema.js';

export const expenseEntries = sqliteTable('expense_entries', {
  seq: integer().primaryKey({autoIncrement: true}),
  id: text().notNull().unique(),
  owner_id: text().notNull().references(() => members.id, {onDelete: 'cascade'}),
  scope: text().notNull(),
  author: text().references(() => members.id, {onDelete: 'set null'}),
  amount_kopecks: integer().notNull(),
  description: text().notNull(),
  category: text().notNull(),
  day: text().notNull()
}, t => [
  index('expense_entries_by_day').on(t.owner_id, t.scope, t.day, t.seq),
  check('expense_entry_scope', sql`${t.scope} IN ('personal','shared')`),
  check('expense_entry_amount', sql`typeof(${t.amount_kopecks}) = 'integer' AND ${t.amount_kopecks} BETWEEN 1 AND 99999999999`)
]);

export const expenseMemberships = sqliteTable('expense_memberships', {
  id: text().primaryKey(),
  owner_id: text().notNull().references(() => members.id, {onDelete: 'cascade'}),
  member_id: text().notNull().references(() => members.id, {onDelete: 'cascade'}),
  status: text().notNull()
}, t => [
  uniqueIndex('expense_live_membership').on(t.owner_id, t.member_id).where(sql`${t.status} IN ('pending','accepted')`),
  index('expense_membership_inbox').on(t.member_id, t.status),
  check('expense_member_status', sql`${t.status} IN ('pending','accepted','declined','revoked')`),
  check('expense_distinct_members', sql`${t.owner_id} <> ${t.member_id}`)
]);
