CREATE TABLE `wishlist_items` (
	`user_id` text NOT NULL,
	`source` text NOT NULL,
	`store_id` text NOT NULL,
	`title` text,
	`igdb_id` integer,
	`state` text DEFAULT 'new' NOT NULL,
	`tried_at` integer,
	`first_seen_at` integer NOT NULL,
	`entry_id` text,
	PRIMARY KEY(`user_id`, `source`, `store_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "wishlist_items_source" CHECK("wishlist_items"."source" in ('steam', 'playstation', 'xbox', 'nintendo')),
	CONSTRAINT "wishlist_items_state" CHECK("wishlist_items"."state" in ('new', 'game', 'added', 'known', 'other'))
);
--> statement-breakpoint
ALTER TABLE `platform_links` ADD `wishlist_problem` text;