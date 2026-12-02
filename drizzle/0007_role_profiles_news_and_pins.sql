CREATE TABLE `chat_pins` (
	`topic_id` text NOT NULL,
	`region` text NOT NULL,
	`message_seq` integer NOT NULL,
	PRIMARY KEY(`topic_id`, `region`),
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_seq`) REFERENCES `messages`(`seq`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `role_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`title_key` text NOT NULL,
	`area` text NOT NULL,
	`lead` integer NOT NULL,
	`permissions` text NOT NULL,
	`version` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `role_profiles_title_key_unique` ON `role_profiles` (`title_key`);--> statement-breakpoint
ALTER TABLE `members` ADD `role_confirmed` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `as_news` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `news_marked_seq` ON `messages` (`seq`) WHERE as_news = 1;