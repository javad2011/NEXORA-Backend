ALTER TABLE "devices" ADD COLUMN "role" text NOT NULL DEFAULT 'managed_device';
--> statement-breakpoint
CREATE UNIQUE INDEX "devices_one_primary_host_per_owner_idx" ON "devices" ("owner_id") WHERE "role" = 'primary_host';
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "role_updated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "role_updated_by" text;