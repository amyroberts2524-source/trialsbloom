(function(root) {
  const DAY = 86400000;

  function safeURL(value) {
    try {
      const u = new URL(value);

      return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password
        ? u.href
        : '';
    } catch {
      return '';
    }
  }

  function reminders(deadline, now = Date.now()) {
    return [2, 1]
      .map(d => new Date(deadline).getTime() - d * DAY)
      .filter(t => t > now);
  }

  function escapeICS(s) {
    return String(s)
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function stamp(value) {
    return new Date(value)
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');
  }

  function calendar(t, now = Date.now()) {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//TrialBloom//Private trials//EN',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:' + t.id + '@trialbloom.local',
      'DTSTAMP:' + stamp(now),
      'DTSTART:' + stamp(t.deadline),
      'DTEND:' + stamp(new Date(t.deadline).getTime() + 900000),
      'SUMMARY:' + escapeICS('Cancel or keep: ' + t.name),
      'DESCRIPTION:' + escapeICS(
        'Review your ' + t.name + ' trial before the cancellation deadline. ' +
        (safeURL(t.url) || '')
      )
    ];

    for (const days of [2, 1]) {
      if (new Date(t.deadline).getTime() - days * DAY > now) {
        lines.push(
          'BEGIN:VALARM',
          'TRIGGER:-P' + days + 'D',
          'ACTION:DISPLAY',
          'DESCRIPTION:' + escapeICS(
            t.name + ' trial deadline in ' + days + ' day(s)'
          ),
          'END:VALARM'
        );
      }
    }

    lines.push('END:VEVENT', 'END:VCALENDAR');

    return lines
      .map(line => {
        let result = '';
        let chunk = '';
        let bytes = 0;

        for (const c of line) {
          const n = new TextEncoder().encode(c).length;

          if (bytes + n > 73) {
            result += chunk + '\r\n ';
            chunk = '';
            bytes = 1;
          }

          chunk += c;
          bytes += n;
        }

        return result + chunk;
      })
      .join('\r\n') + '\r\n';
  }

  const api = { DAY, safeURL, reminders, calendar };

  if (typeof module !== 'undefined') {
    module.exports = api;
  } else {
    root.TrialLogic = api;
  }
})(globalThis);