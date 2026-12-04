import {sqliteTable,text,integer,primaryKey,index,foreignKey} from 'drizzle-orm/sqlite-core';
import {venues,members} from './schema.js';

// One bounded snapshot of approved display values, independent of the editable rosters.
export const schedulePublication=sqliteTable('schedule_publication',{
  id:integer().primaryKey(),revision:integer().notNull(),digest:text().notNull(),
  first_day:text().notNull(),end_day:text().notNull(),imported_at:integer().notNull(),
  entry_count:integer().notNull(),branch_ends:text().notNull(),rosters:text().notNull()
});

// The spreadsheet writer reads these tables without joining employee or source records.
export const scheduleStaffExport=sqliteTable('schedule_staff_export',{
  row_no:integer().primaryKey(),
  day:text().notNull(),branch:text().notNull(),source:text().notNull(),
  area:text().notNull(),code:text().notNull(),name:text().notNull()
});
export const scheduleStaffExportMeta=sqliteTable('schedule_staff_export_meta',{
  id:integer().primaryKey(),revision:integer().notNull(),digest:text().notNull(),
  first_day:text().notNull(),end_day:text().notNull(),row_count:integer().notNull()
});

export const scheduleShifts=sqliteTable('schedule_shifts',{
  branch:text().notNull().references(()=>venues.id),
  day:text().notNull(),shift:text().notNull(),area:text().notNull(),
  version:integer().notNull(),write_id:text().notNull()
},table=>[primaryKey({columns:[table.branch,table.day,table.shift,table.area]})]);

export const scheduleAssignments=sqliteTable('schedule_assignments',{
  branch:text().notNull(),day:text().notNull(),shift:text().notNull(),area:text().notNull(),
  member_id:text().notNull().references(()=>members.id)
},table=>[primaryKey({columns:[table.day,table.shift,table.member_id]}),
  foreignKey({columns:[table.branch,table.day,table.shift,table.area],
    foreignColumns:[scheduleShifts.branch,scheduleShifts.day,scheduleShifts.shift,scheduleShifts.area]}).onDelete('cascade'),
  index('schedule_assignments_venue_day').on(table.branch,table.day,table.shift,table.area)]);

export const scheduleExtraHours=sqliteTable('schedule_extra_hours',{
  workspace:text().notNull(),area:text().notNull(),day:text().notNull(),
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  minutes:integer().notNull(),version:integer().notNull(),write_id:text().notNull()
},t=>[primaryKey({columns:[t.workspace,t.area,t.day,t.member_id]})]);
