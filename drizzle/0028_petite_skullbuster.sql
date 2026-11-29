CREATE TABLE `tester_credentials` (
	`project_key` text PRIMARY KEY NOT NULL,
	`login` text DEFAULT '' NOT NULL,
	`password` text DEFAULT '' NOT NULL,
	`note` text,
	`updated_at` integer NOT NULL
);
