-- 001: session guards
-- Backstop against double-booking races: at most one live
-- (not finished/cancelled) session per bed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_live_per_bed
ON sessions(bed_id)
WHERE status IN ('payment_pending', 'waiting', 'active');
