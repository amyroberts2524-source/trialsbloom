'use strict';

const $ = id => document.getElementById(id),
  L = TrialLogic,
  KEY = 'trialbloom.v1';

let trials = [],
  view = 'active',
  demo = false,
  timer;

const money = (n, c) =>
  new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: c
  }).format(n);

const esc = s =>
  String(s).replace(
    /[&<>"']/g,
    c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c])
  );

function notify(message) {
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  clearTimeout(timer);

  timer = setTimeout(
    () => $('toast').classList.remove('visible'),
    6000
  );
}

try {
  const data = JSON.parse(localStorage.getItem(KEY) || '[]');

  if (
    !Array.isArray(data) ||
    !data.every(t =>
      typeof t.id === 'string' &&
      typeof t.name === 'string' &&
      Number.isFinite(Date.parse(t.deadline)) &&
      Number.isFinite(t.price) &&
      ['active', 'kept', 'cancelled'].includes(t.status) &&
      ['USD', 'NAD', 'ZAR', 'EUR', 'GBP', 'INR', 'AUD', 'CAD'].includes(t.currency)
    )
  ) {
    throw Error();
  }

  trials = data;
} catch {
  notify('Saved data could not be loaded. Storage may be unavailable or damaged.');
}

async function commit(next) {
  if (window.Account && !Account.ready) {
    notify('Please wait while your workspace loads.');
    return false;
  }

  if (window.Account?.user && !demo) {
    try {
      trials = await Account.save(next);
      render();
      return true;
    } catch (e) {
      notify(e.message);
      return false;
    }
  }

  if (demo) {
    trials = next;
    render();
    return true;
  }

  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    trials = next;
    render();
    return true;
  } catch {
    notify(
      'Could not save. Browser storage is unavailable or full. Export your data before leaving.'
    );
    return false;
  }
}

function render() {
  const now = Date.now(),
    active = trials.filter(t => t.status === 'active'),
    totals = {};

  active.forEach(t => {
    totals[t.currency] = (totals[t.currency] || 0) + t.price;
  });

  $('active-count').textContent = active.length;

  $('soon-count').textContent = active.filter(t =>
    Date.parse(t.deadline) > now &&
    Date.parse(t.deadline) - now <= 2 * L.DAY
  ).length;

  $('amounts').textContent =
    Object.entries(totals)
      .map(([c, n]) => money(n, c))
      .join(' · ') || '—';

  $('list-title').textContent =
    (view === 'archive' ? 'Your trial history' : 'Your trials') +
    (demo ? ' · Demo' : '');

  $('page-name').textContent =
    view === 'archive' ? 'History' : 'My trials';

  document.querySelectorAll('[data-view]').forEach(b => {
    b.classList.toggle('active', b.dataset.view === view);
  });

  const list = trials
    .filter(t =>
      (view === 'active'
        ? t.status === 'active'
        : t.status !== 'active') &&
      t.name.toLowerCase().includes($('search').value.toLowerCase())
    )
    .sort((a, b) =>
      $('sort').value === 'name'
        ? a.name.localeCompare(b.name)
        : Date.parse(a.deadline) - Date.parse(b.deadline)
    );

  if (!list.length) {
    $('trial-list').innerHTML =
      '<div class="empty"><span>✳</span><h2>' +
      (
        view === 'archive'
          ? 'A fresh start. No history yet.'
          : $('search').value
            ? 'No matching trials.'
            : 'Your next discovery starts here.'
      ) +
      '</h2><p>Add your first trial and give its deadline a home.' +
      '<br>No email, no account. Just a little more peace of mind.</p>' +
      '<button class="primary" data-action="add">＋ Add a trial</button>' +
      '<button class="secondary" data-action="demo">' +
      (demo ? 'Exit demo' : 'Explore a demo') +
      '</button></div>';

    return;
  }

  $('trial-list').innerHTML = list
    .map((t, i) => {
      const ms = Date.parse(t.deadline) - now,
        days = Math.ceil(ms / L.DAY),
        urgent = ms <= 2 * L.DAY,
        status =
          t.status === 'cancelled'
            ? 'User marked cancelled'
            : t.status === 'kept'
              ? 'Keeping subscription'
              : ms <= 0
                ? 'Deadline passed'
                : urgent
                  ? 'Needs a little attention'
                  : 'Room to explore',
        date = new Date(t.deadline).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit'
        }),
        url = L.safeURL(t.url),
        progress = Math.max(
          4,
          Math.min(100, ms / (14 * L.DAY) * 100)
        );

      return (
        '<article class="card" data-id="' + esc(t.id) + '">' +
        '<div class="card-top">' +
        '<span class="icon" style="--color:' +
        ['#e5dfef', '#dce9d1', '#f5e4d3', '#dce7ed'][i % 4] +
        '">' + esc(t.name.charAt(0).toUpperCase()) + '</span>' +
        '<span class="status ' +
        (urgent && t.status === 'active' ? 'urgent' : '') +
        '">' + status + '</span></div>' +
        '<h3>' + esc(t.name) + '</h3>' +
        '<div class="billing">' +
        esc(money(t.price, t.currency)) + ' / ' +
        esc(t.frequency) + ' · ' +
        esc(
          ({
            direct: 'Direct',
            apple: 'Apple',
            google: 'Google Play'
          })[t.provider] || 'Direct'
        ) +
        '</div><div class="countdown">' +
        (
          t.status !== 'active'
            ? 'Decision made'
            : ms <= 0
              ? 'Time to check in'
              : ms < L.DAY
                ? Math.ceil(ms / 3600000) + ' hours left'
                : days + ' days left'
        ) +
        '</div><div class="date">Deadline · ' + esc(date) + '</div>' +
        '<div class="progress" style="--progress:' + progress + '%">' +
        '<div></div></div><div class="actions">' +
        (
          t.status === 'active'
            ? '<button data-action="calendar">↓ Calendar</button>' +
              (
                url
                  ? '<a class="cancel-link" href="' + esc(url) +
                    '" target="_blank" rel="noopener noreferrer">' +
                    'Cancel page ↗</a>'
                  : '<button data-action="help">Cancellation help ↗</button>'
              ) +
              '<button data-action="edit">Edit</button>' +
              '<button data-action="keep">Keep</button>' +
              '<button data-action="cancelled">I cancelled</button>' +
              '<button data-action="auto">Auto-cancel ⌁</button>'
            : '<button data-action="restore">Restore</button>'
        ) +
        '<button data-action="delete">Delete</button></div></article>'
      );
    })
    .join('');

  if (demo) {
    $('trial-list').insertAdjacentHTML(
      'beforeend',
      '<button class="secondary" data-action="demo">' +
      'Exit demo · changes are not saved</button>'
    );
  }
}

function openForm(t) {
  $('trial-form').reset();
  $('trial-id').value = t?.id || '';
  $('form-title').textContent = t ? 'Edit your trial' : 'Plant a trial';

  for (const [id, key] of [
    ['service', 'name'],
    ['price', 'price'],
    ['currency', 'currency'],
    ['frequency', 'frequency'],
    ['provider', 'provider'],
    ['url', 'url']
  ]) {
    if (t) {
      $(id).value = t[key] ?? '';
    }
  }

  if (t) {
    const d = new Date(t.deadline);

    $('deadline').value = new Date(
      d.getTime() - d.getTimezoneOffset() * 60000
    )
      .toISOString()
      .slice(0, 16);
  }

  $('timezone').textContent =
    'Time zone: ' +
    Intl.DateTimeFormat().resolvedOptions().timeZone +
    '. Set the last safe cancellation time, including any provider cutoff.';

  $('trial-dialog').showModal();
}

function info(title, html) {
  $('info-title').textContent = title;
  $('info-body').innerHTML = html;
  $('info-dialog').showModal();
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type })),
    a = document.createElement('a');

  a.href = url;
  a.download = name;
  a.click();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('trial-form').addEventListener('submit', async e => {
  e.preventDefault();

  const name = $('service').value.trim(),
    url = $('url').value.trim(),
    date = new Date($('deadline').value);

  if (!name || !Number.isFinite(date.getTime())) {
    return notify('Enter a service name and a valid deadline.');
  }

  if (url && !L.safeURL(url)) {
    return notify(
      'Use an http or https cancellation page without embedded credentials.'
    );
  }

  const old = trials.find(t => t.id === $('trial-id').value),
    t = {
      id: old?.id || crypto.randomUUID(),
      name,
      deadline: date.toISOString(),
      price: Number($('price').value),
      currency: $('currency').value,
      frequency: $('frequency').value,
      provider: $('provider').value,
      url: L.safeURL(url),
      status: old?.status || 'active'
    };

  if (
    await commit(
      old
        ? trials.map(x => x.id === t.id ? t : x)
        : [...trials, t]
    )
  ) {
    $('trial-dialog').close();

    const count = L.reminders(t.deadline).length;

    if (window.Account?.user) {
      notify(
        count === 2
          ? 'Trial saved. Email alerts follow your account preference.'
          : count === 1
            ? 'Saved. Only the 1-day alert is still in the future.'
            : 'Saved. Both reminder times have passed — review now.'
      );
      return;
    }

    notify(
      count === 2
        ? 'Trial saved. Download its calendar event to activate reminders.'
        : count === 1
          ? 'Saved. Only the 1-day calendar alert is still in the future.'
          : 'Saved. Both reminder times have passed — review this trial now.'
    );
  }
});

$('add').onclick = () => openForm();
$('search').oninput = render;
$('sort').onchange = render;

document.querySelectorAll('[data-close]').forEach(b => {
  b.onclick = () => b.closest('dialog').close();
});

document.querySelectorAll('[data-view]').forEach(b => {
  b.onclick = () => {
    view = b.dataset.view;
    render();
  };
});

$('connections').onclick = () =>
  info(
    'Your connections, your choice',
    '<p><b>Email reminders · Next step</b><br>' +
    'Verified email delivery needs a running backend and email provider. ' +
    'Nothing is being sent yet.</p>' +
    '<p><b>Inbox import · Planned</b><br>' +
    'Connect an inbox with explicit read permission. ' +
    'Review detected services, dates and links before adding them.</p>' +
    '<p><b>Automatic cancellation · Planned</b><br>' +
    'Separate, revocable permission will be required for each supported provider. ' +
    'No cancellation access is granted in this version.</p>'
  );

$('privacy').onclick = () =>
  info(
    'Your data stays with you',
    '<p>Trials are stored only in this browser on this site. ' +
    'Clearing browser data or changing browsers can remove access. ' +
    'No inbox access or email delivery is connected.</p>' +
    '<button class="secondary" id="export">Export trials as JSON</button>' +
    '<button class="danger" id="erase">Delete all saved trials</button>'
  );

$('info-body').onclick = async e => {
  if (e.target.id === 'export') {
    download(
      'trialbloom-export.json',
      JSON.stringify({ version: 1, trials }, null, 2),
      'application/json'
    );
  }

  if (
    e.target.id === 'erase' &&
    confirm('Delete all trials from this browser? This cannot be undone.')
  ) {
    if (await commit([])) {
      $('info-dialog').close();

      notify(
        'All trials deleted. Existing calendar events must be removed in your calendar app.'
      );
    }
  }
};

$('trial-list').onclick = async e => {
  const b = e.target.closest('[data-action]');

  if (!b) {
    return;
  }

  const action = b.dataset.action,
    id = b.closest('[data-id]')?.dataset.id,
    t = trials.find(t => t.id === id);

  if (action === 'add') {
    return openForm();
  }

  if (action === 'demo') {
    if (window.Account?.user) {
      return notify('Sign out to explore the private demo.');
    }

    if (demo) {
      demo = false;

      try {
        trials = JSON.parse(localStorage.getItem(KEY) || '[]');
      } catch {
        trials = [];
      }
    } else {
      demo = true;

      trials = [
        ['Figma', 15, 'USD', 5],
        ['Spotify', 10.99, 'USD', 1.8],
        ['Notion', 12, 'USD', 9]
      ].map(([name, price, currency, d]) => ({
        id: crypto.randomUUID(),
        name,
        price,
        currency,
        deadline: new Date(Date.now() + d * L.DAY).toISOString(),
        frequency: 'monthly',
        provider: 'direct',
        url: '',
        status: 'active'
      }));
    }

    view = 'active';
    render();
    return;
  }

  if (!t) {
    return;
  }

  if (action === 'edit') {
    return openForm(t);
  }

  if (action === 'calendar') {
    download(
      'trialbloom-' + t.name.replace(/[^a-z0-9]/gi, '-') + '.ics',
      L.calendar(t),
      'text/calendar'
    );

    return notify(
      'Calendar downloaded. Import it and check that alerts are enabled. ' +
      'Remove old events if you edit the deadline.'
    );
  }

  if (action === 'auto') {
    return info(
      'Permission is only the first step',
      '<p>Automatic cancellation is not connected yet. ' +
      'We will only enable it for providers with a working supported integration.</p>' +
      '<p>You will approve the specific service and cancellation time, ' +
      'see the effect on trial access, and be able to revoke permission. ' +
      'Until then, use the cancellation page and calendar alerts.</p>'
    );
  }

  if (action === 'help') {
    return info(
      'Find the right cancellation page',
      '<p>For Apple purchases, open Settings → your name → Subscriptions. ' +
      'For Google Play purchases, open Payments & subscriptions → Subscriptions. ' +
      'For direct purchases, open the service’s billing settings.</p>' +
      '<p>Add the official cancellation URL using Edit. ' +
      'Opening a page does not cancel a subscription.</p>'
    );
  }

  if (action === 'delete') {
    if (
      confirm(
        'Delete ' + t.name + '? Calendar events must be removed separately.'
      )
    ) {
      await commit(trials.filter(x => x.id !== id));
    }

    return;
  }

  if (
    action === 'cancelled' &&
    !confirm(
      'Have you completed cancellation with the provider? ' +
      'This only records your confirmation.'
    )
  ) {
    return;
  }

  if (
    action === 'keep' &&
    !confirm(
      'Keep ' + t.name + ' and move it to history? ' +
      'Existing calendar alerts must be removed separately.'
    )
  ) {
    return;
  }

  const status = ({
    keep: 'kept',
    cancelled: 'cancelled',
    restore: 'active'
  })[action];

  if (
    status &&
    await commit(
      trials.map(x => x.id === id ? { ...x, status } : x)
    )
  ) {
    notify('Updated. Manage any previously imported events in your calendar app.');
  }
};

const mobilePrivacy = document.createElement('button');

mobilePrivacy.textContent = 'Manage my data';
mobilePrivacy.className = 'footer-privacy';
mobilePrivacy.onclick = () => document.getElementById("privacy").click();

document.querySelector('footer').append(mobilePrivacy);

render();
setInterval(render, 60000);