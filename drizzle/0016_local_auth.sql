CREATE TABLE `local_accounts` (
	`member_id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`password_hash` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_accounts_email_unique` ON `local_accounts` (`email`);--> statement-breakpoint
CREATE TABLE `local_auth_rates` (
	`bucket` text PRIMARY KEY NOT NULL,
	`hits` integer NOT NULL,
	`until_at` integer NOT NULL,
	`stamp` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `local_rate_age` ON `local_auth_rates` (`until_at`);--> statement-breakpoint
CREATE TABLE `local_auth_tokens` (
	`member_id` text NOT NULL,
	`purpose` text NOT NULL,
	`digest` text NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`member_id`, `purpose`),
	CONSTRAINT "local_token_claim_valid" CHECK("local_auth_tokens"."consumed_at" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_auth_tokens_digest_unique` ON `local_auth_tokens` (`digest`);--> statement-breakpoint
CREATE TABLE `local_sessions` (
	`digest` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `local_accounts`(`member_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `local_session_member` ON `local_sessions` (`member_id`,`created_at`);