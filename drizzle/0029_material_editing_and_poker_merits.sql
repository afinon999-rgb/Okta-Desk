CREATE TABLE `home_material_selections` (
	`workspace` text PRIMARY KEY NOT NULL,
	`selection` text NOT NULL,
	`version` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `poker_achievement_days` (
	`member_id` text NOT NULL,
	`day` text NOT NULL,
	`wins` integer NOT NULL,
	`net_chips` integer NOT NULL,
	PRIMARY KEY(`member_id`, `day`),
	FOREIGN KEY (`member_id`) REFERENCES `poker_wallets`(`member_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "poker_daily_wins" CHECK("poker_achievement_days"."wins" >= 0)
);
--> statement-breakpoint
CREATE TABLE `recipe_edits` (
	`id` text PRIMARY KEY NOT NULL,
	`region` text NOT NULL,
	`title` text,
	`category` text,
	`blocks` text,
	`version` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`editor` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `recipe_edits_region` ON `recipe_edits` (`region`);