CREATE TABLE `task_comments` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token` text NOT NULL,
	`task_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_comments_token_unique` ON `task_comments` (`token`);--> statement-breakpoint
CREATE INDEX `task_comments_page` ON `task_comments` (`task_id`,`seq`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `assignment_notice_at` integer;--> statement-breakpoint
CREATE INDEX `task_assignment_notice` ON `tasks` (`assignment_notice_at`) WHERE assignment_notice_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE `venues` ADD `tasks_only` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
INSERT INTO venues (id,workspace,city,place,address,tasks_only)
VALUES ('internal:prep-kitchen','brew','','Заготовочный цех','',1);
