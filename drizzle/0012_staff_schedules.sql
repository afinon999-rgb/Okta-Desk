CREATE TABLE `schedule_assignments` (
	`branch` text NOT NULL,
	`day` text NOT NULL,
	`shift` text NOT NULL,
	`area` text NOT NULL,
	`member_id` text NOT NULL,
	PRIMARY KEY(`day`, `shift`, `member_id`),
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`branch`,`day`,`shift`,`area`) REFERENCES `schedule_shifts`(`branch`,`day`,`shift`,`area`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `schedule_assignments_venue_day` ON `schedule_assignments` (`branch`,`day`,`shift`,`area`);--> statement-breakpoint
CREATE TABLE `schedule_shifts` (
	`branch` text NOT NULL,
	`day` text NOT NULL,
	`shift` text NOT NULL,
	`area` text NOT NULL,
	`version` integer NOT NULL,
	`write_id` text NOT NULL,
	PRIMARY KEY(`branch`, `day`, `shift`, `area`),
	FOREIGN KEY (`branch`) REFERENCES `venues`(`id`) ON UPDATE no action ON DELETE no action
);
