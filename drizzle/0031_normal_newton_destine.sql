CREATE TABLE `operations` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`operation_id` text NOT NULL,
	`kind` text NOT NULL,
	`args_hash` text NOT NULL,
	`state` text DEFAULT 'accepted' NOT NULL,
	`session_id` text,
	`item_id` text,
	`result` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `operations_key_idx` ON `operations` (`source`,`operation_id`);--> statement-breakpoint
CREATE INDEX `operations_session_idx` ON `operations` (`session_id`);