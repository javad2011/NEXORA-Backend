ALTER TABLE "devices" ADD COLUMN "flashlight_on" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "bluetooth_enabled" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "wifi_enabled" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "mobile_data_enabled" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "hotspot_enabled" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "internet_available" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "wifi_signal_dbm" integer;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "cellular_signal_dbm" integer;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "service_running" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "termux_installed" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "termux_api_installed" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "termux_bridge_ready" boolean;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "termux_version" text;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "termux_status" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "permissions" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "installed_apps" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "apps_reported_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_permission" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sms_last_synced_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE "sms_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"device_message_id" text NOT NULL,
	"sender_enc" text NOT NULL,
	"body_enc" text NOT NULL,
	"direction" text DEFAULT 'inbox' NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "sms_messages_device_message_idx" ON "sms_messages" USING btree ("device_id","device_message_id");
--> statement-breakpoint
CREATE INDEX "sms_messages_owner_received_idx" ON "sms_messages" USING btree ("owner_id","received_at");
--> statement-breakpoint
CREATE TABLE "terminal_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"command_id" uuid,
	"command" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"exit_code" integer,
	"stdout" text,
	"stderr" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD CONSTRAINT "terminal_runs_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD CONSTRAINT "terminal_runs_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "terminal_runs_device_created_idx" ON "terminal_runs" USING btree ("device_id","created_at");
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD CONSTRAINT "terminal_runs_status_check" CHECK ("status" IN ('pending','dispatched','running','completed','failed','cancelled'));
--> statement-breakpoint
ALTER TABLE "device_commands" DROP CONSTRAINT "device_commands_type_check";
--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_type_check" CHECK ("type" IN ('request_service_start','request_service_stop','request_connection_recovery','refresh_status','get_sim_info','get_device_state','set_flashlight','get_network_state','open_network_settings','list_apps','check_termux','exec_termux','request_sms_permission','set_sms_sync','sync_sms','request_termux_setup'));
--> statement-breakpoint
ALTER TABLE "device_commands" DROP CONSTRAINT "device_commands_status_check";
--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_status_check" CHECK ("status" IN ('pending','dispatched','running','completed','failed','cancelled'));
