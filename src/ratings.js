'use strict';

// Ratings of mods and levels (1 to 5 stars), kept by the launcher's ratings server (ratings/worker.mjs).
// Players sign in with Discord to rate: one vote each per Discord account. Where the server is comes
// from ratings.json on main ({"url": "https://..."}), so it can be set or moved without a release;
// with no url there, ratings are not shown.

const crypto = require('node:crypto');

const LIST = 'https://raw.githubusercontent.com/chasem-dev/sms-launcher/main/ratings.json';
const HTTPS = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[^\s?#]*)?$/;

function listUrl(env = process.env) { return env.SMS_RATINGS_LIST_URL || LIST; }

// The server's address, or '' when there is none yet.
async function serverUrl(fetch, { env = process.env } = {}) {
  if (env.SMS_RATINGS_URL) return env.SMS_RATINGS_URL.replace(/\/+$/, '');
  const response = await fetch(listUrl(env), { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`The ratings list: HTTP ${response.status}`);
  const url = String((await response.json())?.url || '').trim();
  return HTTPS.test(url) ? url.replace(/\/+$/, '') : '';
}

const item = (kind, id) => `${kind === 'level' ? 'level' : 'mod'}:${id}`;

async function call(fetch, url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  let data = null;
  try { data = await response.json(); } catch (_) {}
  if (!response.ok) {
    const error = new Error(data?.error || `The ratings server: HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

// Every rated item's average and count: {"mod:id": {average, count}}.
function summary(fetch, base) { return call(fetch, `${base}/ratings`, { cache: 'no-cache' }); }
// The signed-in player's own votes: {"mod:id": stars}.
function mine(fetch, base, token) { return call(fetch, `${base}/mine`, { headers: { Authorization: `Bearer ${token}` } }); }
function rate(fetch, base, token, kind, id, stars) {
  if (!Number.isInteger(stars) || stars < 0 || stars > 5) throw new Error('Stars are 1 to 5.');
  return call(fetch, `${base}/rate`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ item: item(kind, id), stars }),
  });
}

// Signing in: the launcher opens loginUrl in the browser, and asks the server for the
// finished sign-in under the same state until the player is back from Discord.
function newState() { return crypto.randomBytes(20).toString('hex'); }
function loginUrl(base, state) { return `${base}/login?state=${state}`; }
async function waitForSession(fetch, base, state, { tries = 150, wait = 2000, sleep = ms => new Promise(done => setTimeout(done, ms)), cancelled = () => false } = {}) {
  for (let i = 0; i < tries && !cancelled(); i++) {
    try { return await call(fetch, `${base}/session?state=${state}`, { cache: 'no-store' }); }
    catch (error) { if (error.status !== 404) throw error; }
    await sleep(wait);
  }
  return null;
}

module.exports = { listUrl, serverUrl, item, summary, mine, rate, newState, loginUrl, waitForSession };
