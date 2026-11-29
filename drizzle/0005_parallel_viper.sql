CREATE TABLE `queue_items` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`goal` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `queue_session_idx` ON `queue_items` (`session_id`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `pr_workflow` integer DEFAULT false NOT NULL;