CREATE TABLE `github_user_repo_checks` (
	`user_id` text PRIMARY KEY NOT NULL,
	`checked_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `sandbox_active` ADD `model_micros` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sandbox_active` ADD `unpriced_calls` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- People with push rights on record already had them read from GitHub.
INSERT OR IGNORE INTO `github_user_repo_checks` (`user_id`, `checked_at`)
SELECT DISTINCT `user_id`, unixepoch('subsec') * 1000 FROM `github_user_repos`;
