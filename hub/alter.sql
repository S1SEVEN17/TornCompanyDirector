-- Columns ADDED after the first deploy. Each line is run on its own by the deploy, and a line that fails because
-- the column already exists is ignored - so this file can be applied any number of times. Add new lines at the end;
-- never remove or edit one.
ALTER TABLE company_day ADD COLUMN source TEXT;
ALTER TABLE users ADD COLUMN pull_err TEXT;
ALTER TABLE users ADD COLUMN pull_err_at INTEGER;
ALTER TABLE users ADD COLUMN last_import TEXT;
ALTER TABLE users ADD COLUMN last_check INTEGER;
ALTER TABLE company_day ADD COLUMN staff TEXT;
ALTER TABLE company_day ADD COLUMN staff_at INTEGER;
ALTER TABLE company_day ADD COLUMN trains_left INTEGER;
ALTER TABLE company_day ADD COLUMN summary TEXT;
ALTER TABLE field_day ADD COLUMN director_id INTEGER;
ALTER TABLE field_day ADD COLUMN created_at INTEGER;
ALTER TABLE field_day ADD COLUMN applications_allowed INTEGER;
ALTER TABLE recruit_pool ADD COLUMN job TEXT;
ALTER TABLE recruit_pool ADD COLUMN tp INTEGER;
ALTER TABLE recruit_pool ADD COLUMN act_mask INTEGER;
ALTER TABLE recruit_pool ADD COLUMN act_day TEXT;
