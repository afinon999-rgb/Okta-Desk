CREATE TABLE `owner_letter_messages` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token` text NOT NULL,
	`letter_id` text NOT NULL,
	`side` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`letter_id`) REFERENCES `owner_letters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `owner_letter_messages_token_unique` ON `owner_letter_messages` (`token`);--> statement-breakpoint
CREATE INDEX `letter_thread` ON `owner_letter_messages` (`letter_id`,`seq`);--> statement-breakpoint
CREATE TABLE `owner_letters` (
	`id` text PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`subject` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `regional_reads` (
	`topic_id` text NOT NULL,
	`member_id` text NOT NULL,
	`region` text NOT NULL,
	`through_seq` integer NOT NULL,
	PRIMARY KEY(`topic_id`, `member_id`, `region`),
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `venues` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace` text NOT NULL,
	`city` text NOT NULL,
	`place` text NOT NULL,
	`address` text NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`map` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `venues_workspace` ON `venues` (`workspace`);--> statement-breakpoint
ALTER TABLE `assistant_grants` ADD `workspace` text DEFAULT 'brew' NOT NULL;--> statement-breakpoint
ALTER TABLE `board_entries` ADD `workspace` text DEFAULT 'brew' NOT NULL;--> statement-breakpoint
ALTER TABLE `materials` ADD `workspace` text DEFAULT 'brew' NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `home_format` text;--> statement-breakpoint
ALTER TABLE `members` ADD `active_format` text;--> statement-breakpoint
ALTER TABLE `members` ADD `dual_access` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `region` text DEFAULT 'both' NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `workspace` text DEFAULT 'brew' NOT NULL;--> statement-breakpoint
ALTER TABLE `topics` ADD `workspace` text DEFAULT 'brew' NOT NULL;--> statement-breakpoint
ALTER TABLE `topics` ADD `region` text DEFAULT 'both' NOT NULL;