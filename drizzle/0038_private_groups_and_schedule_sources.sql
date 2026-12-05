CREATE TABLE `private_group_members` (
	`topic_id` text NOT NULL,
	`member_id` text NOT NULL,
	PRIMARY KEY(`topic_id`, `member_id`),
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `private_groups_by_member` ON `private_group_members` (`member_id`,`topic_id`);--> statement-breakpoint
CREATE TABLE `schedule_sources` (
	`branch` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`version` integer NOT NULL
);
