ALTER TABLE `mention_push_devices` ADD `all_messages` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `message_mentions` ADD `kind` text DEFAULT 'mention' NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `branch` text REFERENCES venues(id);--> statement-breakpoint
CREATE INDEX `task_branch_time` ON `tasks` (`workspace`,`branch`,`time`);--> statement-breakpoint
ALTER TABLE `topics` ADD `kind` text DEFAULT 'topic' NOT NULL;--> statement-breakpoint
ALTER TABLE `topics` ADD `peer_a` text REFERENCES members(id);--> statement-breakpoint
ALTER TABLE `topics` ADD `peer_b` text REFERENCES members(id);--> statement-breakpoint
CREATE UNIQUE INDEX `topic_direct_pair` ON `topics` (`workspace`,`peer_a`,`peer_b`);
--> statement-breakpoint
INSERT INTO topics(id,title,description,area,emoji,workspace,region,kind,created_at)
VALUES('lead:brew','Руководство','Владелец, руководители кофеен и шефы','all','🔒','brew','global','lead',0);
