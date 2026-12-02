CREATE TABLE `direct_room_hides` (
	`topic_id` text NOT NULL,
	`member_id` text NOT NULL,
	`through_seq` integer NOT NULL,
	PRIMARY KEY(`topic_id`, `member_id`),
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `topics` ADD `department_access` text;
--> statement-breakpoint
INSERT INTO topics(id,title,description,area,department_access,emoji,workspace,region,kind,created_at)
VALUES ('dept:brew:kitchen','Окта повара','Рабочая группа кухни.','kitchen','kitchen','🍳','brew','both','department',0),
       ('dept:brew:bar','Окта бар','Рабочая группа бара.','bar','bar','☕','brew','both','department',0);
