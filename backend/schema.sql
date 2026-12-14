CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  timezone VARCHAR(80) NOT NULL DEFAULT 'UTC',
  reminders_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS challenges (
  id CHAR(64) PRIMARY KEY,
  email VARCHAR(254) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3) NULL,

  INDEX (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  expires_at DATETIME(3) NOT NULL,

  FOREIGN KEY (user_id)
    REFERENCES users(id)
    ON DELETE CASCADE,

  INDEX (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS trials (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  name VARCHAR(80) NOT NULL,
  deadline DATETIME(3) NOT NULL,
  price DECIMAL(12, 2) NOT NULL,
  currency CHAR(3) NOT NULL,
  frequency VARCHAR(10) NOT NULL,
  provider VARCHAR(10) NOT NULL,
  url VARCHAR(2048) NOT NULL DEFAULT '',
  status VARCHAR(12) NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,

  FOREIGN KEY (user_id)
    REFERENCES users(id)
    ON DELETE CASCADE,

  INDEX (user_id, deadline)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS reminder_jobs (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  trial_id CHAR(36) NOT NULL,
  trial_revision INT UNSIGNED NOT NULL,
  days_before TINYINT UNSIGNED NOT NULL,
  due_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  next_attempt_at DATETIME(3) NOT NULL,
  status VARCHAR(16) NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  provider_id VARCHAR(100) NULL,
  last_error VARCHAR(80) NULL,
  submitted_at DATETIME(3) NULL,
  payload JSON NULL,

  FOREIGN KEY (user_id)
    REFERENCES users(id)
    ON DELETE CASCADE,

  FOREIGN KEY (trial_id)
    REFERENCES trials(id)
    ON DELETE CASCADE,

  UNIQUE (trial_id, trial_revision, days_before),
  INDEX (status, next_attempt_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket CHAR(64) PRIMARY KEY,
  hits INT UNSIGNED NOT NULL DEFAULT 0,
  reset_at DATETIME(3) NOT NULL,

  INDEX (reset_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS worker_state (
  id TINYINT PRIMARY KEY,
  last_started_at DATETIME(3) NULL,
  last_completed_at DATETIME(3) NULL,
  last_error VARCHAR(80) NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO worker_state (id) VALUES (1);

CREATE TABLE IF NOT EXISTS daily_usage (
  day DATE PRIMARY KEY,
  reminders INT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS google_connections (
  user_id CHAR(36) PRIMARY KEY,
  google_sub VARCHAR(255) NOT NULL,
  google_email VARCHAR(254) NOT NULL,
  refresh_box TEXT NULL,
  calendar_id VARCHAR(255) NULL,

  FOREIGN KEY (user_id)
    REFERENCES users(id)
    ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS google_oauth_states (
  state_hash CHAR(64) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  expires_at DATETIME(3) NOT NULL,

  FOREIGN KEY (user_id)
    REFERENCES users(id)
    ON DELETE CASCADE,

  INDEX (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS google_events (
  user_id CHAR(36) NOT NULL,
  trial_id CHAR(36) NOT NULL,
  event_id VARCHAR(255) NOT NULL,
  trial_name VARCHAR(80) NOT NULL,
  event_url TEXT NULL,

  PRIMARY KEY (user_id, trial_id),

  FOREIGN KEY (user_id)
    REFERENCES google_connections(user_id)
    ON DELETE CASCADE
) ENGINE=InnoDB;