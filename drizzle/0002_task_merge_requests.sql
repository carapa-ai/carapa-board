CREATE TABLE "task_merge_requests" (
	"task_id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"repository" text NOT NULL,
	"remote" text NOT NULL,
	"mr_number" integer NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"comment_cursor" jsonb,
	"rework_rounds" integer DEFAULT 0 NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_merge_requests" ADD CONSTRAINT "task_merge_requests_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;