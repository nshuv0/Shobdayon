CREATE TABLE `list_terms` (
	`kind` text NOT NULL,
	`code` text NOT NULL,
	`name_bn` text NOT NULL,
	`name_en` text NOT NULL,
	`retired` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` integer,
	PRIMARY KEY(`kind`, `code`),
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "list_terms_kind_check" CHECK("list_terms"."kind" IN ('label', 'region'))
);
