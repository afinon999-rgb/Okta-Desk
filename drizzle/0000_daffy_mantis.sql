CREATE TABLE `completions` (
	`task_id` text NOT NULL,
	`day` text NOT NULL,
	`member_id` text NOT NULL,
	`done_at` integer NOT NULL,
	PRIMARY KEY(`task_id`, `day`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `files` (
	`material_id` text PRIMARY KEY NOT NULL,
	`contents` blob NOT NULL,
	FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `materials` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`area` text NOT NULL,
	`kind` text NOT NULL,
	`summary` text NOT NULL,
	`ingredients` text NOT NULL,
	`steps` text NOT NULL,
	`yield_text` text NOT NULL,
	`photo` text,
	`file_name` text,
	`file_type` text,
	`version` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`editor` text,
	`sample` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`joined_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token` text NOT NULL,
	`topic_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`material_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_token_unique` ON `messages` (`token`);--> statement-breakpoint
CREATE INDEX `messages_topic_seq` ON `messages` (`topic_id`,`seq`);--> statement-breakpoint
CREATE TABLE `reads` (
	`topic_id` text NOT NULL,
	`member_id` text NOT NULL,
	`through_seq` integer NOT NULL,
	PRIMARY KEY(`topic_id`, `member_id`),
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`details` text NOT NULL,
	`area` text NOT NULL,
	`audience` text NOT NULL,
	`person_id` text,
	`material_id` text,
	`start_date` text NOT NULL,
	`time` text NOT NULL,
	`repeat_mode` text NOT NULL,
	`updated_at` integer NOT NULL,
	`version` integer NOT NULL,
	`sample` integer NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `topics` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`area` text NOT NULL,
	`pinned` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`author` text,
	`official` integer DEFAULT 0 NOT NULL
);
