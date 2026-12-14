(() => {
  const navigation = document.querySelector('nav');

  const calendarButton = document.createElement('button');
  calendarButton.textContent = '▦ Google Calendar';
  calendarButton.type = 'button';

  navigation.append(calendarButton);

  async function request(path, method = 'GET') {
    const response = await fetch('/api/google' + path, {
      method,
      credentials: 'same-origin',

      headers: method === 'GET'
        ? {}
        : { 'Content-Type': 'application/json' },

      body: method === 'GET' ? undefined : '{}',
      signal: AbortSignal.timeout(120000),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error || 'Calendar request failed.'
      );
    }

    return data;
  }

  async function run(button, action) {
    button.disabled = true;

    try {
      await action();
    } catch (error) {
      notify(
        error.message || 'Google Calendar is unavailable.'
      );
    } finally {
      button.disabled = false;
    }
  }

  async function showCalendar() {
    if (!Account.ready) {
      return notify('Wait for your workspace to load.');
    }

    if (!Account.user) {
      notify(
        'Sign in to TrialBloom first, then open Google Calendar.'
      );

      Account.open();
      return;
    }

    const [state, saved] = await Promise.all([
      request('/status'),
      Account.api('/trials'),
    ]);

    info('Your Google Calendar', `
      <p id="google-status"></p>

      <p>
        Events go into a separate TrialBloom calendar.
        Changes are manual: use Add / update after editing a trial.
        Remove its Google event when you keep, cancel or delete a trial.
      </p>

      <div class="google-controls">
        <button class="primary" id="google-connect">
          Connect Google
        </button>

        <button class="secondary" id="google-disconnect">
          Disconnect
        </button>
      </div>

      <p class="hint">
        Calendar alerts and email reminders are separate.
        Disconnecting does not remove existing calendar events.
      </p>

      <div id="google-trials" class="google-trials"></div>
    `);

    document.getElementById('google-status').textContent =
      state.connected
        ? 'Connected to ' + state.email
        : 'Google is not connected.' +
          (
            state.email
              ? ' Reconnect using ' + state.email + '.'
              : ''
          );

    const connect =
      document.getElementById('google-connect');

    connect.textContent = state.connected
      ? 'Renew Google permission'
      : 'Connect Google';

    connect.onclick = () => run(connect, async () => {
      const data = await request('/connect', 'POST');
      window.location.assign(data.url);
    });

    const disconnect =
      document.getElementById('google-disconnect');

    disconnect.disabled = !state.connected;

    disconnect.onclick = () => {
      const confirmed = confirm(
        'Disconnect Google? Existing events and their alerts will remain. ' +
        'Remove them first if you no longer want them.'
      );

      if (!confirmed) return;

      run(disconnect, async () => {
        await request('/disconnect', 'POST');
        await showCalendar();

        notify(
          'Google access revoked. Existing calendar events remain.'
        );
      });
    };

    const current = new Map(
      saved.trials.map(trial => [trial.id, trial])
    );

    const linked = new Map(
      state.links.map(link => [link.trial_id, link])
    );

    // Include active trials and old links that may need removing.
    const ids = new Set([
      ...saved.trials
        .filter(trial =>
          trial.status === 'active' &&
          Date.parse(trial.deadline) > Date.now()
        )
        .map(trial => trial.id),

      ...linked.keys(),
    ]);

    const container =
      document.getElementById('google-trials');

    if (!ids.size) {
      container.textContent =
        'Add an active trial with a future deadline first.';
    }

    for (const id of ids) {
      const trial = current.get(id);
      const link = linked.get(id);

      const eligible =
        trial?.status === 'active' &&
        Date.parse(trial.deadline) > Date.now();

      const card = document.createElement('article');

      const title = document.createElement('strong');
      title.textContent = trial?.name || link.trial_name;

      const description = document.createElement('p');

      description.textContent = eligible
        ? 'Deadline: ' +
          new Date(trial.deadline).toLocaleString()
        : 'This trial is no longer active or has been deleted. Remove its event.';

      const actions = document.createElement('div');
      actions.className = 'google-controls';

      card.append(title, description, actions);

      if (eligible) {
        const add = document.createElement('button');
        add.className = 'secondary';

        add.textContent = link
          ? 'Update Google event'
          : 'Add to Google Calendar';

        add.disabled = !state.connected;

        add.onclick = () => run(add, async () => {
          await request(
            '/events/' + encodeURIComponent(id),
            'POST'
          );

          await showCalendar();

          notify(
            'Calendar event saved. Check the TrialBloom calendar in Google.'
          );
        });

        actions.append(add);
      }

      if (link) {
        const remove = document.createElement('button');

        remove.className = 'danger';
        remove.textContent = 'Remove Google event';
        remove.disabled = !state.connected;

        remove.onclick = () => {
          if (
            !confirm(
              'Remove this trial event from Google Calendar?'
            )
          ) {
            return;
          }

          run(remove, async () => {
            await request(
              '/events/' + encodeURIComponent(id),
              'DELETE'
            );

            await showCalendar();

            notify(
              'Google event removed. Your trial record is unchanged.'
            );
          });
        };

        actions.append(remove);

        if (link.event_url) {
          try {
            const url = new URL(link.event_url);

            const allowed =
              url.protocol === 'https:' &&
              [
                'www.google.com',
                'calendar.google.com',
              ].includes(url.hostname);

            if (allowed) {
              const open = document.createElement('a');

              open.href = url.href;
              open.target = '_blank';
              open.rel = 'noopener noreferrer';
              open.textContent = 'View event ↗';

              actions.append(open);
            }
          } catch {
            // Do not display an invalid event link.
          }
        }
      }

      container.append(card);
    }
  }

  calendarButton.onclick = () =>
    run(calendarButton, showCalendar);

  // Display the result after Google redirects back.
  const url = new URL(window.location.href);
  const result = url.searchParams.get('calendar');

  if (result) {
    const messages = {
      connected:
        'Google connected. Open Google Calendar in the sidebar.',

      denied:
        'Google permission was declined. No calendar was connected.',

      error:
        'Google connection failed. Check your setup and use the same Google account when reconnecting.',
    };

    notify(
      messages[result] || 'Google connection finished.'
    );

    url.searchParams.delete('calendar');

    history.replaceState(
      null,
      '',
      url.pathname + url.search + url.hash
    );
  }
})();