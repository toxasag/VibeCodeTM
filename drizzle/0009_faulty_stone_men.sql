ALTER TABLE `sessions` ADD `provider` text DEFAULT 'anthropic' NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `worker_count` integer DEFAULT 3 NOT NULL;