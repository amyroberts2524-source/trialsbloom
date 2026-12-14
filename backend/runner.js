const { transaction, sqlDate, isoDate } = require('./db'),
  { publicTrial } = require('./store'),
  { reminderText, nextRetry } = require('./domain');

async function runOnce({ pool, mail, config, now = () => Date.now() }) {
  const leader = await pool.getConnection();

  try {
    const [[lock]] = await leader.query(
      "SELECT GET_LOCK('trialbloom-reminders',0) AS acquired"
    );

    if (!lock.acquired) {
      return;
    }

    await pool.execute(
      'UPDATE worker_state SET last_started_at=?,last_error=NULL WHERE id=1',
      [sqlDate(now())]
    );

    await pool.execute(
      "UPDATE reminder_jobs SET status='skipped',last_error='WINDOW_EXPIRED' WHERE status='pending' AND expires_at<=?",
      [sqlDate(now())]
    );

    const [jobs] = await pool.execute(
      "SELECT id,user_id FROM reminder_jobs WHERE status='pending' AND next_attempt_at<=? ORDER BY due_at LIMIT 20",
      [sqlDate(now())]
    );

    for (const candidate of jobs) {
      // Account row is the shared lock for saves, disabling email, deletion and sending.
      // The network call is bounded to ten seconds. No parallel send can race an account update.
      const sent = await transaction(pool, async c => {
        const [[user]] = await c.execute(
          'SELECT * FROM users WHERE id=? FOR UPDATE',
          [candidate.user_id]
        );

        if (!user) {
          return false;
        }

        const [[job]] = await c.execute(
          'SELECT * FROM reminder_jobs WHERE id=? FOR UPDATE',
          [candidate.id]
        );

        if (!job || job.status !== 'pending') {
          return false;
        }

        const [[t]] = await c.execute(
          'SELECT * FROM trials WHERE id=?',
          [job.trial_id]
        );

        if (
          !user.reminders_enabled ||
          !t ||
          t.status !== 'active' ||
          t.revision !== job.trial_revision
        ) {
          await c.execute(
            "UPDATE reminder_jobs SET status='cancelled' WHERE id=?",
            [job.id]
          );

          return false;
        }

        if (Date.parse(isoDate(job.expires_at)) <= now()) {
          await c.execute(
            "UPDATE reminder_jobs SET status='skipped',last_error='WINDOW_EXPIRED' WHERE id=?",
            [job.id]
          );

          return false;
        }

        const day = new Date(now()).toISOString().slice(0, 10);

        await c.execute(
          'INSERT IGNORE INTO daily_usage(day) VALUES(?)',
          [day]
        );

        const [[usage]] = await c.execute(
          'SELECT * FROM daily_usage WHERE day=? FOR UPDATE',
          [day]
        );

        if (usage.reminders >= config.dailyLimit) {
          await c.execute(
            "UPDATE reminder_jobs SET next_attempt_at=?,last_error='DAILY_LIMIT' WHERE id=?",
            [sqlDate(now() + 3600000), job.id]
          );

          return false;
        }

        const payload = job.payload
          ? typeof job.payload === 'string'
            ? JSON.parse(job.payload)
            : job.payload
          : reminderText(
              publicTrial(t),
              user,
              job.days_before,
              config.origin
            );

        try {
          const result = await mail.send(payload, 'reminder-' + job.id);

          await c.execute(
            'UPDATE reminder_jobs SET status=?,provider_id=?,submitted_at=?,attempts=attempts+1,payload=?,last_error=NULL WHERE id=?',
            [
              result.simulated ? 'simulated' : 'submitted',
              result.id,
              sqlDate(now()),
              JSON.stringify(payload),
              job.id
            ]
          );

          await c.execute(
            'UPDATE daily_usage SET reminders=reminders+1 WHERE day=?',
            [day]
          );

          return true;
        } catch (e) {
          const attempts = job.attempts + 1,
            retryAt = nextRetry(attempts, now()),
            retry =
              e.retryable !== false &&
              attempts < 6 &&
              retryAt < Date.parse(isoDate(job.expires_at));

          await c.execute(
            'UPDATE reminder_jobs SET status=?,attempts=?,next_attempt_at=?,last_error=?,payload=? WHERE id=?',
            [
              retry ? 'pending' : 'failed',
              attempts,
              sqlDate(retryAt),
              (e.code || 'MAIL_NETWORK_ERROR').slice(0, 80),
              JSON.stringify(payload),
              job.id
            ]
          );

          return true;
        }
      });

      if (sent) {
        await new Promise(r => setTimeout(r, 650));
      }
    }

    // Retain no expired sign-in secrets. Reminder history remains user-visible until deletion.
    await pool.execute(
      'DELETE FROM challenges WHERE expires_at<?',
      [sqlDate(now() - 86400000)]
    );

    await pool.execute(
      'DELETE FROM sessions WHERE expires_at<?',
      [sqlDate(now())]
    );

    await pool.execute(
      'DELETE FROM rate_limits WHERE reset_at<?',
      [sqlDate(now() - 86400000)]
    );

    await pool.execute(
      'DELETE FROM daily_usage WHERE day<?',
      [new Date(now() - 31 * 86400000).toISOString().slice(0, 10)]
    );

    await pool.execute(
      'UPDATE worker_state SET last_completed_at=?,last_error=NULL WHERE id=1',
      [sqlDate(now())]
    );
  } catch (e) {
    try {
      await pool.execute(
        'UPDATE worker_state SET last_error=? WHERE id=1',
        [(e.code || 'WORKER_ERROR').slice(0, 80)]
      );
    } catch {}

    throw e;
  } finally {
    try {
      await leader.query("SELECT RELEASE_LOCK('trialbloom-reminders')");
    } finally {
      leader.release();
    }
  }
}

module.exports = { runOnce };