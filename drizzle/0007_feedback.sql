PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_reports` (
	`id` integer PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`entry_id` text,
	`author_id` integer,
	`state` text NOT NULL,
	`close_reason` text,
	`closed_by` integer,
	`closed_at` text,
	`hidden_by` integer,
	`hidden_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`hidden_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "reports_type_check" CHECK("type" IN ('word', 'site', 'missing', 'idea')),
	CONSTRAINT "reports_state_check" CHECK("state" IN ('waiting', 'open', 'closed')),
	CONSTRAINT "reports_close_reason_check" CHECK("close_reason" IN ('fixed', 'implemented', 'not_needed', 'duplicate', 'unconfirmed', 'withdrawn')),
	CONSTRAINT "reports_closed_check" CHECK(("state" = 'closed') = ("closed_at" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_reports`("id", "type", "title", "body", "entry_id", "author_id", "state", "close_reason", "closed_by", "closed_at", "hidden_by", "hidden_at", "created_at", "updated_at") SELECT "id", "type", "title", "body", "entry_id", "author_id", "state", "close_reason", "closed_by", "closed_at", "hidden_by", "hidden_at", "created_at", "updated_at" FROM `reports`;--> statement-breakpoint
DROP TABLE `reports`;--> statement-breakpoint
ALTER TABLE `__new_reports` RENAME TO `reports`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `reports_state` ON `reports` (`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `reports_entry` ON `reports` (`entry_id`) WHERE "reports"."entry_id" IS NOT NULL;