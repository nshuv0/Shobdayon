CREATE TABLE `content_pages` (
	`key` text PRIMARY KEY NOT NULL,
	`doc` text NOT NULL,
	`n` integer NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "content_pages_doc_check" CHECK(json_valid("content_pages"."doc"))
);
--> statement-breakpoint
CREATE TABLE `content_proposals` (
	`id` integer PRIMARY KEY NOT NULL,
	`page` text NOT NULL,
	`base_n` integer NOT NULL,
	`doc` text NOT NULL,
	`summary` text NOT NULL,
	`author_id` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`reviewer_id` integer,
	`reviewed_at` text,
	`review_note` text,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "content_proposals_doc_check" CHECK(json_valid("content_proposals"."doc")),
	CONSTRAINT "content_proposals_status_check" CHECK("content_proposals"."status" IN ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
CREATE INDEX `content_proposals_status` ON `content_proposals` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `content_proposals_author` ON `content_proposals` (`author_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_proposals_one_pending` ON `content_proposals` (`author_id`,`page`) WHERE "content_proposals"."status" = 'pending';--> statement-breakpoint
CREATE TABLE `content_versions` (
	`page` text NOT NULL,
	`n` integer NOT NULL,
	`doc` text NOT NULL,
	`at` text NOT NULL,
	`author_id` integer,
	`reviewer_id` integer,
	`kind` text NOT NULL,
	`reason` text,
	`proposal_id` integer,
	PRIMARY KEY(`page`, `n`),
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "content_versions_n_check" CHECK("content_versions"."n" >= 1),
	CONSTRAINT "content_versions_doc_check" CHECK(json_valid("content_versions"."doc")),
	CONSTRAINT "content_versions_kind_check" CHECK("content_versions"."kind" IN ('edit', 'proposal', 'revert'))
);
--> statement-breakpoint
CREATE INDEX `content_versions_author` ON `content_versions` (`author_id`) WHERE "content_versions"."author_id" IS NOT NULL;