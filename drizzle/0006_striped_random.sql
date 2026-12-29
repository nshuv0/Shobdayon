CREATE TABLE `report_replies` (
	`id` integer PRIMARY KEY NOT NULL,
	`report_id` integer NOT NULL,
	`author_id` integer NOT NULL,
	`at` text NOT NULL,
	`body` text NOT NULL,
	`hidden_by` integer,
	`hidden_at` text,
	FOREIGN KEY (`report_id`) REFERENCES `reports`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`hidden_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `report_replies_report` ON `report_replies` (`report_id`);--> statement-breakpoint
CREATE TABLE `reports` (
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
	CONSTRAINT "reports_type_check" CHECK("reports"."type" IN ('word', 'site', 'idea')),
	CONSTRAINT "reports_state_check" CHECK("reports"."state" IN ('waiting', 'open', 'closed')),
	CONSTRAINT "reports_close_reason_check" CHECK("reports"."close_reason" IN ('fixed', 'not_needed', 'duplicate', 'withdrawn')),
	CONSTRAINT "reports_closed_check" CHECK(("reports"."state" = 'closed') = ("reports"."closed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `reports_state` ON `reports` (`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `reports_entry` ON `reports` (`entry_id`) WHERE "reports"."entry_id" IS NOT NULL;