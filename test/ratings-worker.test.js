'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Cloudflare D1's API over an in-memory SQLite database.
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'ratings', 'schema.sql'), 'utf8'));
  return {
    prepare(sql) {
      let args = [];
      const statement = {
        bind(...values) { args = values; return statement; },
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
        async run() { db.prepare(sql).run(...args); return {}; },
      };
      return statement;
    },
  };
}

const DAY = 86400000;
const now = Date.UTC(2026, 11, 17);
const snowflake = created => String((BigInt(created) - 1420070400000n) << 22n);

function discord(users) {
  return async (url, options = {}) => {
    if (url.endsWith('mods.json')) return Response.json([{ id: 'christmas-additions' }]);
    if (url.endsWith('levels.json')) return Response.json([{ id: 'level-pack' }]);
    if (url === 'https://discord.com/api/oauth2/token') {
      const form = new URLSearchParams(options.body);
      assert.equal(form.get('client_secret'), 'shh');
      assert.equal(form.get('redirect_uri'), 'https://ratings.test/callback');
      return users[form.get('code')] ? Response.json({ access_token: form.get('code') }) : new Response('no', { status: 400 });
    }
    if (url === 'https://discord.com/api/users/@me') return Response.json(users[options.headers.Authorization.slice(7)]);
    throw new Error(`unexpected ${url}`);
  };
}

test('the ratings server keeps one vote per Discord account and refuses new accounts and unknown items', async () => {
  const { handle } = await import('../ratings/worker.mjs');
  const env = { DB: d1(), DISCORD_CLIENT_ID: '123', DISCORD_CLIENT_SECRET: 'shh', SECRET: 'a-long-secret' };
  const fetcher = discord({
    old: { id: snowflake(now - 400 * DAY), username: 'allebale', global_name: 'Allebale' },
    other: { id: snowflake(now - 50 * DAY), username: 'someone' },
    fresh: { id: snowflake(now - 2 * DAY), username: 'alt' },
  });
  const call = (method, route, { token, body } = {}) => handle(new Request(`https://ratings.test${route}`, {
    method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body),
  }), env, { fetcher, now });
  const signIn = async (code, state) => {
    const login = await call('GET', `/login?state=${state}`);
    assert.equal(login.status, 302);
    const to = new URL(login.headers.get('Location'));
    assert.equal(to.origin + to.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(to.searchParams.get('scope'), 'identify');
    assert.equal(to.searchParams.get('state'), state);
    assert.equal((await call('GET', `/session?state=${state}`)).status, 404); // not back from Discord yet
    const back = await call('GET', `/callback?code=${code}&state=${state}`);
    if (back.status !== 200) return { status: back.status, text: await back.text() };
    const session = await call('GET', `/session?state=${state}`);
    assert.equal(session.status, 200);
    assert.equal((await call('GET', `/session?state=${state}`)).status, 404); // picked up once
    return session.json();
  };

  assert.equal((await call('GET', '/login?state=nope')).status, 400);
  const me = await signIn('old', 'a'.repeat(32));
  assert.equal(me.name, 'Allebale');
  const young = await signIn('fresh', 'b'.repeat(32));
  assert.equal(young.status, 403);
  assert.match(young.text, /7 days old/);

  assert.equal((await call('POST', '/rate', { body: { item: 'mod:christmas-additions', stars: 5 } })).status, 401);
  assert.equal((await call('POST', '/rate', { token: me.token + 'x', body: { item: 'mod:christmas-additions', stars: 5 } })).status, 401);
  assert.equal((await call('POST', '/rate', { token: me.token, body: { item: 'mod:nothing', stars: 5 } })).status, 400);
  assert.equal((await call('POST', '/rate', { token: me.token, body: { item: 'level:level-pack', stars: 6 } })).status, 400);

  await call('POST', '/rate', { token: me.token, body: { item: 'mod:christmas-additions', stars: 5 } });
  let result = await (await call('POST', '/rate', { token: me.token, body: { item: 'mod:christmas-additions', stars: 3 } })).json();
  assert.deepEqual([result.average, result.count], [3, 1]); // again: replaced, not added
  const other = await signIn('other', 'c'.repeat(40));
  result = await (await call('POST', '/rate', { token: other.token, body: { item: 'mod:christmas-additions', stars: 4 } })).json();
  assert.deepEqual([result.average, result.count], [3.5, 2]);
  await call('POST', '/rate', { token: other.token, body: { item: 'level:level-pack', stars: 4 } });
  assert.deepEqual(await (await call('GET', '/mine', { token: other.token })).json(), { 'mod:christmas-additions': 4, 'level:level-pack': 4 });
  await call('POST', '/rate', { token: other.token, body: { item: 'level:level-pack', stars: 0 } }); // taken back
  assert.deepEqual(await (await call('GET', '/ratings')).json(), { 'mod:christmas-additions': { average: 3.5, count: 2 } });
});

test('the launcher finds the ratings server in ratings.json, signs in by polling, and rates', async () => {
  const ratings = require('../src/ratings');
  const answers = { list: { url: 'https://sms-ratings.example.workers.dev/' } };
  const seen = [];
  let polls = 0;
  const fetch = async (url, options = {}) => {
    seen.push([options.method || 'GET', url, options.body]);
    if (url === ratings.listUrl({})) return Response.json(answers.list);
    if (url.includes('/session?')) return ++polls < 3 ? Response.json({ error: 'not yet' }, { status: 404 }) : Response.json({ token: 't.s', name: 'Allebale' });
    if (url.endsWith('/rate')) return Response.json({ ok: true });
    if (url.endsWith('/mine')) return Response.json({ error: 'Sign in with Discord again.' }, { status: 401 });
    throw new Error(url);
  };
  const base = await ratings.serverUrl(fetch, { env: {} });
  assert.equal(base, 'https://sms-ratings.example.workers.dev');
  answers.list = { url: '' };
  assert.equal(await ratings.serverUrl(fetch, { env: {} }), '');
  answers.list = { url: 'http://insecure.example' };
  assert.equal(await ratings.serverUrl(fetch, { env: {} }), '');
  assert.equal(await ratings.serverUrl(fetch, { env: { SMS_RATINGS_URL: 'https://local.test/' } }), 'https://local.test');

  const state = ratings.newState();
  assert.match(state, /^[0-9a-f]{40}$/);
  assert.equal(ratings.loginUrl(base, state), `${base}/login?state=${state}`);
  assert.deepEqual(await ratings.waitForSession(fetch, base, state, { sleep: async () => {} }), { token: 't.s', name: 'Allebale' });
  assert.equal(polls, 3);

  await ratings.rate(fetch, base, 't.s', 'level', 'level-pack', 4);
  assert.deepEqual(JSON.parse(seen.at(-1)[2]), { item: 'level:level-pack', stars: 4 });
  assert.throws(() => ratings.rate(fetch, base, 't.s', 'mod', 'x', 7), /1 to 5/);
  await assert.rejects(ratings.mine(fetch, base, 'old'), error => error.status === 401);
});
