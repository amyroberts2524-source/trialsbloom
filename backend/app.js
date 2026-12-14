const { installGoogleCalendar } = require('./google-calendar');

const express = require('express'),
  path = require('node:path'),
  crypto = require('node:crypto');

const {
  Problem,
  token,
  emailAddress,
  timezone,
  validateTrial
} = require('./domain');

function createApp({ config, store, mail }) {
  const app = express();

  app.disable('x-powered-by');

  if (config.proxy) {
    app.set('trust proxy', config.proxy);
  }

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    });

    if (config.production) {
      res.set('Strict-Transport-Security', 'max-age=31536000');
    }

    next();
  });

  app.use('/api', express.json({
    limit: '256kb',
    strict: true
  }));

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('origin') !== config.origin) {
        return next(new Problem(403, 'Request origin is not allowed.'));
      }

      if (!req.is('application/json')) {
        return next(new Problem(415, 'Send application/json.'));
      }
    }

    next();
  });

  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.production,
    path: '/',
    maxAge: 30 * 86400000
  };

  function cookie(req) {
    return req.headers.cookie
      ?.split(';')
      .map(v => v.trim())
      .find(v => v.startsWith('tb_session='))
      ?.slice(11) || '';
  }

  const auth = async (req, res, next) => {
    req.user = await store.session(cookie(req));

    if (!req.user) {
      throw new Problem(401, 'Sign in to access your account.');
    }

    next();
  };

  installGoogleCalendar(app, {
    config,
    store,
    auth,
  });

  app.get('/api/health', async (req, res) => {
    await store.pool.query('SELECT 1');
    res.json({ ok: true });
  });

  app.get('/api/session', async (req, res) => {
    res.json({
      user: await store.session(cookie(req)),
      mailMode: config.mode
    });
  });

  app.post('/api/auth/request', async (req, res) => {
    const email = emailAddress(req.body.email);

    await store.rate('auth-ip:' + req.ip, 20, 3600000);
    await store.rate('auth-email:' + email, 5, 3600000);

    const id = token(),
      code = String(crypto.randomInt(100000, 1000000));

    await store.createChallenge(id, email, code);

    try {
      await mail.send(
        {
          to: email,
          subject: 'Your TrialBloom sign-in code',
          text:
            'Your TrialBloom sign-in code is ' + code +
            '.\n\nIt expires in 10 minutes and can be used once. Do not share this code. ' +
            'If you did not request it, ignore this email.\n\n' +
            'Signing in does not enable reminder emails; choose that separately in your account.'
        },
        'auth-' + id
      );
    } catch (e) {
      await store.invalidateChallenge(id);

      throw new Problem(503, 'Could not send your code. Try again later.');
    }

    res.json({
      challengeId: id,
      mailMode: config.mode
    });
  });

  app.post('/api/auth/verify', async (req, res) => {
    await store.rate('verify-ip:' + req.ip, 30, 600000);

    const { challengeId, code } = req.body;

    if (
      !/^[a-f0-9]{64}$/.test(challengeId || '') ||
      !/^\d{6}$/.test(code || '')
    ) {
      throw new Problem(400, 'Enter the six-digit code.');
    }

    const raw = token(),
      user = await store.verify(
        challengeId,
        code,
        raw,
        timezone(req.body.timezone || 'UTC')
      );

    res.cookie('tb_session', raw, cookieOptions);
    res.json({ user });
  });

  app.post('/api/auth/logout', async (req, res) => {
    await store.logout(cookie(req));

    res.clearCookie('tb_session', {
      ...cookieOptions,
      maxAge: undefined
    });

    res.json({ ok: true });
  });

  app.get('/api/trials', auth, async (req, res) =>
    res.json(await store.snapshot(req.user))
  );

  app.put('/api/trials', auth, async (req, res) => {
    await store.rate('save:' + req.user.id, 120, 60000);

    if (
      !Array.isArray(req.body.trials) ||
      req.body.trials.length > 200 ||
      !Number.isInteger(req.body.revision)
    ) {
      throw new Problem(400, 'Save at most 200 trials with a valid revision.');
    }

    const items = req.body.trials.map(validateTrial);

    if (new Set(items.map(t => t.id)).size !== items.length) {
      throw new Problem(400, 'Duplicate trial IDs.');
    }

    res.json(
      await store.saveTrials(req.user, items, req.body.revision)
    );
  });

  app.patch('/api/account', auth, async (req, res) => {
    if (typeof req.body.remindersEnabled !== 'boolean') {
      throw new Problem(400, 'Choose whether to enable reminders.');
    }

    res.json({
      user: await store.settings(
        req.user,
        req.body.remindersEnabled,
        timezone(req.body.timezone)
      )
    });
  });

  app.delete('/api/account', auth, async (req, res) => {
    await store.removeUser(req.user);

    res.clearCookie('tb_session', {
      ...cookieOptions,
      maxAge: undefined
    });

    res.json({ ok: true });
  });

  app.get('/api/reminders', auth, async (req, res) =>
    res.json({
      jobs: await store.jobs(req.user),
      worker: await store.workerStatus(),
      mailMode: config.mode
    })
  );

  const root = path.resolve(__dirname, '..');

  for (const file of [
    'index.html',
    'styles.css',
    'app.js',
    'logic.js',
    'account.js',
    'google-calendar.js'
  ]) {
    app.get(
      file === 'index.html' ? ['/', '/index.html'] : '/' + file,
      (req, res) => res.sendFile(path.join(root, file))
    );
  }

  app.use((req, res) =>
    res.status(404).json({ error: 'Not found.' })
  );

  app.use((e, req, res, next) => {
    if (res.headersSent) {
      return next(e);
    }

    let status = e.status || 503,
      message = e instanceof Problem
        ? e.message
        : 'The backend is unavailable. Check the database setup and try again.';

    if (e.type === 'entity.parse.failed') {
      status = 400;
      message = 'Invalid JSON.';
    }

    if (e.type === 'entity.too.large') {
      status = 413;
      message = 'Request is too large.';
    }

    if (e.code === 'ER_DUP_ENTRY') {
      status = 409;
      message = 'This trial could not be saved. Reload and try again.';
    }

    if (status >= 500) {
      console.error('API error:', {
        code: e.code || e.name,
        message: e.sqlMessage || e.message,
        stack: e.stack,
      });
    }

    res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp };