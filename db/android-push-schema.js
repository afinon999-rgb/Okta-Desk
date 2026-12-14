import {sql} from 'drizzle-orm';
import {check,index,integer,sqliteTable,sqliteView,text,uniqueIndex} from 'drizzle-orm/sqlite-core';
import {localSessions} from './local-auth-schema.js';

export const androidPushDevices=sqliteTable('android_push_devices',{
  id:text().primaryKey().notNull(),
  session_digest:text().notNull().references(()=>localSessions.digest,{onUpdate:'cascade',onDelete:'cascade'}),
  pairing_digest:text().unique(),pairing_expires_at:integer().notNull(),
  device_digest:text().unique(),token:text().unique(),web_endpoint:text()
},t=>[
  uniqueIndex('android_push_session').on(t.session_digest).where(sql`${t.token} IS NOT NULL`),
  index('android_push_pairing_expiry').on(t.pairing_expires_at).where(sql`${t.token} IS NULL`),
  check('android_push_complete',sql`(${t.device_digest} IS NULL) = (${t.token} IS NULL)`)
]);

export const androidPushReceipts=sqliteTable('android_push_receipts',{
  id:text().primaryKey().notNull(),
  device_id:text().notNull().references(()=>androidPushDevices.id,{onDelete:'cascade'}),
  payload:text().notNull(),expires_at:integer().notNull(),presented_at:integer()
},t=>[index('android_push_receipts_expiry').on(t.expires_at),index('android_push_receipts_device').on(t.device_id)]);

export const connectedAndroidPushDevices=sqliteView('connected_android_push_devices',{
  id:text(),session_digest:text(),pairing_digest:text(),pairing_expires_at:integer(),device_digest:text(),token:text(),
  web_endpoint:text(),member_id:text(),role:text(),active_format:text(),name:text()
}).as(sql`SELECT d.*,s.member_id,p.role,p.active_format,p.name
FROM android_push_devices d JOIN local_sessions s ON s.digest=d.session_digest
JOIN local_accounts a ON a.member_id=s.member_id AND a.version=s.version
JOIN members p ON p.id=s.member_id JOIN staff_registration r ON r.member_id=p.id
WHERE d.token IS NOT NULL AND s.expires_at>unixepoch()*1000
  AND p.active_format IN ('brew','fest') AND p.role NOT IN ('assistant','removed')
  AND r.approval_status='approved'`);

export const pushTargetsView=sqliteView('okta_push_targets',{
  endpoint:text(),p256dh:text(),auth:text(),member_id:text(),all_messages:integer(),transport:text(),
  device_id:text(),native_token:text(),web_endpoint:text()
}).as(sql`SELECT w.endpoint,w.p256dh,w.auth,w.member_id,w.all_messages, 'web' AS transport,
  NULL AS device_id, NULL AS native_token, NULL AS web_endpoint
FROM mention_push_devices w WHERE NOT EXISTS (
  SELECT 1 FROM connected_android_push_devices a WHERE a.member_id=w.member_id AND a.web_endpoint=w.endpoint
)
UNION ALL
SELECT NULL,NULL,NULL,a.member_id,0,'android',a.id,a.token,a.web_endpoint
FROM connected_android_push_devices a`);
