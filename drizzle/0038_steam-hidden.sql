CREATE TABLE `steam_hidden_apps` (
	`user_id` text NOT NULL,
	`steam_user` text NOT NULL,
	`app` text NOT NULL,
	`reason` text NOT NULL,
	`put_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `steam_user`, `app`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `entries` ADD `privacy_by` text;--> statement-breakpoint
ALTER TABLE `steam_connect_requests` ADD `both_ways` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `steam_connections` ADD `both_ways` integer DEFAULT false NOT NULL;