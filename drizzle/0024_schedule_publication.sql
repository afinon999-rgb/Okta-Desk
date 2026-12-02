CREATE TABLE `schedule_publication` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`digest` text NOT NULL,
	`first_day` text NOT NULL,
	`end_day` text NOT NULL,
	`imported_at` integer NOT NULL,
	`entry_count` integer NOT NULL,
	`branch_ends` text NOT NULL,
	`rosters` text NOT NULL
);
