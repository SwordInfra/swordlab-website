# Orna global Reading Activity

Part of SwordInfra/Orna#309, #305. Reading Activity is available to every signed-in Orna account, including Free, Plus and Pro. No guest activity is collected or displayed. Automatic synchronization is independent of subscription, Cloud Sync settings and PDF storage provider.

Migration `0050_orna_reading_activity.sql` adds one four-field summary table keyed by (user_id, period), containing read_seconds and active_days, and a separate two-field mutation receipt table keyed by (user_id, mutation_id). There are no persisted device IDs, document IDs, open counts, individual reading sessions or page counts.

`POST /api/orna/v1/reading-activity/sync` uses existing extension authentication and the cloud-clear fence only (no paid entitlement or cloud mode checks). The body is either `{date}` (local ISO calendar date), or `{date, mutation_id, reset_version, deltas:[{date,seconds}]}` with a stable UUID and at most 31 distinct positive daily deltas. The server returns `{reset_version,summaries:[{period,read_seconds,active_days}],ack?}`. A snapshot includes the selected year's daily and monthly aggregates, selected ISO week and its cross-year days, calendar year and ALL, not an event log. Missing rows mean zero. The selected date is the user's local date, not the server's timezone.

The D1 batch transaction inserts the mutation receipt, updates each day's week/month/year/ALL aggregates before updating the daily row, advances the existing export revision, and returns the snapshot. The first nonzero date adds one active day; subsequent contributions increase time only. Duplicate receipt conflict rolls back the batch and returns the current snapshot if the receipt exists. All writes are reset-version and clearing-fenced inside the transaction. Receipts persist until account/cloud clear (or account deletion), so a late retry cannot double count.

Cloud clear temporarily fences activity sync and erases reading summaries and receipts in bounded batches. A reset-version mismatch rejects an old in-flight contribution after clear. Export includes daily activity in its own `reading_activity` section; summary periods are derived from inclusive daily values, and receipts are not exported. Activity automatically resumes after clear, even if ordinary Cloud Sync is Off; downgrade does not affect activity synchronization. Account deletion cascades both tables.

Apply the additive D1 migration before deploying the API; then release the matching extension after both PRs pass CI. No production migration or release is performed by this PR itself.
