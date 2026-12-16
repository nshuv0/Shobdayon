CREATE TABLE `media_files` (
	`kind` text NOT NULL,
	`file` text NOT NULL,
	`user_id` integer NOT NULL,
	`size` integer NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`kind`, `file`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "media_files_kind_check" CHECK("media_files"."kind" IN ('image', 'audio'))
);
--> statement-breakpoint
CREATE INDEX `media_files_user_created` ON `media_files` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `media_files_file` ON `media_files` (`file`);