CREATE TABLE `employment_starts` (
	`member_id` text PRIMARY KEY NOT NULL,
	`start_day` text NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `staff_merits` (
	`member_id` text NOT NULL,
	`badge` text NOT NULL,
	`reason` text NOT NULL,
	`awarded_by` text NOT NULL,
	`awarded_at` integer NOT NULL,
	PRIMARY KEY(`member_id`, `badge`),
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`awarded_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
