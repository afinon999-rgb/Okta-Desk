CREATE INDEX `entries_author_work` ON `board_entries` (`author`,`workspace`,`status`,`kind`);--> statement-breakpoint
CREATE INDEX `completions_member_task` ON `completions` (`member_id`,`task_id`);