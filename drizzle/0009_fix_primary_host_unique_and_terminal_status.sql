-- Fix the terminal_runs status check to include 'expired', which sweepPresence uses.
ALTER TABLE "terminal_runs" DROP CONSTRAINT IF EXISTS "terminal_runs_status_check";
--> statement-breakpoint
ALTER TABLE "terminal_runs" ADD CONSTRAINT "terminal_runs_status_check" CHECK ("status" IN ('pending','dispatched','running','completed','failed','cancelled','expired'));
--> statement-breakpoint
-- Only active primary hosts occupy the unique slot; revoked primary hosts no longer block promotion.
DROP INDEX IF EXISTS "devices_one_primary_host_per_owner_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX "devices_one_primary_host_per_owner_idx" ON "devices" ("owner_id") WHERE "role" = 'primary_host' AND "status" = 'active';