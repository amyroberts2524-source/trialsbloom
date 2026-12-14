const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  L = require('./logic.js');

const now = Date.parse('2026-10-27T10:00:00Z');

test('alerts occur exactly 48 and 24 hours before deadline', () =>
  assert.deepEqual(L.reminders(now + 3 * L.DAY, now), [
    now + L.DAY,
    now + 2 * L.DAY
  ])
);

test('late trials omit past alerts', () => {
  assert.equal(L.reminders(now + 1.5 * L.DAY, now).length, 1);
  assert.equal(L.reminders(now + L.DAY / 2, now).length, 0);
});

test('reject executable URLs and embedded credentials', () => {
  assert.equal(L.safeURL('javascript:alert(1)'), '');
  assert.equal(L.safeURL('https://user:secret@example.com'), '');
  assert.equal(
    L.safeURL('https://example.com/billing'),
    'https://example.com/billing'
  );
});

test('calendar exports UTC times and both alerts', () => {
  const s = L.calendar(
    {
      id: 'test',
      name: 'Trial, Plus',
      deadline: now + 3 * L.DAY,
      url: ''
    },
    now
  );

  assert.match(s, /DTSTART:20261030T100000Z/);
  assert.match(s, /TRIGGER:-P2D/);
  assert.match(s, /TRIGGER:-P1D/);
  assert.ok(s.includes('Trial\\, Plus'));
});

test('past deadlines produce no misleading alarms', () =>
  assert.ok(
    !L.calendar(
      {
        id: 'test',
        name: 'Past',
        deadline: now - 1,
        url: ''
      },
      now
    ).includes('VALARM')
  )
);