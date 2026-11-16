-- Images belong to their build (builds/<buildId>/snapshots/<id>/...). A snapshot whose image is
-- copied from another snapshot keeps the source here until the copy has been made.
ALTER TABLE snapshots ADD COLUMN copy_from INTEGER;
DROP INDEX snapshots_image;
DROP INDEX snapshots_baseline;
DROP INDEX snapshots_diff;
