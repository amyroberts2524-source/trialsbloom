const { test } = require('node:test'),
  assert = require('node:assert/strict');

const { config } = require('../backend/config'),
  { poolFor, sqlDate } = require('../backend/db'),
  { migrate } = require('../backend/migrate'),
  { store } = require('../backend/store'),
  { token, uuid, validateTrial } = require('../backend/domain'),
  { runOnce } = require('../backend/runner');

test(
  'MySQL: one-use codes, ownership, revisions, queue retry and stopping reminders',
  { skip: !process.env.TEST_DB_NAME },
  async t => {
    if (!process.env.TEST_DB_NAME.endsWith('_test')) {
      throw Error(
        'TEST_DB_NAME must end in _test. Never use your production database.'
      );
    }

    const c = config({
        ...process.env,
        DB_NAME: process.env.TEST_DB_NAME
      }),
      pool = poolFor(c),
      s = store(pool),
      ids = [];

    t.after(async () => {
      for (const id of ids) {
        await pool.execute(
          'DELETE FROM challenges WHERE email=?',
          [id.email]
        );

        await pool.execute(
          'DELETE FROM users WHERE id=?',
          [id.id]
        );
      }

      await pool.end();
    });

    await migrate(pool);

    async function account() {
      const email = uuid() + '@example.invalid',
        id = token(),
        session = token();

      await s.createChallenge(id, email, '123456');

      await assert.rejects(() =>
        s.verify(id, '000000', session, 'UTC')
      );

      const user = await s.verify(id, '123456', session, 'UTC');

      ids.push(user);

      await assert.rejects(() =>
        s.verify(id, '123456', token(), 'UTC')
      );

      assert.equal((await s.session(session)).id, user.id);

      return user;
    }

    let a = await account(),
      b = await account();

    a = await s.settings(a, true, 'UTC');

    const trial = validateTrial({
      id: uuid(),
      name: 'Integration trial',
      deadline: new Date(Date.now() + 3 * 86400000).toISOString(),
      price: 10,
      currency: 'USD',
      frequency: 'monthly',
      provider: 'direct',
      url: 'https://example.com/billing',
      status: 'active'
    });

    const saved = await s.saveTrials(a, [trial], a.revision);

    assert.equal(saved.trials.length, 1);
    assert.equal((await s.snapshot(b)).trials.length, 0);

    await assert.rejects(
      () => s.saveTrials(a, [], a.revision),
      e => e.status === 409
    );

    await assert.rejects(() =>
      s.saveTrials(b, [trial], b.revision)
    );

    assert.equal((await s.snapshot(a)).trials.length, 1);

    const [jobs] = await pool.execute(
      "SELECT * FROM reminder_jobs WHERE user_id=? AND status='pending'",
      [a.id]
    );

    assert.equal(jobs.length, 2);

    // Make only this test's two-day job due now; never use actual email.
    await pool.execute(
      'UPDATE reminder_jobs SET due_at=?,next_attempt_at=?,expires_at=? WHERE id=?',
      [
        sqlDate(Date.now() - 1000),
        sqlDate(Date.now() - 1000),
        sqlDate(Date.now() + 3600000),
        jobs.find(j => j.days_before === 2).id
      ]
    );

    let attempts = 0,
      keys = [];

    const mail = {
      send: async (payload, key) => {
        if (payload.to !== a.email) {
          throw Object.assign(Error('Test isolation'), {
            retryable: false
          });
        }

        keys.push(key);
        attempts++;

        if (attempts === 1) {
          throw Object.assign(Error('Temporary'), {
            retryable: true
          });
        }

        return {
          id: 'integration-receipt',
          simulated: true
        };
      }
    };

    await runOnce({
      pool,
      mail,
      config: { ...c, dailyLimit: 100000 }
    });

    assert.equal(attempts, 1);

    await pool.execute(
      'UPDATE reminder_jobs SET next_attempt_at=? WHERE user_id=? AND attempts=1',
      [sqlDate(Date.now() - 1), a.id]
    );

    await runOnce({
      pool,
      mail,
      config: { ...c, dailyLimit: 100000 }
    });

    assert.equal(attempts, 2);
    assert.equal(keys[0], keys[1]);

    const [[sent]] = await pool.execute(
      'SELECT status FROM reminder_jobs WHERE id=?',
      [jobs.find(j => j.days_before === 2).id]
    );

    assert.equal(sent.status, 'simulated');

    await s.settings(a, false, 'UTC');

    const [[pending]] = await pool.execute(
      "SELECT COUNT(*) AS n FROM reminder_jobs WHERE user_id=? AND status='pending'",
      [a.id]
    );

    assert.equal(pending.n, 0);

    await s.removeUser(a);

    assert.equal(await s.session(token()), null);

    const [[remaining]] = await pool.execute(
      'SELECT COUNT(*) AS n FROM trials WHERE user_id=?',
      [a.id]
    );

    assert.equal(remaining.n, 0);
  }
);