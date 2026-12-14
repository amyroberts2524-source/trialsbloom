const { transaction, sqlDate, isoDate } = require('./db');
const { Problem, hash, uuid, plan } = require('./domain');

function publicTrial(trial) {
  return {
    id: trial.id,
    name: trial.name,
    deadline: isoDate(trial.deadline),
    price: Number(trial.price),
    currency: trial.currency,
    frequency: trial.frequency,
    provider: trial.provider,
    url: trial.url,
    status: trial.status,
  };
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    timezone: user.timezone,
    remindersEnabled: Boolean(user.reminders_enabled),
    revision: user.revision,
  };
}

function store(pool) {
  async function schedule(db, user, trial, revision, now) {
    const jobs = plan(trial.deadline, now);

    for (const job of jobs) {
      const status =
        user.reminders_enabled && trial.status === 'active'
          ? job.status
          : 'cancelled';

      await db.execute(
        `INSERT INTO reminder_jobs (
          id,
          user_id,
          trial_id,
          trial_revision,
          days_before,
          due_at,
          expires_at,
          next_attempt_at,
          status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuid(),
          user.id,
          trial.id,
          revision,
          job.days,
          sqlDate(job.due),
          sqlDate(job.expires),
          sqlDate(job.due),
          status,
        ]
      );
    }
  }

  async function rate(key, max, windowMs) {
    return transaction(pool, async db => {
      const bucket = hash(key);
      const now = Date.now();

      await db.execute(
        `INSERT IGNORE INTO rate_limits (
          bucket, hits, reset_at
        ) VALUES (?, 0, ?)`,
        [bucket, sqlDate(now + windowMs)]
      );

      const [[record]] = await db.execute(
        'SELECT * FROM rate_limits WHERE bucket = ? FOR UPDATE',
        [bucket]
      );

      const expired = Date.parse(isoDate(record.reset_at)) <= now;
      const hits = expired ? 1 : record.hits + 1;

      if (!expired && hits > max) {
        throw new Problem(
          429,
          'Too many requests. Please try again later.'
        );
      }

      await db.execute(
        `UPDATE rate_limits
         SET hits = ?, reset_at = ?
         WHERE bucket = ?`,
        [
          hits,
          expired ? sqlDate(now + windowMs) : record.reset_at,
          bucket,
        ]
      );
    });
  }

  return {
    pool,
    rate,

    async createChallenge(id, email, code) {
      await pool.execute(
        `INSERT INTO challenges (
          id, email, code_hash, expires_at
        ) VALUES (?, ?, ?, ?)`,
        [
          id,
          email,
          hash(id + ':' + code),
          sqlDate(Date.now() + 600000),
        ]
      );
    },

    async invalidateChallenge(id) {
      await pool.execute(
        'DELETE FROM challenges WHERE id = ?',
        [id]
      );
    },

    async verify(id, code, sessionToken, timezone) {
      const result = await transaction(pool, async db => {
        const [[challenge]] = await db.execute(
          'SELECT * FROM challenges WHERE id = ? FOR UPDATE',
          [id]
        );

        if (
          !challenge ||
          challenge.used_at ||
          challenge.attempts >= 5 ||
          Date.parse(isoDate(challenge.expires_at)) <= Date.now()
        ) {
          return null;
        }

        await db.execute(
          'UPDATE challenges SET attempts = attempts + 1 WHERE id = ?',
          [id]
        );

        if (challenge.code_hash !== hash(id + ':' + code)) {
          return null;
        }

        await db.execute(
          'UPDATE challenges SET used_at = ? WHERE id = ?',
          [sqlDate(Date.now()), id]
        );

        await db.execute(
          `INSERT IGNORE INTO users (
            id, email, timezone, created_at
          ) VALUES (?, ?, ?, ?)`,
          [
            uuid(),
            challenge.email,
            timezone,
            sqlDate(Date.now()),
          ]
        );

        const [[user]] = await db.execute(
          'SELECT * FROM users WHERE email = ? FOR UPDATE',
          [challenge.email]
        );

        await db.execute(
          `INSERT INTO sessions (
            token_hash, user_id, expires_at
          ) VALUES (?, ?, ?)`,
          [
            hash(sessionToken),
            user.id,
            sqlDate(Date.now() + 30 * 86400000),
          ]
        );

        return publicUser(user);
      });

      if (!result) {
        throw new Problem(
          400,
          'Invalid or expired code. Request a new code if needed.'
        );
      }

      return result;
    },

    async session(raw) {
      if (!raw) return null;

      const [[user]] = await pool.execute(
        `SELECT u.*
         FROM users u
         JOIN sessions s ON s.user_id = u.id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
        [hash(raw), sqlDate(Date.now())]
      );

      return user ? publicUser(user) : null;
    },

    async logout(raw) {
      if (!raw) return;

      await pool.execute(
        'DELETE FROM sessions WHERE token_hash = ?',
        [hash(raw)]
      );
    },

    async list(user) {
      const [rows] = await pool.execute(
        'SELECT * FROM trials WHERE user_id = ? ORDER BY deadline',
        [user.id]
      );

      return rows.map(publicTrial);
    },

    async snapshot(user) {
      return transaction(pool, async db => {
        const [[account]] = await db.execute(
          'SELECT * FROM users WHERE id = ? FOR SHARE',
          [user.id]
        );

        if (!account) {
          throw new Problem(401, 'Sign in again.');
        }

        const [rows] = await db.execute(
          'SELECT * FROM trials WHERE user_id = ? ORDER BY deadline',
          [user.id]
        );

        return {
          trials: rows.map(publicTrial),
          revision: account.revision,
        };
      });
    },

    async saveTrials(user, items, expected) {
      return transaction(pool, async db => {
        const [[account]] = await db.execute(
          'SELECT * FROM users WHERE id = ? FOR UPDATE',
          [user.id]
        );

        if (!account) {
          throw new Problem(401, 'Sign in again.');
        }

        if (expected !== account.revision) {
          throw new Problem(
            409,
            'Your trials changed in another tab. Reload the page before editing.'
          );
        }

        const [oldTrials] = await db.execute(
          'SELECT * FROM trials WHERE user_id = ?',
          [user.id]
        );

        const incoming = new Map(
          items.map(trial => [trial.id, trial])
        );

        // Delete trials removed from the incoming list.
        for (const oldTrial of oldTrials) {
          if (!incoming.has(oldTrial.id)) {
            await db.execute(
              'DELETE FROM trials WHERE id = ? AND user_id = ?',
              [oldTrial.id, user.id]
            );
          }
        }

        // Create new trials or update existing ones.
        for (const trial of items) {
          const previous = oldTrials.find(
            oldTrial => oldTrial.id === trial.id
          );

          if (
            previous &&
            JSON.stringify(publicTrial(previous)) ===
              JSON.stringify(trial)
          ) {
            continue;
          }

          const revision = (previous?.revision || 0) + 1;

          if (previous) {
            await db.execute(
              `UPDATE trials
               SET name = ?,
                   deadline = ?,
                   price = ?,
                   currency = ?,
                   frequency = ?,
                   provider = ?,
                   url = ?,
                   status = ?,
                   revision = ?
               WHERE id = ? AND user_id = ?`,
              [
                trial.name,
                sqlDate(trial.deadline),
                trial.price,
                trial.currency,
                trial.frequency,
                trial.provider,
                trial.url,
                trial.status,
                revision,
                trial.id,
                user.id,
              ]
            );

            await db.execute(
              `UPDATE reminder_jobs
               SET status = 'cancelled'
               WHERE trial_id = ? AND status = 'pending'`,
              [trial.id]
            );
          } else {
            await db.execute(
              `INSERT INTO trials (
                id,
                user_id,
                name,
                deadline,
                price,
                currency,
                frequency,
                provider,
                url,
                status,
                revision
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                trial.id,
                user.id,
                trial.name,
                sqlDate(trial.deadline),
                trial.price,
                trial.currency,
                trial.frequency,
                trial.provider,
                trial.url,
                trial.status,
                revision,
              ]
            );
          }

          await schedule(
            db,
            account,
            trial,
            revision,
            Date.now()
          );
        }

        await db.execute(
          'UPDATE users SET revision = revision + 1 WHERE id = ?',
          [user.id]
        );

        return {
          trials: items,
          revision: account.revision + 1,
        };
      });
    },

    async settings(user, enabled, timezone) {
      return transaction(pool, async db => {
        const [[account]] = await db.execute(
          'SELECT * FROM users WHERE id = ? FOR UPDATE',
          [user.id]
        );

        if (!account) {
          throw new Problem(401, 'Sign in again.');
        }

        await db.execute(
          `UPDATE users
           SET reminders_enabled = ?,
               timezone = ?,
               revision = revision + 1
           WHERE id = ?`,
          [enabled, timezone, user.id]
        );

        const preferencesChanged =
          Boolean(account.reminders_enabled) !== enabled ||
          account.timezone !== timezone;

        if (preferencesChanged) {
          await db.execute(
            `UPDATE reminder_jobs
             SET status = 'cancelled'
             WHERE user_id = ? AND status = 'pending'`,
            [user.id]
          );

          const [activeTrials] = await db.execute(
            `SELECT * FROM trials
             WHERE user_id = ? AND status = 'active'`,
            [user.id]
          );

          for (const trial of activeTrials) {
            const revision = trial.revision + 1;

            await db.execute(
              'UPDATE trials SET revision = ? WHERE id = ?',
              [revision, trial.id]
            );

            await schedule(
              db,
              {
                ...account,
                reminders_enabled: enabled,
              },
              publicTrial(trial),
              revision,
              Date.now()
            );
          }
        }

        return publicUser({
          ...account,
          reminders_enabled: enabled,
          timezone,
          revision: account.revision + 1,
        });
      });
    },

    async removeUser(user) {
      await transaction(pool, async db => {
        const [[account]] = await db.execute(
          'SELECT id, email FROM users WHERE id = ? FOR UPDATE',
          [user.id]
        );

        if (!account) return;

        await db.execute(
          'DELETE FROM challenges WHERE email = ?',
          [account.email]
        );

        await db.execute(
          'DELETE FROM users WHERE id = ?',
          [account.id]
        );
      });
    },

    async jobs(user) {
      const [rows] = await pool.execute(
        `SELECT
           j.id,
           t.name,
           j.days_before,
           j.due_at,
           j.status,
           j.attempts,
           j.last_error,
           j.submitted_at
         FROM reminder_jobs j
         JOIN trials t ON t.id = j.trial_id
         WHERE j.user_id = ?
         ORDER BY j.due_at DESC
         LIMIT 100`,
        [user.id]
      );

      return rows.map(row => ({
        ...row,
        due_at: isoDate(row.due_at),
        submitted_at: row.submitted_at
          ? isoDate(row.submitted_at)
          : null,
      }));
    },

    async workerStatus() {
      const [[state]] = await pool.query(
        'SELECT * FROM worker_state WHERE id = 1'
      );

      const lastCompletedAt = state?.last_completed_at
        ? isoDate(state.last_completed_at)
        : null;

      return {
        lastCompletedAt,
        healthy: Boolean(
          lastCompletedAt &&
          !state.last_error &&
          Date.now() - Date.parse(lastCompletedAt) < 180000
        ),
      };
    },
  };
}

module.exports = {
  store,
  publicTrial,
};