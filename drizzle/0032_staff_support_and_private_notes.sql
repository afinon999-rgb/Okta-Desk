CREATE TABLE `personal_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`due_at` integer,
	`done` integer DEFAULT 0 NOT NULL,
	`next_push` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `personal_note_author` ON `personal_notes` (`author`,`done`,`due_at`);--> statement-breakpoint
CREATE INDEX `personal_note_push` ON `personal_notes` (`next_push`) WHERE "personal_notes"."next_push" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `support_reports` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`workspace` text NOT NULL,
	`author` text,
	`description` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`response` text DEFAULT '' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`object_key` text,
	`mime` text,
	`size` integer,
	`digest` text,
	FOREIGN KEY (`author`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `support_reports_id_unique` ON `support_reports` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `support_reports_object_key_unique` ON `support_reports` (`object_key`);--> statement-breakpoint
CREATE INDEX `support_author` ON `support_reports` (`author`,`seq`);--> statement-breakpoint
CREATE INDEX `support_workspace` ON `support_reports` (`workspace`,`seq`);--> statement-breakpoint
CREATE INDEX `support_queue` ON `support_reports` (`status`,`seq`);