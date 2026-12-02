CREATE TABLE `poker_commands` (
	`member_id` text NOT NULL,
	`request_id` text NOT NULL,
	`table_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`member_id`, `request_id`),
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `poker_command_age` ON `poker_commands` (`member_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `poker_tables` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`state` text NOT NULL,
	`seated` integer DEFAULT 0 NOT NULL,
	`phase` text DEFAULT 'waiting' NOT NULL,
	`pot` integer DEFAULT 0 NOT NULL,
	`due_at` integer,
	CONSTRAINT "poker_table_number" CHECK("poker_tables"."id" BETWEEN 1 AND 3),
	CONSTRAINT "poker_table_version" CHECK("poker_tables"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE `poker_wallets` (
	`member_id` text PRIMARY KEY NOT NULL,
	`balance` integer NOT NULL,
	`daily_day` text NOT NULL,
	`table_id` integer,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`table_id`) REFERENCES `poker_tables`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "poker_wallet_balance" CHECK("poker_wallets"."balance" >= 0)
);
