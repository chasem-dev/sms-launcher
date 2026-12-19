// The launcher's ratings server: a Cloudflare Worker with a D1 database (schema.sql).
// Players rate mods and levels 1 to 5 stars, one vote each per Discord account
// (a vote again replaces their last). Discord only tells us who they are (scope identify);
// only a keyed hash of their Discord id is kept, never the id itself.
//
// Settings (Cloudflare: the Worker's Settings, Variables and Secrets):
//   DISCORD_CLIENT_ID      the Discord app's client id
//   DISCORD_CLIENT_SECRET  its client secret (a secret)
//   SECRET                 any long random text (a secret): signs sign-ins, hashes Discord ids
//   MIN_ACCOUNT_DAYS       optional, default 7: younger Discord accounts can't rate (fresh accounts made to vote again)
//
// Routes:
//   GET  /ratings                 {"mod:id": {"average": 4.2, "count": 13}, "level:id": ...}
//   GET  /login?state=S           to Discord's sign-in (S: 32-64 hex the launcher made)
//   GET  /callback?code=&state=   Discord back here: the sign-in kept for the launcher under S
//   GET  /session?state=S         the launcher picks it up once: {"token", "name"} (404 until then)
//   GET  /mine                    (Authorization: Bearer token) {"mod:id": 5, ...}
//   POST /rate {"item","stars"}   (Authorization: Bearer token) stars 1-5, 0 takes the vote back

const CATALOGS = {
  mod: 'https://raw.githubusercontent.com/chasem-dev/sms-launcher/main/mods.json',
  level: 'https://raw.githubusercontent.com/chasem-dev/sms-launcher/main/levels.json',
};
const TOKEN_DAYS = 365;
const LOGIN_MINUTES = 10;
const STATE = /^[0-9a-f]{32,64}$/;
const DISCORD_EPOCH = 1420070400000n;

const enc = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

async function makeToken(env, user, name, now) {
  const body = b64url(enc.encode(JSON.stringify({ u: user, n: name, e: now + TOKEN_DAYS * 86400000 })));
  return `${body}.${await hmac(env.SECRET, body)}`;
}
async function readToken(env, request, now) {
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(request.headers.get('Authorization') || '');
  if (!match || await hmac(env.SECRET, match[1]) !== match[2]) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(unb64url(match[1])));
    return typeof data.u === 'string' && data.e > now ? data : null;
  } catch (_) { return null; }
}

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...extra } });
const page = (text, status = 200) => new Response(`<!doctype html><meta charset="utf-8"><title>SMS Launcher</title><body style="font:16px sans-serif;text-align:center;padding:60px">${text}</body>`, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

// The mods and levels the launcher offers (an item must be one of them), read at most every 10 minutes.
let known = null, knownAt = 0;
async function catalogIds(fetcher, now) {
  if (known && now - knownAt < 600000) return known;
  const ids = new Set();
  for (const [kind, url] of Object.entries(CATALOGS)) {
    const response = await fetcher(url, { cf: { cacheTtl: 300 } });
    if (!response.ok) throw new Error(`${kind} list: HTTP ${response.status}`);
    for (const entry of await response.json()) if (entry && typeof entry.id === 'string') ids.add(`${kind}:${entry.id}`);
  }
  known = ids; knownAt = now;
  return ids;
}

async function handle(request, env, { fetcher = fetch, now = Date.now() } = {}) {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname}`;
  const callback = `${url.origin}/callback`;

  if (route === 'GET /ratings') {
    const { results } = await env.DB.prepare('SELECT item, AVG(stars) AS average, COUNT(*) AS count FROM votes GROUP BY item').all();
    const out = {};
    for (const row of results) out[row.item] = { average: Math.round(row.average * 10) / 10, count: row.count };
    return json(out, 200, { 'Cache-Control': 'public, max-age=60' });
  }

  if (route === 'GET /login') {
    const state = url.searchParams.get('state') || '';
    if (!STATE.test(state)) return page('This sign-in link is not from the launcher.', 400);
    const to = new URL('https://discord.com/oauth2/authorize');
    to.search = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: callback, state, prompt: 'none' });
    return Response.redirect(to.toString(), 302);
  }

  if (route === 'GET /callback') {
    const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '';
    if (!STATE.test(state) || !code) return page('Sign-in cancelled. You can close this page.', 400);
    const tokenResponse = await fetcher('https://discord.com/api/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: callback }),
    });
    if (!tokenResponse.ok) return page('Discord did not accept the sign-in. Try again from the launcher.', 502);
    const { access_token: access } = await tokenResponse.json();
    const userResponse = await fetcher('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${access}` } });
    if (!userResponse.ok) return page('Discord did not say who you are. Try again from the launcher.', 502);
    const discord = await userResponse.json();
    if (!/^\d{1,25}$/.test(String(discord.id))) return page('Discord did not say who you are. Try again from the launcher.', 502);
    const created = Number((BigInt(discord.id) >> 22n) + DISCORD_EPOCH);
    const days = Number(env.MIN_ACCOUNT_DAYS ?? 7);
    if (now - created < days * 86400000) return page(`Your Discord account must be at least ${days} days old to rate.`, 403);
    const name = String(discord.global_name || discord.username || 'Discord user').slice(0, 40);
    const token = await makeToken(env, await hmac(env.SECRET, `discord:${discord.id}`), name, now);
    await env.DB.prepare('DELETE FROM logins WHERE at < ?').bind(now - LOGIN_MINUTES * 60000).run();
    await env.DB.prepare('INSERT OR REPLACE INTO logins (state, token, name, at) VALUES (?, ?, ?, ?)').bind(state, token, name, now).run();
    return page(`Signed in as ${name.replace(/[<>&"]/g, '')}. You can close this page and go back to the launcher.`);
  }

  if (route === 'GET /session') {
    const state = url.searchParams.get('state') || '';
    if (!STATE.test(state)) return json({ error: 'bad state' }, 400);
    const row = await env.DB.prepare('SELECT token, name, at FROM logins WHERE state = ?').bind(state).first();
    if (!row || now - row.at > LOGIN_MINUTES * 60000) return json({ error: 'not signed in yet' }, 404);
    await env.DB.prepare('DELETE FROM logins WHERE state = ?').bind(state).run();
    return json({ token: row.token, name: row.name });
  }

  if (route === 'GET /mine' || route === 'POST /rate') {
    const who = await readToken(env, request, now);
    if (!who) return json({ error: 'Sign in with Discord again.' }, 401);
    if (route === 'GET /mine') {
      const { results } = await env.DB.prepare('SELECT item, stars FROM votes WHERE user = ?').bind(who.u).all();
      return json(Object.fromEntries(results.map(row => [row.item, row.stars])));
    }
    let body;
    try { body = await request.json(); } catch (_) { return json({ error: 'bad request' }, 400); }
    const item = String(body?.item || ''), stars = body?.stars;
    if (!Number.isInteger(stars) || stars < 0 || stars > 5) return json({ error: 'Stars are 1 to 5.' }, 400);
    if (!(await catalogIds(fetcher, now)).has(item)) return json({ error: 'That is not a mod or level the launcher offers.' }, 400);
    if (stars === 0) await env.DB.prepare('DELETE FROM votes WHERE item = ? AND user = ?').bind(item, who.u).run();
    else await env.DB.prepare('INSERT INTO votes (item, user, stars, at) VALUES (?, ?, ?, ?) ON CONFLICT (item, user) DO UPDATE SET stars = excluded.stars, at = excluded.at').bind(item, who.u, stars, now).run();
    const row = await env.DB.prepare('SELECT AVG(stars) AS average, COUNT(*) AS count FROM votes WHERE item = ?').bind(item).first();
    return json({ item, stars, average: row.count ? Math.round(row.average * 10) / 10 : 0, count: row.count });
  }

  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) { return json({ error: 'The ratings server failed.' }, 500); }
  },
};
export { handle };
