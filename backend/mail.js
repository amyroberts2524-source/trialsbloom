function mailer(config, fetcher = fetch) {
  return {
    async send(message, key) {
      if (config.mode === 'console') {
        console.log(
          '\n[LOCAL TEST EMAIL — NOT SENT]\nTo: ' + message.to +
          '\nSubject: ' + message.subject +
          '\n' + message.text + '\n'
        );

        return {
          id: 'local-' + key,
          simulated: true
        };
      }

      const response = await fetcher('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + config.apiKey,
          'Content-Type': 'application/json',
          'Idempotency-Key': key
        },
        body: JSON.stringify({
          from: config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text
        }),
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        const e = Error('Email provider rejected request');

        e.code = 'MAIL_HTTP_' + response.status;
        e.retryable = response.status === 429 || response.status >= 500;

        throw e;
      }

      const data = await response.json();

      if (!data.id) {
        throw Error('Missing email receipt');
      }

      return {
        id: data.id,
        simulated: false
      };
    }
  };
}

module.exports = { mailer };