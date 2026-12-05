import {sql} from 'drizzle-orm';
import { sqliteTable, text, integer, blob, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const members = sqliteTable('members', {
  id: text().primaryKey(), name: text().notNull(), role: text().notNull(), joined_at: integer().notNull(), home_format:text(), active_format:text(), dual_access:integer().notNull().default(0), role_confirmed:integer().notNull().default(0)
});
export const staffRegistration = sqliteTable('staff_registration', {
  member_id:text().primaryKey().references(()=>members.id,{onDelete:'cascade'}),
  email:text().notNull(), full_name:text().notNull(), birth_date:text().notNull(), gender:text().notNull(),
  approval_status:text().notNull().default('pending'), contact_note:text(), contacted_at:integer(),
  workplace:text(), workplace_name:text(), extra_workplaces:text().notNull().default('[]'), owner_note:text(),
  approved_format:text(), approved_role:text(), mailbox_code:text(), mailbox_verified_at:integer(), reclaim_at:integer()
},t=>[index('staff_registration_queue').on(t.approval_status,t.contacted_at,t.member_id)]);
export const materials = sqliteTable('materials', {
  workspace:text().notNull().default('brew'),
  id: text().primaryKey(), title: text().notNull(), area: text().notNull(), kind: text().notNull(), recipe_region:text(),
  summary: text().notNull(), ingredients: text().notNull(), steps: text().notNull(), yield_text: text().notNull(),
  photo: text(), file_name: text(), file_type: text(), version: integer().notNull(),
  updated_at: integer().notNull(), editor: text(), sample: integer().notNull()
});
export const files = sqliteTable('files', {
  material_id: text().primaryKey().references(() => materials.id, { onDelete: 'cascade' }),
  contents: blob({mode:'buffer'}).notNull()
});
// Imported card IDs are stable across regions. Null fields inherit the bundled source.
export const recipeEdits=sqliteTable('recipe_edits',{
  id:text().primaryKey(),region:text().notNull(),title:text(),category:text(),blocks:text(),
  version:integer().notNull(),updated_at:integer().notNull(),editor:text().notNull()
},t=>[index('recipe_edits_region').on(t.region)]);
export const topics = sqliteTable('topics', {
  department_access:text(),
  kind:text().notNull().default('topic'),peer_a:text().references(()=>members.id),peer_b:text().references(()=>members.id),
  workspace:text().notNull().default('brew'), region:text().notNull().default('both'),
  emoji: text(),
  id: text().primaryKey(), title: text().notNull(), description: text().notNull(), area: text().notNull(),
  pinned: integer().notNull().default(0), created_at: integer().notNull(), author: text(),
  official: integer().notNull().default(0)
},t=>[uniqueIndex('topic_direct_pair').on(t.workspace,t.peer_a,t.peer_b)]);
export const privateGroupMembers=sqliteTable('private_group_members',{
  topic_id:text().notNull().references(()=>topics.id,{onDelete:'cascade'}),
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'})
},t=>[primaryKey({columns:[t.topic_id,t.member_id]}),index('private_groups_by_member').on(t.member_id,t.topic_id)]);
export const scheduleSources=sqliteTable('schedule_sources',{
  branch:text().primaryKey(),url:text().notNull(),version:integer().notNull()
});
export const messages = sqliteTable('messages', {
  region:text().notNull().default('both'),
  seq: integer().primaryKey({autoIncrement:true}), token: text().notNull().unique(),
  topic_id: text().notNull().references(() => topics.id), author: text().notNull().references(() => members.id),
  lead_broadcast:integer().notNull().default(0), as_news:integer().notNull().default(0), mentions:text().notNull().default('[]'), body: text().notNull(), material_id: text().references(() => materials.id), created_at: integer().notNull()
}, t => [index('messages_topic_seq').on(t.topic_id,t.seq),index('news_marked_seq').on(t.seq).where(sql`as_news = 1`),index('lead_broadcast_seq').on(t.seq).where(sql`lead_broadcast = 1`)]);
export const messageMentions = sqliteTable('message_mentions',{
  message_seq:integer().notNull().references(()=>messages.seq,{onDelete:'cascade'}),
  member_id:text().notNull().references(()=>members.id),read_at:integer(),kind:text().notNull().default('mention')
},t=>[
  primaryKey({columns:[t.message_seq,t.member_id]}),
  index('mentions_member_seq').on(t.member_id,t.message_seq),
  index('mentions_unread_seq').on(t.member_id,t.message_seq).where(sql`read_at IS NULL`)
]);
export const reads = sqliteTable('reads', {
  topic_id: text().notNull().references(() => topics.id), member_id: text().notNull().references(() => members.id),
  through_seq: integer().notNull()
}, t => [primaryKey({columns:[t.topic_id,t.member_id]})]);
export const tasks = sqliteTable('tasks', {
  assignment_notice_at:integer(),
  branch:text().references(()=>venues.id),
  workspace:text().notNull().default('brew'),
  id: text().primaryKey(), title: text().notNull(), details: text().notNull(), area: text().notNull(),
  audience: text().notNull(), person_id: text().references(() => members.id), material_id: text().references(() => materials.id),
  start_date: text().notNull(), time: text().notNull(), repeat_mode: text().notNull(),
  updated_at: integer().notNull(), version: integer().notNull(), sample: integer().notNull()
},t=>[index('task_branch_time').on(t.workspace,t.branch,t.time),index('task_assignment_notice').on(t.assignment_notice_at).where(sql`assignment_notice_at IS NOT NULL`)]);
export const completions = sqliteTable('completions', {
  task_id: text().notNull().references(() => tasks.id, {onDelete:'cascade'}), day: text().notNull(),
  member_id: text().notNull().references(() => members.id), done_at: integer().notNull()
}, t => [primaryKey({columns:[t.task_id,t.day]}),index('completions_member_task').on(t.member_id,t.task_id)]);
export const taskComments=sqliteTable('task_comments',{
  seq:integer().primaryKey({autoIncrement:true}),token:text().notNull().unique(),
  task_id:text().notNull().references(()=>tasks.id,{onDelete:'cascade'}),
  author:text().notNull().references(()=>members.id),body:text().notNull(),created_at:integer().notNull()
},t=>[index('task_comments_page').on(t.task_id,t.seq)]);
export const settings = sqliteTable('settings', { id: text().primaryKey() });

export const boardEntries = sqliteTable('board_entries', {
  workspace:text().notNull().default('brew'),
  id:text().primaryKey(), kind:text().notNull(), area:text().notNull(), branch:text().notNull(), day:text().notNull(),
  title:text().notNull(), body:text().notNull(), author:text().notNull().references(()=>members.id),
  created_at:integer().notNull(), status:text().notNull(), signature:text().notNull(),
  dish_count_id:text()
}, t=>[index('entries_browse').on(t.kind,t.status,t.created_at,t.id),index('entries_branch_day').on(t.kind,t.branch,t.day,t.status),
  index('entries_author_work').on(t.author,t.workspace,t.status,t.kind),index('entries_dish_count').on(t.dish_count_id)]);
export const dishStocks=sqliteTable('dish_stocks',{
  workspace:text().notNull(),branch:text().notNull(),item_key:text().notNull(),title:text().notNull(),
  count_id:text().notNull().unique(),quantity:integer().notNull(),version:integer().notNull()
},t=>[primaryKey({columns:[t.workspace,t.branch,t.item_key]})]);

export const warehouseLinks=sqliteTable('warehouse_links',{
  id:text().primaryKey(),url:text().notNull(),version:integer().notNull()
});
export const boardUploads = sqliteTable('board_uploads', {
  id:text().primaryKey(), entry_id:text().notNull().references(()=>boardEntries.id,{onDelete:'cascade'}),
  position:integer().notNull(), name:text().notNull(), mime:text().notNull(), size:integer().notNull(), object_key:text()
},t=>[index('uploads_entry').on(t.entry_id,t.position)]);
export const assistantGrants = sqliteTable('assistant_grants', {
  workspace:text().notNull().default('brew'),
  id:text().primaryKey(), name:text().notNull(), channel:text().notNull(), requested_by:text().notNull().references(()=>members.id),
  scopes:text().notNull(), days:integer().notNull(), status:text().notNull(), created_at:integer().notNull(),
  approved_by:text(), expires_at:integer(), digest:text().unique(), last_used_at:integer(), last_action:text()
},t=>[index('grants_member').on(t.requested_by,t.channel,t.status)]);

export const venues = sqliteTable('venues',{
  id:text().primaryKey(), workspace:text().notNull(), city:text().notNull(), place:text().notNull(), address:text().notNull(),
  tasks_only:integer().notNull().default(0),
  phone:text().notNull().default(''), map:text().notNull().default('')
},t=>[index('venues_workspace').on(t.workspace)]);
export const ownerLetters = sqliteTable('owner_letters',{
  id:text().primaryKey(), digest:text().notNull(), subject:text().notNull(), created_at:integer().notNull(), owner_read_seq:integer().notNull().default(0)
});
export const ownerLetterMessages = sqliteTable('owner_letter_messages',{
  seq:integer().primaryKey({autoIncrement:true}), token:text().notNull().unique(),
  letter_id:text().notNull().references(()=>ownerLetters.id,{onDelete:'cascade'}), side:text().notNull(), body:text().notNull(), created_at:integer().notNull()
},t=>[index('letter_thread').on(t.letter_id,t.seq)]);

export const regionalReads = sqliteTable('regional_reads',{
  topic_id:text().notNull().references(()=>topics.id),member_id:text().notNull().references(()=>members.id),
  region:text().notNull(),through_seq:integer().notNull()
},t=>[primaryKey({columns:[t.topic_id,t.member_id,t.region]})]);
export const directRoomHides=sqliteTable('direct_room_hides',{
  topic_id:text().notNull().references(()=>topics.id,{onDelete:'cascade'}),
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  through_seq:integer().notNull()
},t=>[primaryKey({columns:[t.topic_id,t.member_id]})]);
export const mentionPushDevices=sqliteTable('mention_push_devices',{
  endpoint:text().primaryKey(),member_id:text().notNull().references(()=>members.id),
  p256dh:text().notNull(),auth:text().notNull(),all_messages:integer().notNull().default(0)
},t=>[index('push_devices_member').on(t.member_id)]);

export const roleProfiles=sqliteTable('role_profiles',{
  id:text().primaryKey(), title:text().notNull(), title_key:text().notNull().unique(), area:text().notNull(), lead:integer().notNull(),
  permissions:text().notNull(), version:integer().notNull()
});
export const chatPins=sqliteTable('chat_pins',{
  topic_id:text().notNull().references(()=>topics.id,{onDelete:'cascade'}), region:text().notNull(),
  message_seq:integer().notNull().references(()=>messages.seq,{onDelete:'cascade'})
},t=>[primaryKey({columns:[t.topic_id,t.region]})]);

export {employmentStarts,staffMerits} from './achievements-schema.js';
export {pokerCalendar,pokerTables,pokerWallets,pokerCommands,pokerAchievementDays} from './poker-schema.js';
export {scheduleShifts,scheduleAssignments,schedulePublication,scheduleStaffExport,scheduleStaffExportMeta,scheduleExtraHours} from './schedule-schema.js';
export {scheduleRefreshJob} from './schedule-refresh-schema.js';
export {chatFiles} from './chat-file-schema.js';
export {fileInspections} from './file-inspection-schema.js';
export {localAccounts,localSessions,localAuthTokens,localAuthRates} from './local-auth-schema.js';
export {accountRemovals} from './account-removal.js';
export {chatMutes} from './chat-mutes.js';

export const emailAccessRequests=sqliteTable('email_access_requests',{
  member_id:text().notNull().references(()=>members.id,{onDelete:'cascade'}),
  purpose:text().notNull(),email:text().notNull(),status:text().notNull().default('pending'),
  requested_at:integer().notNull(),expires_at:integer()
},t=>[primaryKey({columns:[t.member_id,t.purpose]}),index('email_access_queue').on(t.status,t.requested_at)]);

export const chatTopicOrders=sqliteTable('chat_topic_orders',{
  workspace:text().notNull(), kind:text().notNull(), region:text().notNull(),
  ids:text().notNull(), version:integer().notNull()
},t=>[primaryKey({columns:[t.workspace,t.kind,t.region]})]);

export {securityAlerts} from './security-alerts.js';

export const homeMaterialSelections=sqliteTable('home_material_selections',{
  workspace:text().primaryKey(),selection:text().notNull(),version:integer().notNull()
});
export {directVoiceNotes,voiceObjectCleanup,scheduledDirectMessages} from './direct-message-schema.js';
export {supportReports,supportReportMessages,personalNotes} from './staff-desk.js';
export {expenseEntries,expenseMemberships} from './expense-ledger.js';
