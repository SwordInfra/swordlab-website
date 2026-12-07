-- Existing invitations remain ordinary, single-use invitations.
ALTER TABLE account_invitations ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0 CHECK(is_test IN (0,1));
