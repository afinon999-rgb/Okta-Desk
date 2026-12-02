import {sql} from 'drizzle-orm';
import {check,index,integer,sqliteTable,text} from 'drizzle-orm/sqlite-core';
import {members,messages,topics} from './schema.js';

export const directVoiceNotes=sqliteTable('direct_voice_notes',{
  message_seq:integer().primaryKey().references(()=>messages.seq,{onDelete:'cascade'}),
  object_key:text().notNull().unique(),object_version:text().notNull(),etag:text().notNull(),
  mime:text().notNull(),size:integer().notNull(),duration_ms:integer().notNull(),digest:text().notNull()
},table=>[
  check('voice_bytes',sql`${table.size} BETWEEN 1 AND 4194304`),
  check('voice_duration',sql`${table.duration_ms} BETWEEN 1 AND 120000`),
  check('voice_mime',sql`${table.mime} IN ('audio/mp4','audio/webm')`)
]);

export const voiceObjectCleanup=sqliteTable('voice_object_cleanup',{
  object_key:text().primaryKey(),collect_after:integer().notNull()
},table=>[index('voice_cleanup_due').on(table.collect_after)]);

export const scheduledDirectMessages=sqliteTable('scheduled_direct_messages',{
  id:text().primaryKey(),topic_id:text().notNull().references(()=>topics.id,{onDelete:'cascade'}),
  author:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  body:text().notNull(),due_at:integer().notNull(),created_at:integer().notNull(),cancelled_at:integer().notNull().default(0)
},table=>[index('scheduled_direct_due').on(table.due_at,table.id),
  index('scheduled_direct_owner').on(table.author,table.topic_id,table.due_at)]);
