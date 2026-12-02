CREATE TABLE `chat_files` (
	`message_seq` integer PRIMARY KEY NOT NULL,
	`object_key` text NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`digest` text NOT NULL,
	FOREIGN KEY (`message_seq`) REFERENCES `messages`(`seq`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chat_file_size" CHECK("chat_files"."size" BETWEEN 1 AND 15728640)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_files_object_key_unique` ON `chat_files` (`object_key`);