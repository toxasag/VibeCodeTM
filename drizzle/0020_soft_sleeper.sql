ALTER TABLE `agents` ADD `interrupted_at` integer;--> statement-breakpoint
ALTER TABLE `agents` ADD `resume_prompt` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `resume_reason` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `resume_attempts` integer DEFAULT 0 NOT NULL;