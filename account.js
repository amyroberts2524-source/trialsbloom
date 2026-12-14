'use strict';

window.Account = {
  user: null,
  revision: 0,
  mailMode: 'unknown',
  ready: false,
  challenge: null,
  available: false,

  async api(path, method = 'GET', body) {
    const r = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      signal: AbortSignal.timeout(15000)
    });

    const data = await r.json();

    if (!r.ok) {
      throw Error(data.error || 'Request failed.');
    }

    return data;
  },

  async refresh() {
    const data = await this.api('/trials');

    this.revision = data.revision;
    trials = data.trials;
    demo = false;
    view = 'active';

    render();
    this.paint();
  },

  paint() {
    const label = this.user ? 'Verified account' : 'Private mode';

    document.querySelector('.badge').textContent = '● ' + label;

    $('account-button').textContent = this.user
      ? 'My account'
      : 'Enable email reminders ↗';

    document.querySelector('.profile').textContent = this.user
      ? this.user.email
      : '● You, in control';

    document.querySelector('.privacy-card b').textContent = this.user
      ? ''
      : 'Your trials. Your business.';

    document.querySelector('.privacy-card p').textContent = this.user
      ? ''
      : '';

    $('account-banner').hidden = !this.user;

    $('account-banner').textContent = this.user
      ? this.user.remindersEnabled
        ? this.mailMode === 'console'
          ? ''
          : 'Email reminders enabled · 2 days + 1 day before. Check Connections for worker status.'
        : 'Email reminders are paused. Enable them in My account.'
      : '';

    document.querySelector('.form-note').textContent = this.user
      ? 'Email reminders follow your account preference. Alerts are scheduled 2 days and 1 day before; elapsed alerts are skipped. Automatic cancellation is not connected.'
      : 'Calendar alerts: 2 days + 1 day before. Private mode does not send emails or cancel subscriptions.';
  },

  async init() {
    try {
      const data = await this.api('/session');

      this.available = true;
      this.user = data.user;
      this.mailMode = data.mailMode;

      if (this.user) {
        await this.refresh();
      }
    } catch (e) {
      if (this.user) {
        notify('Account trials could not load. Reload before making changes.');
      }
    } finally {
      this.ready = true;
      this.paint();
    }

    if (location.hash === '#account') {
      this.open();
    }
  },

  open() {
    if (this.user) {
      return this.settings();
    }

    info(
      'A little backup for your memory',
      '<p>Sign in with an email code to save trials across devices. ' +
      'Reminder emails are a separate choice. No inbox access is requested.</p>' +
      '<form id="email-form">' +
      '<label>Email address' +
      '<input name="email" type="email" autocomplete="email" required ' +
      'maxlength="254" placeholder="you@example.com"></label>' +
      '<button class="primary">Send sign-in code ↗</button>' +
      '</form><p id="auth-status" role="status"></p>'
    );

    $('email-form').onsubmit = async e => {
      e.preventDefault();

      const button = e.currentTarget.querySelector('button');

      button.disabled = true;
      $('auth-status').textContent = 'Sending your code…';

      try {
        const data = await this.api('/auth/request', 'POST', {
          email: new FormData(e.currentTarget).get('email')
        });

        this.challenge = data.challengeId;
        this.mailMode = data.mailMode;
        this.codeScreen();
      } catch (err) {
        $('auth-status').textContent = err.message;
        button.disabled = false;
      }
    };
  },

  codeScreen() {
    info(
      'Check your ' + (this.mailMode === 'console' ? 'server terminal' : 'inbox'),
      '<p>' +
      (
        this.mailMode === 'console'
          ? 'Local test mode: your six-digit code is printed in the Node.js server terminal. No email was sent.'
          : 'Enter the six-digit code from TrialBloom. It expires in 10 minutes. Check spam if it does not arrive.'
      ) +
      '</p><form id="code-form">' +
      '<label>One-time code' +
      '<input name="code" inputmode="numeric" autocomplete="one-time-code" ' +
      'pattern="[0-9]{6}" maxlength="6" required></label>' +
      '<button class="primary">Verify & sign in ↗</button>' +
      '</form><p id="auth-status" role="status"></p>' +
      '<button class="secondary" id="restart-auth">Use another email / resend</button>'
    );

    $('restart-auth').onclick = () => this.open();

    $('code-form').onsubmit = async e => {
      e.preventDefault();

      const button = e.currentTarget.querySelector('button');

      button.disabled = true;

      try {
        const data = await this.api('/auth/verify', 'POST', {
          challengeId: this.challenge,
          code: new FormData(e.currentTarget).get('code'),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        });

        this.user = data.user;

        await this.refresh();
        this.settings();

        notify('Email verified. Choose whether to enable reminders.');
      } catch (err) {
        $('auth-status').textContent = err.message;
        button.disabled = false;
      }
    };
  },

  async save(next) {
    if (!this.ready) {
      throw Error('Please wait while your workspace loads.');
    }

    const data = await this.api('/trials', 'PUT', {
      trials: next,
      revision: this.revision
    });

    this.revision = data.revision;

    return data.trials;
  },

  settings() {
    const u = this.user;

    info(
      'Your reminder settings',
      '<p>Signed in as <b>' + esc(u.email) +
      '</b>. Your account trials are stored in MySQL.</p>' +
      '<form id="settings-form">' +
      '<label class="check-label">' +
      '<input name="enabled" type="checkbox" ' +
      (u.remindersEnabled ? 'checked' : '') +
      '> Email me 2 days and 1 day before my trial deadlines</label>' +
      '<label>Reminder time zone' +
      '<input name="timezone" value="' + esc(u.timezone) + '" required></label>' +
      '<p class="hint">Changing this zone only changes the date display in emails. ' +
      'Trial deadlines keep their saved instant.</p>' +
      '<button class="primary">Save preference</button></form>' +
      '<p id="account-status" role="status"></p>' +
      '<div class="account-actions">' +
      '<button class="secondary" id="import-local">Import private trials</button>' +
      '<button class="secondary" id="view-jobs">Reminder history</button>' +
      '<button class="secondary" id="account-export">Export account trials</button>' +
      '<button class="secondary" id="signout">Sign out</button>' +
      '<button class="danger" id="delete-account">Delete account</button></div>' +
      '<p>Inbox scanning and automatic cancellation are not connected. ' +
      'You can revoke email reminder consent above at any time.</p>'
    );

    $('settings-form').onsubmit = async e => {
      e.preventDefault();

      const f = new FormData(e.currentTarget),
        button = e.currentTarget.querySelector('button');

      button.disabled = true;

      try {
        const data = await this.api('/account', 'PATCH', {
          remindersEnabled: f.has('enabled'),
          timezone: f.get('timezone')
        });

        this.user = data.user;

        await this.refresh();

        $('account-status').textContent = this.user.remindersEnabled
          ? 'Preference saved. Only future reminder times are scheduled.'
          : 'Reminder emails paused. A message already submitted to the email provider cannot be recalled.';

        this.paint();
      } catch (err) {
        $('account-status').textContent = err.message;
      } finally {
        button.disabled = false;
      }
    };

    $('account-export').onclick = () =>
      download(
        'trialbloom-account.json',
        JSON.stringify(
          {
            version: 2,
            account: {
              email: u.email,
              timezone: u.timezone,
              remindersEnabled: u.remindersEnabled
            },
            trials
          },
          null,
          2
        ),
        'application/json'
      );

    $('import-local').onclick = async () => {
      try {
        const local = JSON.parse(localStorage.getItem(KEY) || '[]');

        if (!Array.isArray(local)) {
          throw Error('Private trials could not be read.');
        }

        const known = new Set(trials.map(t => t.id)),
          incoming = local.filter(t => !known.has(t.id));

        if (!incoming.length) {
          return notify('No new private trials to import.');
        }

        if (
          !confirm(
            'Upload ' + incoming.length +
            ' private trials to your account? Local copies will remain in this browser.'
          )
        ) {
          return;
        }

        const next = await this.save([...trials, ...incoming]);

        trials = next;
        render();

        notify('Private trials imported. Local copies remain unchanged.');
      } catch (e) {
        notify(e.message);
      }
    };

    $('view-jobs').onclick = () => this.history();

    $('signout').onclick = async () => {
      try {
        await this.api('/auth/logout', 'POST', {});

        this.user = null;
        this.privateTrials();
        $('info-dialog').close();

        notify('Signed out. Showing this browser’s private trials.');
      } catch (e) {
        notify(e.message);
      }
    };

    $('delete-account').onclick = async () => {
      if (
        !confirm(
          'Permanently delete your account and all server trials, sessions and reminder history? ' +
          'Private browser data and imported calendar events are separate.'
        )
      ) {
        return;
      }

      try {
        await this.api('/account', 'DELETE', {});

        this.user = null;
        this.privateTrials();
        $('info-dialog').close();

        notify('Account deleted. Existing calendar events must be removed separately.');
      } catch (e) {
        notify(e.message);
      }
    };
  },

  privateTrials() {
    try {
      trials = JSON.parse(localStorage.getItem(KEY) || '[]');
    } catch {
      trials = [];
    }

    demo = false;

    render();
    this.paint();
  },

  async history() {
    try {
      const data = await this.api('/reminders');

      const labels = {
        pending: 'Scheduled / retrying',
        submitted: 'Accepted by email provider',
        simulated: 'Test email only — not sent',
        skipped: 'Time window passed',
        cancelled: 'Stopped',
        failed: 'Failed — needs attention'
      };

      info(
        'Your reminder trail',
        '<p>' +
        (
          data.worker.healthy
            ? '● Reminder worker checked in recently.'
            : '⚠ Reminder worker has not checked in recently. Start npm run worker or check your host.'
        ) +
        '</p><p>' +
        (
          data.mailMode === 'console'
            ? 'Local test mode: no real delivery.'
            : 'Accepted by the email provider does not confirm inbox delivery.'
        ) +
        '</p><div class="job-list">' +
        (
          data.jobs.length
            ? data.jobs
                .map(j =>
                  '<article><b>' + esc(j.name) + ' · ' +
                  j.days_before + ' day</b>' +
                  '<small>' + esc(new Date(j.due_at).toLocaleString()) + '</small>' +
                  '<span>' + esc(labels[j.status] || j.status) + '</span>' +
                  (j.last_error ? '<small>' + esc(j.last_error) + '</small>' : '') +
                  '</article>'
                )
                .join('')
            : '<p>No reminder jobs yet. Add a trial and enable reminders.</p>'
        ) +
        '</div><button class="secondary" id="back-account">Back to account</button>'
      );

      $('back-account').onclick = () => this.settings();
    } catch (e) {
      notify(e.message);
    }
  }
};

const accountButton = document.createElement('button');

accountButton.id = 'account-button';
accountButton.className = 'account-button';
accountButton.textContent = 'Enable email reminders ↗';
accountButton.onclick = () => Account.open();

document.querySelector('header').append(accountButton);

const banner = document.createElement('div');

banner.id = 'account-banner';
banner.className = 'account-banner';
banner.hidden = true;

document.querySelector('header').after(banner);

$('connections').onclick = () => Account.open();

const oldPrivacy = $('privacy').onclick;

$('privacy').onclick = () =>
  Account.user ? Account.settings() : oldPrivacy();

Account.init();