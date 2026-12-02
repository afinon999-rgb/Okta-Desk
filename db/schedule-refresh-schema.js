import {integer,sqliteTable,text} from 'drizzle-orm/sqlite-core';

export const scheduleRefreshJob=sqliteTable('schedule_refresh_job',{
  id:integer().primaryKey(),
  token:text().notNull(),
  status:text().notNull(),
  lease_until:integer().notNull(),
  retry_after:integer().notNull(),
});
