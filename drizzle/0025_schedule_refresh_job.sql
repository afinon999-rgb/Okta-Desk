CREATE TABLE `schedule_refresh_job` (
	`id` integer PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`status` text NOT NULL,
	`lease_until` integer NOT NULL,
	`retry_after` integer NOT NULL
);
