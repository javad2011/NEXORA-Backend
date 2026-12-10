ALTER TABLE "devices" ADD COLUMN "manufacturer" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "model" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "os_version" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "app_version" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "battery_level" integer;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "charging" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "network_available" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "ping_ms" integer;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "presence" text DEFAULT 'offline' NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_battery_level_check" CHECK ("battery_level" IS NULL OR ("battery_level" >= 0 AND "battery_level" <= 100));
--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_ping_ms_check" CHECK ("ping_ms" IS NULL OR "ping_ms" >= 0);
--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_presence_check" CHECK ("presence" IN ('online', 'offline'));
--> statement-breakpoint
CREATE TABLE "device_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"type" text NOT NULL,
	"message" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "device_events_owner_created_idx" ON "device_events" USING btree ("owner_id","created_at");
--> statement-breakpoint
CREATE INDEX "device_events_device_created_idx" ON "device_events" USING btree ("device_id","created_at");
