const { test } = require('node:test'),
  assert = require('node:assert/strict');

const { createApp } = require('./app'),
  { config } = require('./config');

test(
  'HTTP boundary: static allowlist, CSRF, auth gating, sign-in cookie, validation',
  async t => {
    let code, challenge, session;

    const fake = {
      pool: {
        query: async () => []
      },

      rate: async () => {},

      createChallenge: async (id, email, c) => {
        challenge = id;
        code = c;
      },

      invalidateChallenge: async () => {},

      verify: async (id, c, raw) => {
        assert.equal(id, challenge);
        assert.equal(c, code);

        session = raw;

        return {
          id: 'user1',
          email: 'one@example.com',
          revision: 0
        };
      },

      session: async raw =>
        raw && raw === session ? { id: 'user1' } : null,

      snapshot: async user => ({
        trials: [],
        revision: 0
      }),

      logout: async () => {
        session = null;
      }
    };

    const messages = [],
      app = createApp({
        config: config(),
        store: fake,
        mail: {
          send: async m => {
            messages.push(m);
            return { id: 'test' };
          }
        }
      }),
      server = app.listen(0, '127.0.0.1');

    await new Promise(r => server.once('listening', r));

    t.after(() => new Promise(r => server.close(r)));

    const base = 'http://127.0.0.1:' + server.address().port;

    const request = (
      path,
      method = 'GET',
      body,
      cookie,
      origin = 'http://localhost:3000'
    ) =>
      fetch(base + path, {
        method,
        headers: {
          Origin: origin,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });

    assert.equal((await request('/')).status, 200);

    for (const file of [
      '/.env',
      '/backend/schema.sql',
      '/package.json'
    ]) {
      assert.equal((await request(file)).status, 404);
    }

    assert.equal((await request('/api/trials')).status, 401);

    assert.equal(
      (
        await request(
          '/api/auth/request',
          'POST',
          { email: 'one@example.com' },
          null,
          'https://evil.test'
        )
      ).status,
      403
    );

    const r = await request(
        '/api/auth/request',
        'POST',
        { email: 'one@example.com' }
      ),
      data = await r.json();

    assert.equal(r.status, 200);
    assert.equal(data.challengeId, challenge);
    assert.equal(data.code, undefined);
    assert.equal(messages.length, 1);

    const verified = await request(
      '/api/auth/verify',
      'POST',
      {
        challengeId: challenge,
        code,
        timezone: 'UTC'
      }
    );

    assert.equal(verified.status, 200);

    const cookie = verified.headers.get('set-cookie');

    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);

    assert.equal(
      (await request('/api/trials', 'GET', null, cookie)).status,
      200
    );

    assert.equal(
      (
        await request(
          '/api/trials',
          'PUT',
          { trials: [], revision: 'bad' },
          cookie
        )
      ).status,
      400
    );

    assert.equal(
      (await request('/api/auth/logout', 'POST', {}, cookie)).status,
      200
    );

    assert.equal(
      (await request('/api/trials', 'GET', null, cookie)).status,
      401
    );
  }
);