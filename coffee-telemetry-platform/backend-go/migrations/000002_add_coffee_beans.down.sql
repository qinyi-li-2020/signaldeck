DROP INDEX IF EXISTS idx_brew_sessions_bean_id;
ALTER TABLE brew_sessions DROP COLUMN IF EXISTS bean_id;
DROP TABLE IF EXISTS coffee_beans;
