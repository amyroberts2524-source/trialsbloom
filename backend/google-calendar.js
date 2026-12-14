const crypto = require('node:crypto');
const { Problem, hash } = require('./domain');
const { isoDate, sqlDate } = require('./db');

const CALENDAR_SCOPE =
  'https://www.googleapis.com/auth/calendar.app.created';


function eventBody(trial, origin, now = Date.now()) {
  const start = isoDate(trial.deadline);
  const startMs = Date.parse(start);

  return {
    summary: 'Review trial: ' + trial.name,

    description:
      'TrialBloom cancellation deadline.\n' +
      'Renewal: ' + trial.currency + ' ' +
      Number(trial.price).toFixed(2) + ' / ' + trial.frequency + '.\n' +
      'Manage this trial: ' + origin + '\n' +
      'This calendar event does not cancel the subscription.',

    start: {
      dateTime: start,
    },

    end: {
      dateTime: new Date(startMs + 15 * 60000).toISOString(),
    },

    reminders: {
      useDefault: false,

    
  
      overrides: [2880, 1440]
        .filter(minutes => startMs - minutes * 60000 > now)
        .map(minutes => ({
          method: 'popup',
          minutes,
        })),
    },
  };
}

function installGoogleCalendar(app, { config, store, auth }) {
  const pool = store.pool;

  function settings() {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const key = process.env.GOOGLE_TOKEN_KEY;

    if (
      !clientId ||
      !clientSecret ||
      !/^[a-f0-9]{64}$/i.test(key || '')
    ) {
      throw new Problem(
        503,
        'Finish the Google settings in .env first.'
      );
    }

    return {
      clientId,
      clientSecret,
      key: Buffer.from(key, 'hex'),
      redirectUri: config.origin + '/api/google/callback',
    };
  }

  // Encrypt the refresh token before saving it in MySQL.
  function encrypt(value, userId) {
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv(
      'aes-256-gcm',
      settings().key,
      iv
    );

    cipher.setAAD(Buffer.from(userId));

    const data = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);

    return [
      iv.toString('base64'),
      cipher.getAuthTag().toString('base64'),
      data.toString('base64'),
    ].join('.');
  }

  function decrypt(value, userId) {
    const [iv, tag, data] = value
      .split('.')
      .map(part => Buffer.from(part, 'base64'));

    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      settings().key,
      iv
    );

    decipher.setAAD(Buffer.from(userId));
    decipher.setAuthTag(tag);

    return Buffer.concat([
      decipher.update(data),
      decipher.final(),
    ]).toString('utf8');
  }

  // Prevent two Google operations for one user running simultaneously.
  async function locked(userId, action) {
    const db = await pool.getConnection();
    const name = 'tb-google-' + hash(userId).slice(0, 40);
    let acquired = false;

    try {
      const [[result]] = await db.query(
        'SELECT GET_LOCK(?, 0) AS acquired',
        [name]
      );

      acquired = Boolean(result.acquired);

      if (!acquired) {
        throw new Problem(
          409,
          'A Google operation is running. Try again shortly.'
        );
      }

      return await action(db);
    } finally {
      try {
        if (acquired) {
          await db.query('SELECT RELEASE_LOCK(?)', [name]);
        }
      } finally {
        db.release();
      }
    }
  }

  async function connection(db, userId) {
    const [[row]] = await db.execute(
      'SELECT * FROM google_connections WHERE user_id = ?',
      [userId]
    );

    return row;
  }


  async function tokenRequest(values) {
    const s = settings();

    const response = await fetch(
      'https://oauth2.googleapis.com/token',
      {
        method: 'POST',

        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },

        body: new URLSearchParams({
          client_id: s.clientId,
          client_secret: s.clientSecret,
          ...values,
        }),

        signal: AbortSignal.timeout(10000),
      }
    );

    if (!response.ok) {
      throw new Problem(
        401,
        'Google authorization failed. Connect Google again.'
      );
    }

    return response.json();
  }

  async function accessToken(row) {
    if (!row?.refresh_box) {
      throw new Problem(
        400,
        'Connect your Google account first.'
      );
    }

    const result = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: decrypt(row.refresh_box, row.user_id),
    });

    return result.access_token;
  }

  async function googleRequest(
    token,
    path,
    method = 'GET',
    body
  ) {
    const response = await fetch(
      'https://www.googleapis.com/calendar/v3' + path,
      {
        method,

        headers: {
          Authorization: 'Bearer ' + token,

          ...(body
            ? { 'Content-Type': 'application/json' }
            : {}),
        },

        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!response.ok) {
      const error = new Problem(
        response.status === 401 ? 401 : 502,

        response.status === 401
          ? 'Google access expired. Connect Google again.'
          : 'Google Calendar could not complete this action. Try again.'
      );

      error.googleStatus = response.status;
      throw error;
    }

    return response.status === 204
      ? null
      : response.json();
  }

  async function ensureCalendar(db, row, token, timezone) {
    if (row.calendar_id) {
      try {
        await googleRequest(
          token,
          '/calendars/' + encodeURIComponent(row.calendar_id)
        );

        return row.calendar_id;
      } catch (error) {
        if (error.googleStatus !== 404) {
          throw error;
        }

        await db.execute(
          'DELETE FROM google_events WHERE user_id = ?',
          [row.user_id]
        );
      }
    }

    const calendar = await googleRequest(
      token,
      '/calendars',
      'POST',
      {
        summary: 'TrialBloom',
        description: 'Trial deadlines added through TrialBloom.',
        timeZone: timezone,
      }
    );

    await db.execute(
      'UPDATE google_connections ' +
      'SET calendar_id = ? WHERE user_id = ?',
      [calendar.id, row.user_id]
    );

    return calendar.id;
  }

  async function saveEvent(
    db,
    userId,
    trial,
    token,
    calendarId
  ) {
    let [[link]] = await db.execute(
      'SELECT * FROM google_events ' +
      'WHERE user_id = ? AND trial_id = ?',
      [userId, trial.id]
    );

    if (!link) {
      link = {
        event_id: crypto.randomBytes(16).toString('hex'),
      };

      await db.execute(
        'INSERT INTO google_events ' +
        '(user_id, trial_id, event_id, trial_name) ' +
        'VALUES (?, ?, ?, ?)',
        [userId, trial.id, link.event_id, trial.name]
      );
    }

    const base =
      '/calendars/' +
      encodeURIComponent(calendarId) +
      '/events';

    const body = eventBody(trial, config.origin);

    for (let attempt = 0; attempt < 3; attempt++) {
      const url =
        base + '/' + encodeURIComponent(link.event_id);

      let existing = null;
      let deleted = false;

      try {
        existing = await googleRequest(token, url);
        deleted = existing.status === 'cancelled';
      } catch (error) {
        if (![404, 410].includes(error.googleStatus)) {
          throw error;
        }

        deleted = error.googleStatus === 410;
      }

      if (deleted) {
        link.event_id =
          crypto.randomBytes(16).toString('hex');

        await db.execute(
          'UPDATE google_events ' +
          'SET event_id = ?, event_url = NULL ' +
          'WHERE user_id = ? AND trial_id = ?',
          [link.event_id, userId, trial.id]
        );

        continue;
      }

      try {
        const event = existing
          ? await googleRequest(token, url, 'PUT', body)
          : await googleRequest(token, base, 'POST', {
              ...body,
              id: link.event_id,
            });

        await db.execute(
          'UPDATE google_events ' +
          'SET event_url = ?, trial_name = ? ' +
          'WHERE user_id = ? AND trial_id = ?',
          [
            event.htmlLink || null,
            trial.name,
            userId,
            trial.id,
          ]
        );

        return event;
      } catch (error) {
        if (error.googleStatus !== 409) {
          throw error;
        }
      }
    }

    throw new Problem(
      409,
      'The calendar changed. Try Add / update again.'
    );
  }

 
  const route = action => async (req, res, next) => {
    try {
      await action(req, res);
    } catch (error) {
      if (error instanceof Problem) {
        return next(error);
      }

      console.error('Google callback failed:', {
  type: error.code || error.name,
  message: error.message,
  status: error.status,
});

      next(
        new Problem(
          503,
          'Google connection unavailable. Check setup and retry.'
        )
      );
    }
  };

  app.get(
    '/api/google/status',
    auth,
    route(async (req, res) => {
      const row = await connection(pool, req.user.id);

      const [links] = await pool.execute(
        'SELECT trial_id, trial_name, event_url ' +
        'FROM google_events WHERE user_id = ?',
        [req.user.id]
      );

      res.json({
        connected: Boolean(row?.refresh_box),
        email: row?.google_email || null,
        links,
      });
    })
  );

  app.post(
    '/api/google/connect',
    auth,
    route(async (req, res) => {
      const s = settings();

      await store.rate(
        'google-connect:' + req.user.id,
        10,
        3600000
      );

      const state =
        crypto.randomBytes(32).toString('hex');

      await pool.execute(
        'DELETE FROM google_oauth_states ' +
        'WHERE user_id = ? OR expires_at < ?',
        [req.user.id, sqlDate(Date.now())]
      );

      await pool.execute(
        'INSERT INTO google_oauth_states ' +
        '(state_hash, user_id, expires_at) ' +
        'VALUES (?, ?, ?)',
        [
          hash(state),
          req.user.id,
          sqlDate(Date.now() + 10 * 60000),
        ]
      );

      const parameters = new URLSearchParams({
        client_id: s.clientId,
        redirect_uri: s.redirectUri,
        response_type: 'code',
        scope: 'openid email ' + CALENDAR_SCOPE,
        state,
        access_type: 'offline',
        prompt: 'consent select_account',
      });

      res.json({
        url:
          'https://accounts.google.com/o/oauth2/v2/auth?' +
          parameters,
      });
    })
  );

  app.get(
    '/api/google/callback',
    auth,
    async (req, res) => {
      try {
        const state = req.query.state;

        if (
          typeof state !== 'string' ||
          !/^[a-f0-9]{64}$/.test(state)
        ) {
          return res.redirect('/?calendar=error');
        }

        // Consume the state once and check its owner and expiry.
        const [consumed] = await pool.execute(
          'DELETE FROM google_oauth_states ' +
          'WHERE state_hash = ? AND user_id = ? ' +
          'AND expires_at > ?',
          [
            hash(state),
            req.user.id,
            sqlDate(Date.now()),
          ]
        );

        if (consumed.affectedRows !== 1) {
          return res.redirect('/?calendar=error');
        }

        if (req.query.error) {
          return res.redirect('/?calendar=denied');
        }

        if (typeof req.query.code !== 'string') {
          return res.redirect('/?calendar=error');
        }

        await locked(req.user.id, async db => {
          const tokens = await tokenRequest({
            code: req.query.code,
            grant_type: 'authorization_code',
            redirect_uri: settings().redirectUri,
          });

          if (
            !(tokens.scope || '')
              .split(' ')
              .includes(CALENDAR_SCOPE)
          ) {
            throw new Problem(
              400,
              'Calendar permission was not granted.'
            );
          }

          const response = await fetch(
            'https://openidconnect.googleapis.com/v1/userinfo',
            {
              headers: {
                Authorization:
                  'Bearer ' + tokens.access_token,
              },

              signal: AbortSignal.timeout(10000),
            }
          );

          if (!response.ok) {
            throw new Problem(
              401,
              'Google identity unavailable.'
            );
          }

          const identity = await response.json();

          if (
            !identity.sub ||
            !identity.email ||
            !identity.email_verified
          ) {
            throw new Problem(
              401,
              'A verified Google email is required.'
            );
          }

          const old = await connection(db, req.user.id);

          
          if (old && old.google_sub !== identity.sub) {
            throw new Problem(
              409,
              'Use the same Google account previously linked to TrialBloom.'
            );
          }

          const refresh =
            tokens.refresh_token ||
            (
              old?.refresh_box
                ? decrypt(old.refresh_box, req.user.id)
                : null
            );

          if (!refresh) {
            throw new Problem(
              401,
              'Reconnect and grant permission.'
            );
          }

          if (old) {
            await db.execute(
              'UPDATE google_connections ' +
              'SET refresh_box = ?, google_email = ? ' +
              'WHERE user_id = ?',
              [
                encrypt(refresh, req.user.id),
                identity.email,
                req.user.id,
              ]
            );
          } else {
            await db.execute(
              'INSERT INTO google_connections ' +
              '(user_id, google_sub, google_email, refresh_box) ' +
              'VALUES (?, ?, ?, ?)',
              [
                req.user.id,
                identity.sub,
                identity.email,
                encrypt(refresh, req.user.id),
              ]
            );
          }
        });

        res.redirect('/?calendar=connected');
      } catch (error) {
        console.error(
          'Google callback failed:',
          error.code || error.name
        );

        res.redirect('/?calendar=error');
      }
    }
  );

  app.post(
    '/api/google/events/:trialId',
    auth,
    route(async (req, res) => {
      await store.rate(
        'google-events:' + req.user.id,
        30,
        60000
      );

      await locked(req.user.id, async db => {
        const [[trial]] = await db.execute(
          'SELECT * FROM trials ' +
          'WHERE id = ? AND user_id = ?',
          [req.params.trialId, req.user.id]
        );

        if (!trial) {
          throw new Problem(404, 'Trial not found.');
        }

        if (
          trial.status !== 'active' ||
          Date.parse(isoDate(trial.deadline)) <= Date.now()
        ) {
          throw new Problem(
            400,
            'Choose an active trial with a future deadline.'
          );
        }

        const row = await connection(db, req.user.id);
        const token = await accessToken(row);

        const calendarId = await ensureCalendar(
          db,
          row,
          token,
          req.user.timezone
        );

        const event = await saveEvent(
          db,
          req.user.id,
          trial,
          token,
          calendarId
        );

        res.json({
          ok: true,
          eventUrl: event.htmlLink || null,
        });
      });
    })
  );

  app.delete(
    '/api/google/events/:trialId',
    auth,
    route(async (req, res) => {
      await locked(req.user.id, async db => {
        const row = await connection(db, req.user.id);

        const [[link]] = await db.execute(
          'SELECT * FROM google_events ' +
          'WHERE user_id = ? AND trial_id = ?',
          [req.user.id, req.params.trialId]
        );

        if (!link) {
          return res.json({ ok: true });
        }

        const token = await accessToken(row);

        try {
          await googleRequest(
            token,
            '/calendars/' +
              encodeURIComponent(row.calendar_id) +
              '/events/' +
              encodeURIComponent(link.event_id),
            'DELETE'
          );
        } catch (error) {
          if (![404, 410].includes(error.googleStatus)) {
            throw error;
          }
        }

        await db.execute(
          'DELETE FROM google_events ' +
          'WHERE user_id = ? AND trial_id = ?',
          [req.user.id, req.params.trialId]
        );

        res.json({ ok: true });
      });
    })
  );

  app.post(
    '/api/google/disconnect',
    auth,
    route(async (req, res) => {
      await locked(req.user.id, async db => {
        const row = await connection(db, req.user.id);

        if (row?.refresh_box) {
          const response = await fetch(
            'https://oauth2.googleapis.com/revoke',
            {
              method: 'POST',

              headers: {
                'Content-Type':
                  'application/x-www-form-urlencoded',
              },

              body: new URLSearchParams({
                token: decrypt(
                  row.refresh_box,
                  req.user.id
                ),
              }),

              signal: AbortSignal.timeout(10000),
            }
          );

          if (!response.ok) {
            const result = await response.json()
              .catch(() => ({}));

            if (
              response.status !== 400 ||
              result.error !== 'invalid_token'
            ) {
              throw new Problem(
                502,
                'Google could not revoke access. Try again.'
              );
            }
          }

          await db.execute(
            'UPDATE google_connections ' +
            'SET refresh_box = NULL WHERE user_id = ?',
            [req.user.id]
          );
        }

        await db.execute(
          'DELETE FROM google_oauth_states WHERE user_id = ?',
          [req.user.id]
        );

        res.json({ ok: true });
      });
    })
  );


  app.delete('/api/account', auth, async (req, res, next) => {
    try {
      const row = await connection(pool, req.user.id);

      if (row?.refresh_box) {
        throw new Problem(
          409,
          'Disconnect Google Calendar before deleting your account.'
        );
      }

      next();
    } catch (error) {
      next(error);
    }
  });
}

module.exports = {
  installGoogleCalendar,
  eventBody,
};