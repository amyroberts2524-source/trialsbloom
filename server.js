const { config } = require('./backend/config');
const { poolFor } = require('./backend/db');
const { store } = require('./backend/store');
const { mailer } = require('./backend/mail');
const { createApp } = require('./backend/app');

const settings = config();
const pool = poolFor(settings);

const app = createApp({
  config: settings,
  store: store(pool),
  mail: mailer(settings),
});

const server = app.listen(
  settings.port,
  settings.host,
  async (error) => {
    if (error) {
      if (error.code === 'EADDRINUSE') {
        console.error(
          `Port ${settings.port} is already in use. Close the other server or change PORT and APP_ORIGIN in .env.`
        );
      } else {
        console.error('Server could not start:', error.code);
      }

      await pool.end();
      process.exitCode = 1;
      return;
    }

    console.log(`TrialBloom: ${settings.origin}`);
    console.log(`Mail mode: ${settings.mode}`);
    console.log('Run npm run worker in a second terminal.');
  }
);

function stop() {
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);