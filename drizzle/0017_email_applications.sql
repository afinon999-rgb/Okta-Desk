CREATE TABLE `email_access_requests` (
	`member_id` text NOT NULL,
	`purpose` text NOT NULL,
	`email` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_at` integer NOT NULL,
	`expires_at` integer,
	PRIMARY KEY(`member_id`, `purpose`),
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `email_access_queue` ON `email_access_requests` (`status`,`requested_at`);--> statement-breakpoint
ALTER TABLE `staff_registration` ADD `mailbox_code` text;--> statement-breakpoint
ALTER TABLE `staff_registration` ADD `mailbox_verified_at` integer;--> statement-breakpoint
ALTER TABLE `staff_registration` ADD `reclaim_at` integer;