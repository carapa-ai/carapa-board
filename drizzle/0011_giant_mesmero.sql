ALTER TABLE "notification_payloads" ADD COLUMN "push_deferred_until" text;--> statement-breakpoint
ALTER TABLE "notification_payloads" ADD COLUMN "push_group_folder" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "quiet_hours" jsonb;--> statement-breakpoint
CREATE INDEX "idx_notif_payloads_push_deferred" ON "notification_payloads" USING btree ("push_deferred_until") WHERE "notification_payloads"."push_deferred_until" is not null;