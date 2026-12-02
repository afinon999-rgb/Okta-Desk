CREATE TABLE `schedule_staff_export` (
	`row_no` integer PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`branch` text NOT NULL,
	`source` text NOT NULL,
	`area` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `schedule_staff_export_meta` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`digest` text NOT NULL,
	`first_day` text NOT NULL,
	`end_day` text NOT NULL,
	`row_count` integer NOT NULL
);
