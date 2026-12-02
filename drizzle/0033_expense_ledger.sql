CREATE TABLE `expense_entries` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`owner_id` text NOT NULL,
	`scope` text NOT NULL,
	`author` text,
	`amount_kopecks` integer NOT NULL,
	`description` text NOT NULL,
	`category` text NOT NULL,
	`day` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "expense_entry_scope" CHECK("expense_entries"."scope" IN ('personal','shared')),
	CONSTRAINT "expense_entry_amount" CHECK(typeof("expense_entries"."amount_kopecks") = 'integer' AND "expense_entries"."amount_kopecks" BETWEEN 1 AND 99999999999)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `expense_entries_id_unique` ON `expense_entries` (`id`);--> statement-breakpoint
CREATE INDEX `expense_entries_by_day` ON `expense_entries` (`owner_id`,`scope`,`day`,`seq`);--> statement-breakpoint
CREATE TABLE `expense_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`member_id` text NOT NULL,
	`status` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "expense_member_status" CHECK("expense_memberships"."status" IN ('pending','accepted','declined','revoked')),
	CONSTRAINT "expense_distinct_members" CHECK("expense_memberships"."owner_id" <> "expense_memberships"."member_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `expense_live_membership` ON `expense_memberships` (`owner_id`,`member_id`) WHERE "expense_memberships"."status" IN ('pending','accepted');--> statement-breakpoint
CREATE INDEX `expense_membership_inbox` ON `expense_memberships` (`member_id`,`status`);