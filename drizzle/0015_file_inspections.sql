CREATE TABLE `file_inspections` (
	`object_key` text PRIMARY KEY NOT NULL,
	`object_version` text NOT NULL,
	`etag` text NOT NULL,
	`policy` text NOT NULL,
	`workspace` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`expected_digest` text NOT NULL,
	`verdict` text NOT NULL
);
