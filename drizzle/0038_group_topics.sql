ALTER TABLE `topics` ADD `parent_id` text REFERENCES topics(id);--> statement-breakpoint
CREATE INDEX `group_topics_parent` ON `topics` (`parent_id`);