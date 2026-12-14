CREATE TABLE `android_push_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`session_digest` text NOT NULL,
	`pairing_digest` text,
	`pairing_expires_at` integer NOT NULL,
	`device_digest` text,
	`token` text,
	`web_endpoint` text,
	FOREIGN KEY (`session_digest`) REFERENCES `local_sessions`(`digest`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "android_push_complete" CHECK(("android_push_devices"."device_digest" IS NULL) = ("android_push_devices"."token" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `android_push_devices_pairing_digest_unique` ON `android_push_devices` (`pairing_digest`);--> statement-breakpoint
CREATE UNIQUE INDEX `android_push_devices_device_digest_unique` ON `android_push_devices` (`device_digest`);--> statement-breakpoint
CREATE UNIQUE INDEX `android_push_devices_token_unique` ON `android_push_devices` (`token`);--> statement-breakpoint
CREATE UNIQUE INDEX `android_push_session` ON `android_push_devices` (`session_digest`) WHERE "android_push_devices"."token" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `android_push_pairing_expiry` ON `android_push_devices` (`pairing_expires_at`) WHERE "android_push_devices"."token" IS NULL;--> statement-breakpoint
CREATE TABLE `android_push_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`payload` text NOT NULL,
	`expires_at` integer NOT NULL,
	`presented_at` integer,
	FOREIGN KEY (`device_id`) REFERENCES `android_push_devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `android_push_receipts_expiry` ON `android_push_receipts` (`expires_at`);--> statement-breakpoint
CREATE INDEX `android_push_receipts_device` ON `android_push_receipts` (`device_id`);--> statement-breakpoint
CREATE VIEW `connected_android_push_devices` AS SELECT d.*,s.member_id,p.role,p.active_format,p.name
FROM android_push_devices d JOIN local_sessions s ON s.digest=d.session_digest
JOIN local_accounts a ON a.member_id=s.member_id AND a.version=s.version
JOIN members p ON p.id=s.member_id JOIN staff_registration r ON r.member_id=p.id
WHERE d.token IS NOT NULL AND s.expires_at>unixepoch()*1000
  AND p.active_format IN ('brew','fest') AND p.role NOT IN ('assistant','removed')
  AND r.approval_status='approved';--> statement-breakpoint
CREATE VIEW `okta_push_targets` AS SELECT w.endpoint,w.p256dh,w.auth,w.member_id,w.all_messages, 'web' AS transport,
  NULL AS device_id, NULL AS native_token, NULL AS web_endpoint
FROM mention_push_devices w WHERE NOT EXISTS (
  SELECT 1 FROM connected_android_push_devices a WHERE a.member_id=w.member_id AND a.web_endpoint=w.endpoint
)
UNION ALL
SELECT NULL,NULL,NULL,a.member_id,0,'android',a.id,a.token,a.web_endpoint
FROM connected_android_push_devices a;