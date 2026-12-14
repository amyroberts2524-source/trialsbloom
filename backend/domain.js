const crypto = require('node:crypto');
const { safeURL, DAY } = require('../logic');

class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const hash = value =>
  crypto.createHash('sha256').update(value).digest('hex');

const token = () => crypto.randomBytes(32).toString('hex');

const uuid = () => crypto.randomUUID();

function emailAddress(value) {
  if (
    typeof value !== 'string' ||
    value.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  ) {
    throw new Problem(400, 'Enter a valid email address.');
  }

  return value.trim().toLowerCase();
}

function timezone(value) {
  try {
    if (typeof value !== 'string' || value.length > 80) {
      throw Error();
    }

    new Intl.DateTimeFormat('en', { timeZone: value });

    return value;
  } catch {
    throw new Problem(400, 'Invalid time zone.');
  }
}

function validateTrial(t) {
  if (
    !t ||
    typeof t !== 'object' ||
    !/^[a-f0-9-]{36}$/i.test(t.id || '')
  ) {
    throw new Problem(400, 'Invalid trial ID.');
  }

  const name = typeof t.name === 'string' ? t.name.trim() : '',
    ms = Date.parse(t.deadline);

  if (
    !name ||
    name.length > 80 ||
    !Number.isFinite(ms) ||
    ms < Date.UTC(2000, 0, 1) ||
    ms > Date.UTC(2100, 0, 1)
  ) {
    throw new Problem(400, 'Use a service name and valid deadline.');
  }

  if (
    typeof t.price !== 'number' ||
    !Number.isFinite(t.price) ||
    t.price < 0 ||
    t.price > 100000000 ||
    Math.abs(t.price * 100 - Math.round(t.price * 100)) > 0.0001
  ) {
    throw new Problem(400, 'Enter a price with at most two decimal places.');
  }

  if (
    !['USD', 'NAD', 'ZAR', 'EUR', 'GBP', 'INR', 'AUD', 'CAD'].includes(t.currency) ||
    !['monthly', 'weekly', 'yearly', 'other'].includes(t.frequency) ||
    !['direct', 'apple', 'google'].includes(t.provider) ||
    !['active', 'kept', 'cancelled'].includes(t.status)
  ) {
    throw new Problem(400, 'Invalid trial options.');
  }

  if (
    typeof t.url !== 'string' ||
    t.url.length > 2048 ||
    (t.url && !safeURL(t.url))
  ) {
    throw new Problem(400, 'Use an http or https cancellation URL.');
  }

  return {
    id: t.id,
    name,
    deadline: new Date(ms).toISOString(),
    price: t.price,
    currency: t.currency,
    frequency: t.frequency,
    provider: t.provider,
    url: t.url ? safeURL(t.url) : '',
    status: t.status
  };
}

function plan(deadline, now = Date.now()) {
  return [2, 1].map(days => {
    const due = Date.parse(deadline) - days * DAY;

    return {
      days,
      due,
      expires: Math.min(due + 6 * 3600000, Date.parse(deadline)),
      status: due > now ? 'pending' : 'skipped'
    };
  });
}

function nextRetry(attempts, now = Date.now()) {
  return now + Math.min(60, 2 ** attempts) * 60000;
}

function reminderText(trial, user, days, origin) {
  const deadline = new Date(trial.deadline).toLocaleString('en', {
    timeZone: user.timezone,
    dateStyle: 'full',
    timeStyle: 'short'
  });

  return {
    to: user.email,
    subject: trial.name + ' trial: ' + days + '-day reminder',
    text:
      'A little heads-up from TrialBloom.\n\nYour ' +
      trial.name +
      ' cancellation deadline is ' +
      deadline +
      ' (' + user.timezone + ').\nRenewal amount: ' +
      trial.currency + ' ' +
      Number(trial.price).toFixed(2) +
      ' / ' + trial.frequency + '.\n\n' +
      (
        safeURL(trial.url)
          ? 'Cancellation page (provided by you; check the destination before signing in): ' +
            safeURL(trial.url) + '\n\n'
          : 'Open the service or app store billing settings to cancel.\n\n'
      ) +
      'This reminder does not cancel your subscription.\n' +
      'Manage trials or stop reminder emails: ' +
      origin + '/#account\n'
  };
}

module.exports = {
  Problem,
  hash,
  token,
  uuid,
  emailAddress,
  timezone,
  validateTrial,
  plan,
  nextRetry,
  reminderText
};