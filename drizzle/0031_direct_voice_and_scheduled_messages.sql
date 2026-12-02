CREATE TABLE `direct_voice_notes` (
	`message_seq` integer PRIMARY KEY NOT NULL,
	`object_key` text NOT NULL,
	`object_version` text NOT NULL,
	`etag` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	`digest` text NOT NULL,
	FOREIGN KEY (`message_seq`) REFERENCES `messages`(`seq`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "voice_bytes" CHECK("direct_voice_notes"."size" BETWEEN 1 AND 4194304),
	CONSTRAINT "voice_duration" CHECK("direct_voice_notes"."duration_ms" BETWEEN 1 AND 120000),
	CONSTRAINT "voice_mime" CHECK("direct_voice_notes"."mime" IN ('audio/mp4','audio/webm'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `direct_voice_notes_object_key_unique` ON `direct_voice_notes` (`object_key`);--> statement-breakpoint
CREATE TABLE `scheduled_direct_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`due_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`cancelled_at` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `scheduled_direct_due` ON `scheduled_direct_messages` (`due_at`,`id`);--> statement-breakpoint
CREATE INDEX `scheduled_direct_owner` ON `scheduled_direct_messages` (`author`,`topic_id`,`due_at`);--> statement-breakpoint
CREATE TABLE `voice_object_cleanup` (
	`object_key` text PRIMARY KEY NOT NULL,
	`collect_after` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `voice_cleanup_due` ON `voice_object_cleanup` (`collect_after`);
--> statement-breakpoint
CREATE TRIGGER direct_voice_discard AFTER DELETE ON direct_voice_notes
BEGIN
  INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) VALUES(OLD.object_key,0);
END;
