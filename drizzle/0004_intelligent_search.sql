CREATE TABLE `search_index_version` (
	`version` integer PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `search_keys` (
	`entry_id` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	FOREIGN KEY (`entry_id`) REFERENCES `entries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_keys_lookup` ON `search_keys` (`kind`,`key`,`entry_id`);--> statement-breakpoint
CREATE INDEX `search_keys_entry` ON `search_keys` (`entry_id`);--> statement-breakpoint
ALTER TABLE `forms` ADD `normalized` text;--> statement-breakpoint
CREATE INDEX `forms_normalized` ON `forms` (`normalized`) WHERE "forms"."normalized" IS NOT NULL;