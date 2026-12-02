CREATE TABLE `account_removals` (
	`identity_digest` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `chat_mutes` (
	`topic_id` text NOT NULL,
	`region` text NOT NULL,
	`member_id` text NOT NULL,
	`moderator_id` text,
	`until` integer,
	`version` integer NOT NULL,
	PRIMARY KEY(`topic_id`, `region`, `member_id`),
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`moderator_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chat_mute_region" CHECK("chat_mutes"."region" IN ('global','kmv','domodedovo')),
	CONSTRAINT "chat_mute_until" CHECK("chat_mutes"."until" IS NULL OR "chat_mutes"."until" >= 0)
);
