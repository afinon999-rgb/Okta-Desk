import {check,integer,sqliteTable,text} from 'drizzle-orm/sqlite-core';
import {sql} from 'drizzle-orm';
import {messages} from './schema.js';

export const chatFiles=sqliteTable('chat_files',{
  message_seq:integer().primaryKey().references(()=>messages.seq,{onDelete:'cascade'}),
  object_key:text().notNull().unique(),
  name:text().notNull(),size:integer().notNull(),digest:text().notNull()
},t=>[check('chat_file_size',sql`${t.size} BETWEEN 1 AND 15728640`)]);
