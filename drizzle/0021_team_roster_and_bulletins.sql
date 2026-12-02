CREATE TABLE `chat_topic_orders` (
	`workspace` text NOT NULL,
	`kind` text NOT NULL,
	`region` text NOT NULL,
	`ids` text NOT NULL,
	`version` integer NOT NULL,
	PRIMARY KEY(`workspace`, `kind`, `region`)
);
--> statement-breakpoint
CREATE TABLE `security_alerts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bucket` integer NOT NULL,
	`kind` text NOT NULL,
	`workspace` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`seen` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `security_alert_group` ON `security_alerts` (`bucket`,`actor_kind`,`actor_id`,`kind`,`workspace`);--> statement-breakpoint
CREATE INDEX `security_alert_unread` ON `security_alerts` (`seen`,`bucket`);--> statement-breakpoint
ALTER TABLE `messages` ADD `lead_broadcast` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `lead_broadcast_seq` ON `messages` (`seq`) WHERE lead_broadcast = 1;