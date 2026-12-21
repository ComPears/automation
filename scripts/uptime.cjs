// Standalone check for a scheduler independent of GitHub Actions. No credentials.
const { setTimeout: sleep } = require('node:timers/promises');
async function probe(send = fetch, wait = sleep) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await send('https://compear-backend.onrender.com/health/ready', {
        signal: AbortSignal.timeout(30000), redirect: 'error',
      });
    } catch {
      if (attempt === 2) throw Error('Readiness request failed');
    }
    if (response?.ok) {
      if ((await response.json())?.status !== 'ready') throw Error('Invalid readiness response');
      return;
    }
    if (response) {
      await response.body?.cancel();
      if (![408, 429, 500, 502, 503, 504].includes(response.status) || attempt === 2)
        throw Error('Readiness returned HTTP ' + response.status);
    }
    const header = response?.headers.get('retry-after');
    const seconds = header && (Number(header) || (Date.parse(header) - Date.now()) / 1000);
    if (seconds > 20) throw Error('Rate limited; defer to next interval');
    await wait(Math.max(5 * (attempt + 1), seconds || 0) * 1000);
  }
}
module.exports = { probe };
if (require.main === module) probe().then(() => console.log('Backend ready')).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
