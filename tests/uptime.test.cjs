const test = require('node:test');
const assert = require('node:assert/strict');
const {probe} = require('../scripts/uptime.cjs');
test('retry cold starts without accepting partial readiness', async () => {
  const events = [null, new Response('', {status: 503}), Response.json({status: 'ready'})];
  const delays = [];
  await probe(async () => events.shift(), async ms => delays.push(ms));
  assert.deepEqual(delays, [5000, 10000]);
  await assert.rejects(probe(async () => Response.json({status: 'ok'})), /Invalid/);
  await assert.rejects(probe(async () => new Response('', {status: 403})), /403/);
  await assert.rejects(probe(async () => new Response('', {status: 429, headers:{'retry-after':'90'}})), /defer/);
});
