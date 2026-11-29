ALTER TABLE `agents` ADD `engine` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `engine_planner` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `engine_worker` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `engine_resolver` text;