CREATE TABLE `dish_stocks` (
	`workspace` text NOT NULL,
	`branch` text NOT NULL,
	`item_key` text NOT NULL,
	`title` text NOT NULL,
	`count_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`version` integer NOT NULL,
	PRIMARY KEY(`workspace`, `branch`, `item_key`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dish_stocks_count_id_unique` ON `dish_stocks` (`count_id`);--> statement-breakpoint
CREATE TABLE `schedule_extra_hours` (
	`workspace` text NOT NULL,
	`area` text NOT NULL,
	`day` text NOT NULL,
	`member_id` text NOT NULL,
	`minutes` integer NOT NULL,
	`version` integer NOT NULL,
	`write_id` text NOT NULL,
	PRIMARY KEY(`workspace`, `area`, `day`, `member_id`),
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `support_report_messages` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token` text NOT NULL,
	`report_id` text NOT NULL,
	`author` text,
	`side` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`report_id`) REFERENCES `support_reports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `support_report_messages_token_unique` ON `support_report_messages` (`token`);--> statement-breakpoint
CREATE INDEX `support_report_message_page` ON `support_report_messages` (`report_id`,`seq`);--> statement-breakpoint
CREATE TABLE `warehouse_links` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`version` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `board_entries` ADD `dish_count_id` text;--> statement-breakpoint
CREATE INDEX `entries_dish_count` ON `board_entries` (`dish_count_id`);