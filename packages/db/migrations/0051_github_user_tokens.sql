CREATE TABLE `github_user_tokens` (
	`user_id` text PRIMARY KEY NOT NULL,
	`secret` text NOT NULL,
	`expires_at` integer,
	`renewing_until` integer,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
