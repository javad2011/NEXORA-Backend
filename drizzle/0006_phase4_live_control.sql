ALTER TABLE "devices" ADD COLUMN "sms_sync_status" text DEFAULT 'idle' NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_sync_total" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_synced_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_otp_filtered" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_sync_error" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_sync_started_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_sync_completed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "flashlight_updated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD COLUMN "action" text DEFAULT 'command' NOT NULL;
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD COLUMN "destination" text;
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD COLUMN "bytes_total" bigint;
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD COLUMN "bytes_downloaded" bigint;
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD COLUMN "progress_percent" integer;
