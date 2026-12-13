-- Read-only preflight. Execute after all required migrations and immediately
-- before the reviewed release. Outputs aggregate counts, never user data.
SELECT
 (SELECT COUNT(*) FROM orna_membership_cutover) AS cutover_markers,
 (SELECT COUNT(*) FROM user) AS accounts,
 (SELECT COUNT(*) FROM user WHERE emailVerified=0) AS unverified_accounts,
 (SELECT COUNT(*) FROM orna_memberships) AS memberships,
 (SELECT COUNT(*) FROM orna_trials) AS trials,
 (SELECT COUNT(*) FROM orna_trial_registrations) AS legacy_trial_registrations,
 (SELECT COUNT(*) FROM orna_subscriptions) AS subscriptions,
 (SELECT COUNT(*) FROM account_waitlist a WHERE NOT EXISTS(
   SELECT 1 FROM orna_waitlist w WHERE w.id=a.id AND w.email=a.email
 )) AS uncopied_legacy_applications,
 (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN(
   'orna_membership_cutover_backfill','orna_membership_cutover_immutable_update',
   'orna_membership_cutover_immutable_delete','orna_membership_immutable',
   'orna_membership_activation_guard','orna_membership_activation_trial',
   'orna_membership_consume_waitlist','orna_trial_registration_insert',
   'orna_trial_registration_verify'
 )) AS membership_trigger_count,
 (SELECT COUNT(*) FROM orna_export_state) AS export_state_rows;
