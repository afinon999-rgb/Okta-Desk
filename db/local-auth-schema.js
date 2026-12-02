import {sql} from 'drizzle-orm';
import {check,index,integer,primaryKey,sqliteTable,text} from 'drizzle-orm/sqlite-core';
import {members} from './schema.js';

export const localAccounts=sqliteTable('local_accounts',{
  member_id:text().primaryKey().references(()=>members.id,{onDelete:'cascade'}),
  email:text().notNull().unique(),password_hash:text().notNull(),version:integer().notNull().default(1),recovery_code_hash:text()
});
export const localSessions=sqliteTable('local_sessions',{
  digest:text().primaryKey(),member_id:text().notNull().references(()=>localAccounts.member_id,{onDelete:'cascade'}),
  version:integer().notNull(),created_at:integer().notNull(),expires_at:integer().notNull()
},t=>[index('local_session_member').on(t.member_id,t.created_at)]);
export const localAuthTokens=sqliteTable('local_auth_tokens',{
  member_id:text().notNull(),purpose:text().notNull(),digest:text().notNull().unique(),
  expires_at:integer().notNull(),consumed_at:integer().notNull().default(0)
},t=>[primaryKey({columns:[t.member_id,t.purpose]}),check('local_token_claim_valid',sql`${t.consumed_at} >= 0`)]);
export const localAuthRates=sqliteTable('local_auth_rates',{
  bucket:text().primaryKey(),hits:integer().notNull(),until_at:integer().notNull(),stamp:text().notNull()
},t=>[index('local_rate_age').on(t.until_at)]);
