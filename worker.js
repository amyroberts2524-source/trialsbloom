const { config } = require('./backend/config'),
  { poolFor } = require('./backend/db'),
  { mailer } = require('./backend/mail'),
  { runOnce } = require('./backend/runner');

const c = config(),
  pool = poolFor(c),
  mail = mailer(c);

let stopped = false, wake;

async function run() {
  console.log('TrialBloom reminder worker · ' + c.mode);

  while (!stopped) {
    try {
      await runOnce({ pool, mail, config: c });
    } catch (e) {
      console.error('Worker cycle failed:', e.code || e.name);
    }

    if (!stopped)
      await new Promise(r => {
        const timer = setTimeout(r, c.interval);

        wake = () => {
          clearTimeout(timer);
          r();
        };
      });
  }

  await pool.end();
}

function stop() {
  stopped = true;
  wake?.();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);

run();