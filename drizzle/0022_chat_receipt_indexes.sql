DROP INDEX `mentions_recipient`;--> statement-breakpoint
CREATE INDEX `mentions_member_seq` ON `message_mentions` (`member_id`,`message_seq`);--> statement-breakpoint
CREATE INDEX `mentions_unread_seq` ON `message_mentions` (`member_id`,`message_seq`) WHERE read_at IS NULL;