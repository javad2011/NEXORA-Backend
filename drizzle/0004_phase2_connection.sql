ALTER TABLE "devices" ADD COLUMN "network_type" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "reconnection_attempts" integer DEFAULT 0 NOT NULL;