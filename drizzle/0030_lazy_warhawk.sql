CREATE TABLE `autopilot_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`base_commit` text,
	`end_reason` text,
	`current_item_id` text,
	`task_start_commit` text,
	`resume_at` integer,
	`restarts` integer DEFAULT 0 NOT NULL,
	`stats` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `autopilot_runs_session_idx` ON `autopilot_runs` (`session_id`);--> statement-breakpoint
ALTER TABLE `queue_items` ADD `run_id` text;--> statement-breakpoint
ALTER TABLE `queue_items` ADD `commit_hash` text;--> statement-breakpoint
ALTER TABLE `queue_items` ADD `parked_branch` text;--> statement-breakpoint
ALTER TABLE `queue_items` ADD `outcome_note` text;--> statement-breakpoint
ALTER TABLE `queue_items` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `autopilot` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `autopilot_settings` text;