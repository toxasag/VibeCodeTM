ALTER TABLE `sessions` ADD `work_branch` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `allow_deploy` integer DEFAULT false NOT NULL;