CREATE TABLE `family_items` (
	`user_id` text NOT NULL,
	`source` text NOT NULL,
	`store_id` text NOT NULL,
	`title` text NOT NULL,
	`igdb_id` integer,
	`name` text,
	`year` integer,
	`cover` text,
	`adult` integer DEFAULT false NOT NULL,
	`tried_at` integer,
	`first_seen_at` integer NOT NULL,
	`entry_id` text,
	PRIMARY KEY(`user_id`, `source`, `store_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `platform_links` ADD `family_read_at` integer;