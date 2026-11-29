ALTER TABLE `sessions` ADD `auto_push` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `merge_strategy` text DEFAULT 'merge' NOT NULL;