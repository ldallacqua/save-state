-- What the Steam plugin's connection left (ADR 014): nothing reads or writes it any more.
DELETE FROM `steam_connections`;--> statement-breakpoint
DELETE FROM `steam_connect_requests`;--> statement-breakpoint
DELETE FROM `steam_private_apps`;--> statement-breakpoint
DELETE FROM `steam_hidden_apps`;--> statement-breakpoint
DELETE FROM `rate_limits` WHERE `key` LIKE 'shelf:steam-connect:%' OR `key` LIKE 'shelf:steam-code:%';
