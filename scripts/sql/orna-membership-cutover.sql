-- REVIEWED RELEASE ONLY (#225). Never run as part of automatic migrations.
-- Inserting the immutable singleton atomically grandfathers all accounts
-- existing at this instant and stops new legacy trial registrations.
INSERT INTO orna_membership_cutover(id,cutover_at)
VALUES (1,CAST(unixepoch('subsec')*1000 AS INTEGER))
ON CONFLICT(id) DO NOTHING;
