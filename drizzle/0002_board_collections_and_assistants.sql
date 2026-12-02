CREATE TABLE `assistant_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`channel` text NOT NULL,
	`requested_by` text NOT NULL,
	`scopes` text NOT NULL,
	`days` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`approved_by` text,
	`expires_at` integer,
	`digest` text,
	`last_used_at` integer,
	`last_action` text,
	FOREIGN KEY (`requested_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_grants_digest_unique` ON `assistant_grants` (`digest`);--> statement-breakpoint
CREATE INDEX `grants_member` ON `assistant_grants` (`requested_by`,`channel`,`status`);--> statement-breakpoint
CREATE TABLE `board_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`area` text NOT NULL,
	`branch` text NOT NULL,
	`day` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`author` text NOT NULL,
	`created_at` integer NOT NULL,
	`status` text NOT NULL,
	`signature` text NOT NULL,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `entries_browse` ON `board_entries` (`kind`,`status`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `entries_branch_day` ON `board_entries` (`kind`,`branch`,`day`,`status`);--> statement-breakpoint
CREATE TABLE `board_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`object_key` text,
	FOREIGN KEY (`entry_id`) REFERENCES `board_entries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `uploads_entry` ON `board_uploads` (`entry_id`,`position`);