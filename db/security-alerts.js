import {index,integer,sqliteTable,text,uniqueIndex} from 'drizzle-orm/sqlite-core';

export const securityAlerts=sqliteTable('security_alerts',{
  id:integer().primaryKey({autoIncrement:true}),
  bucket:integer().notNull(), kind:text().notNull(), workspace:text().notNull(),
  actor_kind:text().notNull(), actor_id:text().notNull(),
  first_at:integer().notNull(), last_at:integer().notNull(),
  attempts:integer().notNull().default(1), seen:integer().notNull().default(0)
},t=>[
  uniqueIndex('security_alert_group').on(t.bucket,t.actor_kind,t.actor_id,t.kind,t.workspace),
  index('security_alert_unread').on(t.seen,t.bucket)
]);
