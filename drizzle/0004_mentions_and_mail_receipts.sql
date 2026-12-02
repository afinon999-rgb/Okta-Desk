CREATE TABLE `message_mentions` (
	`message_seq` integer NOT NULL,
	`member_id` text NOT NULL,
	`read_at` integer,
	PRIMARY KEY(`message_seq`, `member_id`),
	FOREIGN KEY (`message_seq`) REFERENCES `messages`(`seq`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mentions_recipient` ON `message_mentions` (`member_id`,`read_at`,`message_seq`);--> statement-breakpoint
ALTER TABLE `messages` ADD `mentions` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `owner_letters` ADD `owner_read_seq` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE owner_letters SET owner_read_seq=COALESCE((
  SELECT MAX(seq) FROM owner_letter_messages
  WHERE letter_id=owner_letters.id AND side='owner'
),0);
