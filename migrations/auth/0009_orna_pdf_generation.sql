-- Upload identity changes on deletion/recreation or title change, not on
-- reading status, category or other metadata edits.
ALTER TABLE orna_library ADD COLUMN pdf_generation TEXT NOT NULL DEFAULT '';
UPDATE orna_library SET pdf_generation=mutation_id;
