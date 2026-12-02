ALTER TABLE `staff_registration` ADD `contact_note` text;--> statement-breakpoint
ALTER TABLE `staff_registration` ADD `contacted_at` integer;--> statement-breakpoint
ALTER TABLE `staff_registration` ADD `approved_format` text;--> statement-breakpoint
ALTER TABLE `staff_registration` ADD `approved_role` text;--> statement-breakpoint
CREATE INDEX `staff_registration_queue` ON `staff_registration` (`approval_status`,`contacted_at`,`member_id`);
