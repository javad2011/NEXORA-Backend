-- Explicit controller-to-execution-device association.
-- A controller device stores the id of the execution device it is paired with.
-- Null means "not explicitly paired" (legacy behavior: any primary_host owned by the same owner).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS paired_executor_id UUID REFERENCES devices(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS devices_paired_executor_idx ON devices(paired_executor_id);