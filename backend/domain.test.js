const { test } = require('node:test'),
  assert = require('node:assert/strict');

const {
  validateTrial,
  plan,
  timezone,
  reminderText,
  nextRetry
} = require('./domain');

const { config } = require('./config'),
  { mailer } = require('./mail');

const sample = {
  id: '11111111-1111-4111-8111-111111111111',
  name: ' Trial ',
  deadline: '2026-12-01T10:00:00Z',
  price: 9.99,
  currency: 'USD',
  frequency: 'monthly',
  provider: 'direct',
  url: 'https://example.com/account',
  status: 'active'
};

test('trial validation rejects unsafe URLs, unsupported options and fractional cents', () => {
  assert.equal(validateTrial(sample).name, 'Trial');

  for (const patch of [
    { url: 'javascript:alert(1)' },
    { currency: 'BAD' },
    { price: 1.001 },
    { price: -1 },
    { deadline: 'no' },
    { name: ' ' },
    { status: 'confirmed' }
  ]) {
    assert.throws(() => validateTrial({ ...sample, ...patch }));
  }
});

test('two schedules are exactly 48 and 24 hours before; late insertion skips elapsed slots', () => {
  const end = Date.parse(sample.deadline),
    p = plan(sample.deadline, end - 36 * 3600000);

  assert.equal(p[0].due, end - 48 * 3600000);
  assert.equal(p[0].status, 'skipped');
  assert.equal(p[1].status, 'pending');
  assert.equal(p[1].expires, p[1].due + 6 * 3600000);
});

test('timezone validation rejects invented zones', () => {
  assert.equal(timezone('Africa/Windhoek'), 'Africa/Windhoek');
  assert.throws(() => timezone('MadeUp/Place'));
});

test('reminder uses user timezone, price and honest cancellation wording', () => {
  const text = reminderText(
    sample,
    {
      email: 'test@example.com',
      timezone: 'Africa/Windhoek'
    },
    2,
    'https://example.com'
  ).text;

  assert.match(text, /12:00/);
  assert.match(text, /USD 9.99/);
  assert.match(text, /does not cancel/);
  assert.match(text, /#account/);
});

test('retry delay grows but is bounded', () => {
  assert.equal(nextRetry(1, 0), 120000);
  assert.equal(nextRetry(20, 0), 3600000);
});

test('production cannot silently use test email or insecure origin', () => {
  assert.throws(() => config({ NODE_ENV: 'production' }));
  assert.throws(() => config({ APP_ORIGIN: 'http://localhost:3000/' }));
  assert.throws(() => config({ MAIL_MODE: 'resend' }));
});

test('Resend request uses stable idempotency key and does not claim delivery', async () => {
  let request;

  const send = mailer(
    {
      mode: 'resend',
      apiKey: 'fake-test-key',
      from: 'test@example.com'
    },
    async (url, args) => {
      request = { url, ...args };

      return {
        ok: true,
        json: async () => ({ id: 'receipt-1' })
      };
    }
  );

  const result = await send.send(
    {
      to: 'test@example.com',
      subject: 'test',
      text: 'test'
    },
    'job-1'
  );

  assert.equal(request.headers['Idempotency-Key'], 'job-1');
  assert.equal(result.simulated, false);
  assert.equal(result.id, 'receipt-1');
  assert.deepEqual(JSON.parse(request.body).to, ['test@example.com']);
});

test('permanent email errors stop retrying; provider throttling retries', async () => {
  for (const status of [422, 429, 500]) {
    const send = mailer(
      { mode: 'resend' },
      async () => ({ ok: false, status })
    );

    await assert.rejects(
      () => send.send({}, 'id'),
      e => e.retryable === (status !== 422)
    );
  }
});