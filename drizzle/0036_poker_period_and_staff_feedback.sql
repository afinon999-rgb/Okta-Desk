CREATE TABLE `poker_calendar` (
	`id` integer PRIMARY KEY NOT NULL,
	`activated_on` text NOT NULL,
	`reset_on` text DEFAULT '' NOT NULL,
	CONSTRAINT "poker_calendar_singleton" CHECK("poker_calendar"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE `support_reports` ADD `verification` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `support_reports` ADD `feedback` text DEFAULT '' NOT NULL;
--> statement-breakpoint
INSERT INTO poker_calendar(id,activated_on) VALUES(1,date('now','+3 hours'));
