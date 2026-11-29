DROP INDEX IF EXISTS idx_brew_sessions_bag_id;
ALTER TABLE brew_sessions DROP COLUMN IF EXISTS bag_id;
DROP INDEX IF EXISTS idx_coffee_bean_bags_status;
DROP INDEX IF EXISTS idx_coffee_bean_bags_bean_id;
DROP TABLE IF EXISTS coffee_bean_bags;
