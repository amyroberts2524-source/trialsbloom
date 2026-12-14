const fs = require('node:fs');

function config(env = process.env) {
  const production = env.NODE_ENV === 'production',
    origin = env.APP_ORIGIN || 'http://localhost:3000';

  const u = new URL(origin);

  if (u.origin !== origin || !['http:', 'https:'].includes(u.protocol)) {
    throw Error('APP_ORIGIN must be an origin without a trailing slash.');
  }

  const mode = env.MAIL_MODE || 'console';

  if (!['console', 'resend'].includes(mode)) {
    throw Error('MAIL_MODE must be console or resend.');
  }

  if (production && (u.protocol !== 'https:' || mode !== 'resend')) {
    throw Error('Production requires HTTPS and MAIL_MODE=resend.');
  }

  if (mode === 'resend' && (!env.RESEND_API_KEY || !env.MAIL_FROM)) {
    throw Error('Set RESEND_API_KEY and MAIL_FROM for live delivery.');
  }

  const integer = (name, fallback, min, max) => {
    const n = Number(env[name] || fallback);

    if (!Number.isInteger(n) || n < min || n > max) {
      throw Error('Invalid ' + name);
    }

    return n;
  };

  return {
    production,
    origin,
    mode,
    port: integer('PORT', 3000, 1, 65535),
    host: env.HOST || '127.0.0.1',
    proxy: integer('TRUST_PROXY_HOPS', 0, 0, 10),
    apiKey: env.RESEND_API_KEY,
    from: env.MAIL_FROM,
    interval: integer('WORKER_INTERVAL_MS', 60000, 1000, 3600000),
    dailyLimit: integer('REMINDER_DAILY_LIMIT', 80, 1, 1000000),
    db: {
      host: env.DB_HOST || '127.0.0.1',
      port: integer('DB_PORT', 3306, 1, 65535),
      database: env.DB_NAME || 'trialbloom',
      user: env.DB_USER || 'trialbloom',
      password: env.DB_PASSWORD || '',
      timezone: 'Z',
      dateStrings: true,
      decimalNumbers: true,
      connectionLimit: 5,
      connectTimeout: 10000,
      ...(env.DB_SSL === 'true'
        ? {
            ssl: {
              rejectUnauthorized: true,
              ...(env.DB_SSL_CA_FILE
                ? {
                    ca: fs.readFileSync(env.DB_SSL_CA_FILE, 'utf8')
                  }
                : {})
            }
          }
        : {})
    }
  };
}

module.exports = { config };