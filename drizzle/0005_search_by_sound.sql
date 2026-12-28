CREATE TABLE `search_uses` (
	`word` text PRIMARY KEY NOT NULL,
	`uses` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `search_keys` ADD `sound` text DEFAULT '' NOT NULL;