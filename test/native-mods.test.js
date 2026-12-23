'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mods = require('../src/native-mods');
const { zip } = require('./zip-fixture');

function temporary(t, prefix = 'sms-native-mods-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const MOD_INI = 'id = seamless-episodes\nname = Seamless Episodes\nversion = 1.0.0\nlibrary = seamless_episodes\n';
const ENTRY = mods.catalog().find(entry => entry.id === 'seamless-episodes');

function releaseZip(ini = MOD_INI, extra = []) {
  return zip([
    { name: 'seamless-episodes/', data: Buffer.alloc(0) },
    { name: 'seamless-episodes/mod.ini', data: Buffer.from(ini), deflate: true },
    { name: 'seamless-episodes/bin/linux-x86_64/seamless_episodes.so', data: Buffer.from('ELF') },
    ...extra
  ]);
}

function gameRoot(t, minor) {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, 'sdk', 'include'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sdk', 'include', 'sms_mod.h'), `#define SMS_MOD_API_MAJOR 1\n#define SMS_MOD_API_MINOR ${minor}\n`);
  return root;
}

test('the catalog names Seamless Episodes, its repository and the mod API it needs', () => {
  assert.equal(ENTRY.repository, 'chasem-dev/sms-seamless-episodes');
  assert.equal(ENTRY.api, '1.4');
  for (const entry of mods.catalog()) assert.match(entry.id, /^[a-z0-9.-]+$/);
});

test('the game\'s settings folder is found as the game finds it', () => {
  assert.equal(mods.dataRoot({ SMS_NATIVE_MODS_DATA: '/d', XDG_DATA_HOME: '/x' }, 'linux'), '/d');
  assert.equal(mods.dataRoot({ XDG_DATA_HOME: '/x', HOME: '/h' }, 'linux'), path.join('/x', 'sms-port', 'mods'));
  assert.equal(mods.dataRoot({ APPDATA: 'C:/A', HOME: '/h' }, 'win32'), path.join('C:/A', 'sms-port', 'mods'));
  assert.equal(mods.dataRoot({ APPDATA: 'C:/A', HOME: '/h' }, 'linux'), path.join('/h', '.local', 'share', 'sms-port', 'mods'));
});

test('switching a mod off and on writes the game\'s own list, keeping what else it has', t => {
  const data = temporary(t);
  const env = { SMS_NATIVE_MODS_DATA: data };
  fs.writeFileSync(path.join(data, 'native-mods.ini'), '# native mods switched off in the Mods menu (F1)\noff = lua;other\n');
  assert.equal(mods.isEnabled('seamless-episodes', env), true);
  mods.setEnabled('seamless-episodes', false, env);
  assert.deepEqual(mods.offList(env), ['lua', 'other', 'seamless-episodes']);
  assert.match(fs.readFileSync(path.join(data, 'native-mods.ini'), 'utf8'), /^# native mods switched off in the Mods menu \(F1\)\noff = lua;other;seamless-episodes\n$/);
  mods.setEnabled('seamless-episodes', true, env);
  assert.deepEqual(mods.offList(env), ['lua', 'other']);
  assert.throws(() => mods.setEnabled('../x', false, env), /not a mod/);
});

test('a game folder\'s mod API comes from its SDK header, and decides what it runs', t => {
  assert.deepEqual(mods.gameApi(gameRoot(t, 4)), { major: 1, minor: 4 });
  assert.equal(mods.gameApi(temporary(t)), null);
  assert.equal(mods.supports({ major: 1, minor: 4 }, '1.4'), true);
  assert.equal(mods.supports({ major: 1, minor: 6 }, '1.4'), true);
  assert.equal(mods.supports({ major: 1, minor: 3 }, '1.4'), false);
  assert.equal(mods.supports({ major: 2, minor: 0 }, '1.4'), false);
  assert.equal(mods.supports(null, '1.4'), false);
  assert.equal(mods.supports(null, ''), true);
});

test('a release zip installs the mod\'s folder only, with its release noted', t => {
  const userData = temporary(t);
  const done = mods.installZip(userData, ENTRY, releaseZip(MOD_INI, [{ name: 'README.md', data: Buffer.from('x') }]), { tag: 'v1.0.0', asset: 'seamless-episodes-1.0.0.zip' });
  assert.equal(done.version, '1.0.0');
  const dir = path.join(mods.directory(userData), 'seamless-episodes');
  assert.equal(fs.readFileSync(path.join(dir, 'bin', 'linux-x86_64', 'seamless_episodes.so'), 'utf8'), 'ELF');
  assert.equal(fs.existsSync(path.join(mods.directory(userData), 'README.md')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.release.json'), 'utf8')).tag, 'v1.0.0');
  assert.deepEqual(mods.installed(userData).map(mod => [mod.id, mod.version]), [['seamless-episodes', '1.0.0']]);
  // an update replaces it
  mods.installZip(userData, ENTRY, releaseZip(MOD_INI.replace('1.0.0', '1.1.0')), { tag: 'v1.1.0' });
  assert.deepEqual(mods.installed(userData).map(mod => mod.version), ['1.1.0']);
  assert.deepEqual(fs.readdirSync(mods.directory(userData)), ['seamless-episodes']);
  // a level hack the launcher downloaded into its levels folder is kept through an update; a patch of the mod's own isn't
  const levels = path.join(dir, 'levels');
  fs.mkdirSync(levels, { recursive: true });
  fs.writeFileSync(path.join(levels, 'hack.xdelta'), 'downloaded'); fs.writeFileSync(path.join(levels, 'hack.xdelta.link'), 'abc\n');
  fs.writeFileSync(path.join(levels, 'own.xdelta'), 'old own');
  mods.installZip(userData, ENTRY, releaseZip(MOD_INI.replace('1.0.0', '1.2.0')), { tag: 'v1.2.0' });
  assert.deepEqual(fs.readdirSync(levels).sort(), ['hack.xdelta', 'hack.xdelta.link']);
  assert.equal(fs.readFileSync(path.join(levels, 'hack.xdelta'), 'utf8'), 'downloaded');
});

test('a zip made on Windows, with \\ in its paths and folders, installs too', t => {
  const userData = temporary(t);
  const windows = zip([
    { name: 'seamless-episodes\\', data: Buffer.alloc(0) },
    { name: 'seamless-episodes\\bin\\', data: Buffer.alloc(0) },
    { name: 'seamless-episodes\\mod.ini', data: Buffer.from(MOD_INI), deflate: true },
    { name: 'seamless-episodes\\bin\\linux-x86_64\\seamless_episodes.so', data: Buffer.from('ELF') },
  ]);
  mods.installZip(userData, ENTRY, windows, {});
  const dir = path.join(mods.directory(userData), 'seamless-episodes');
  assert.equal(fs.readFileSync(path.join(dir, 'bin', 'linux-x86_64', 'seamless_episodes.so'), 'utf8'), 'ELF');
  assert.equal(mods.installed(userData)[0].version, '1.0.0');
});

test('a zip that is not the mod, or reaches outside its folder, leaves the installed one alone', t => {
  const userData = temporary(t);
  mods.installZip(userData, ENTRY, releaseZip(), {});
  assert.throws(() => mods.installZip(userData, ENTRY, releaseZip(MOD_INI.replace('id = seamless-episodes', 'id = other')), {}), /not Seamless Episodes/);
  assert.throws(() => mods.installZip(userData, ENTRY, releaseZip(MOD_INI, [{ name: 'seamless-episodes/../../evil', data: Buffer.from('x') }]), {}), /outside/);
  assert.throws(() => mods.installZip(userData, ENTRY, Buffer.from('not a zip'), {}), /not a zip/);
  assert.deepEqual(fs.readdirSync(mods.directory(userData)), ['seamless-episodes']);
  assert.equal(mods.installed(userData)[0].version, '1.0.0');
  mods.remove(userData, 'seamless-episodes');
  assert.deepEqual(mods.installed(userData), []);
});

test('the game is told of the launcher\'s mods only when it has some and a mod API that reads the list', t => {
  const userData = temporary(t);
  const root = gameRoot(t, 4);
  assert.deepEqual(mods.environment(root, userData), {});
  mods.installZip(userData, ENTRY, releaseZip(), {});
  assert.deepEqual(mods.environment(root, userData), { SMS_NATIVE_MODS_DIR: `${path.join(root, 'mods')};${mods.directory(userData)}` });
  assert.deepEqual(mods.environment(gameRoot(t, 3), userData), {});
});

test('the newest release is downloaded from GitHub and installed', async t => {
  const userData = temporary(t);
  const asked = [];
  const fetch = async url => {
    asked.push(url);
    if (url.startsWith('https://api.github.com/'))
      return { ok: true, status: 200, json: async () => ({ tag_name: 'v1.2.0', assets: [{ name: 'notes.txt' }, { name: 'seamless-episodes-1.2.0.zip', size: 100, browser_download_url: 'https://example.invalid/se.zip' }] }) };
    const data = releaseZip(MOD_INI.replace('1.0.0', '1.2.0'));
    return { ok: true, status: 200, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.length) };
  };
  const done = await mods.download(userData, ENTRY, fetch);
  assert.deepEqual(asked, ['https://api.github.com/repos/chasem-dev/sms-seamless-episodes/releases/latest', 'https://example.invalid/se.zip']);
  assert.equal(done.version, '1.2.0');
  await assert.rejects(mods.latestRelease(ENTRY, async () => ({ ok: false, status: 404 })), /no release yet/);
});

test('a release says the mod API it is made for in its zip\'s name or a line of its notes', () => {
  const zip = name => ({ assets: [{ name }] });
  assert.deepEqual(mods.releaseApi(zip('fludd-weapons-1.3.2-api1.8.zip')), { major: 1, minor: 8 });
  assert.deepEqual(mods.releaseApi(zip('first-person-1.3.0_API1.10.zip')), { major: 1, minor: 10 });
  assert.deepEqual(mods.releaseApi({ assets: [], body: 'Rebuilt.\n\n**Mod API: 1.8**\n' }), { major: 1, minor: 8 });
  assert.deepEqual(mods.releaseApi({ assets: [], body: '- Mod API: 1.7' }), { major: 1, minor: 7 });
  // Mentions in a sentence are not a statement.
  assert.equal(mods.releaseApi({ assets: [], body: 'Needs the Beta game (Mod API 1.8 beta 2 or newer). On the stable game (Mod API: 1.7), use v1.0.3.' }), null);
  assert.equal(mods.releaseApi(zip('fludd-weapons-1.3.2.zip')), null);
});

test('mods.json may pin a release of a mod for each mod API; bad pins are dropped', () => {
  const [entry] = mods.normalizeCatalog([{ id: 'w', repository: 'a/w', api: '1.7', releases: { '1.7': 'v1.0.3', '1.8': 'v1.3.2', 'x': 'v9', '1.9': '../evil', '2.0': 3 } }]);
  assert.deepEqual(entry.releases, { '1.7': 'v1.0.3', '1.8': 'v1.3.2' });
  assert.equal('releases' in mods.normalizeCatalog([{ id: 'w', repository: 'a/w', releases: ['v1'] }])[0], false);
});

test('the release downloaded is the one made for the highest mod API the game has', async () => {
  const at = (tag, date, extra = {}) => ({ tag_name: tag, published_at: date, assets: [{ name: `w-${tag}.zip`, size: 1, browser_download_url: `https://example.invalid/${tag}.zip` }], ...extra });
  const LIST = [
    at('v1.4.0', '2026-11-20', { prerelease: true, assets: [{ name: 'w-1.4.0-api1.9.zip', size: 1, browser_download_url: 'https://example.invalid/v1.4.0.zip' }] }),
    at('v1.3.2', '2026-11-16', { prerelease: true }),
    at('v1.3.1', '2026-11-15', { prerelease: true, body: 'Mod API: 1.8' }),
    at('v1.0.4', '2026-11-14', { draft: true, body: 'Mod API: 1.8' }),
    at('v1.0.3', '2026-11-08'),
  ];
  const github = (list = LIST, latest = 'v1.0.3') => {
    const asked = [];
    const fetch = async url => {
      asked.push(url.replace('https://api.github.com/repos/a/w/', ''));
      const tag = /releases\/tags\/(.+)$/.exec(url)?.[1];
      const body = url.includes('releases?') ? list : url.endsWith('/latest') ? list.find(r => r.tag_name === latest)
        : tag ? (list.find(r => r.tag_name === tag) || at(tag, '2026-01-01')) : null;
      return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404 };
    };
    return { fetch, asked };
  };
  const entry = (releases) => ({ id: 'w', name: 'W', repository: 'a/w', ...(releases ? { releases } : {}) });
  const api = minor => ({ major: 1, minor });
  // Without the game's API: Latest, as before.
  let gh = github();
  assert.equal((await mods.latestRelease(entry(), gh.fetch)).tag, 'v1.0.3');
  assert.deepEqual(gh.asked, ['releases/latest']);
  // A 1.8 game: the newest release saying 1.8 (not the draft, nor the 1.9 one).
  gh = github();
  assert.equal((await mods.latestRelease(entry(), gh.fetch, { api: api(8) })).tag, 'v1.3.1');
  assert.equal((await mods.latestRelease(entry(), github().fetch, { api: api(9) })).tag, 'v1.4.0');
  // A pin for 1.8 that is newer than what the releases say wins on the date; one for 1.7 does not on a 1.8 game.
  assert.equal((await mods.latestRelease(entry({ '1.7': 'v1.0.3', '1.8': 'v1.3.2' }), github().fetch, { api: api(8) })).tag, 'v1.3.2');
  assert.equal((await mods.latestRelease(entry({ '1.7': 'v1.0.3', '1.8': 'v1.3.2' }), github().fetch, { api: api(7) })).tag, 'v1.0.3');
  // A pinned tag older than the list is asked for by name.
  gh = github(LIST.slice(0, 1));
  assert.equal((await mods.latestRelease(entry({ '1.8': 'v0.9.0' }), gh.fetch, { api: api(8) })).tag, 'v0.9.0');
  assert.deepEqual(gh.asked, ['releases?per_page=30', 'releases/tags/v0.9.0']);
  // Nothing says or pins one for this game: Latest.
  gh = github(LIST.filter(r => !r.body && !r.assets[0].name.includes('api')));
  assert.equal((await mods.latestRelease(entry(), gh.fetch, { api: api(8) })).tag, 'v1.0.3');
  assert.deepEqual(gh.asked, ['releases?per_page=30', 'releases/latest']);
});

test('GitHub briefly down or a dropped download is asked again; a missing release is not', async t => {
  const userData = temporary(t);
  const asked = [];
  const fetch = async url => {
    asked.push(url);
    const tries = asked.filter(seen => seen === url).length;
    if (url.startsWith('https://api.github.com/')) {
      if (tries === 1) return { ok: false, status: 502 };
      return { ok: true, status: 200, json: async () => ({ tag_name: 'v1.2.0', assets: [{ name: 'seamless-episodes-1.2.0.zip', size: 100, browser_download_url: 'https://example.invalid/se.zip' }] }) };
    }
    if (tries === 1) throw new TypeError('fetch failed');
    const data = releaseZip(MOD_INI.replace('1.0.0', '1.2.0'));
    return { ok: true, status: 200, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.length) };
  };
  const waits = [];
  const done = await mods.download(userData, ENTRY, fetch, { wait: async ms => waits.push(ms) });
  assert.equal(done.version, '1.2.0');
  assert.equal(asked.length, 4);
  assert.equal(waits.length, 2);
  let calls = 0;
  await assert.rejects(mods.latestRelease(ENTRY, async () => { calls++; return { ok: false, status: 404 }; }, { wait: async () => {} }), /no release yet/);
  assert.equal(calls, 1);
});

test('the Mods page lists the catalog with what is installed, on, and runnable', t => {
  const userData = temporary(t);
  const data = temporary(t);
  const env = { SMS_NATIVE_MODS_DATA: data };
  mods.installZip(userData, ENTRY, releaseZip(), {});
  mods.setEnabled('seamless-episodes', false, env);
  const page = mods.list(userData, gameRoot(t, 4), env);
  assert.equal(page.gameApi, '1.4');
  const row = page.mods.find(mod => mod.id === 'seamless-episodes');
  assert.equal(row.installed.version, '1.0.0');
  assert.equal(row.enabled, false);
  assert.equal(row.supported, true);
  assert.equal(mods.list(userData, gameRoot(t, 3), env).mods[0].supported, false);
  assert.equal(mods.newer('1.10.0', '1.9.2'), true);
  assert.equal(mods.newer('v1.0.0', '1.0.0'), false);
});

test('the published mod list is checked before it is offered', () => {
  const entries = mods.normalizeCatalog([
    { id: 'new-mod', name: ' New Mod ', description: 'Does things.', repository: 'someone/new-mod', api: '1.6' },
    { id: 'new-mod', name: 'Twice', repository: 'someone/twice' },
    { id: '..', name: 'Up', repository: 'someone/up' },
    { id: '.hidden', name: 'Hidden', repository: 'someone/hidden' },
    { id: 'no-repo', name: 'No repository' },
    { id: 'bad-repo', name: 'Bad', repository: 'https://example.com/x' },
    { id: 'bad-api', name: 'Bad API', repository: 'someone/bad-api', api: 'latest' },
    { id: 'later', name: 'Later', repository: 'someone/later', minLauncher: '0.1.70' },
    { id: 'now', name: 'Now', author: ' Someone ', repository: 'someone/now', minLauncher: '0.1.68' },
    null, 'text'
  ], '0.1.68-beta.12');
  assert.deepEqual(entries, [
    { id: 'new-mod', name: 'New Mod', author: '', description: 'Does things.', repository: 'someone/new-mod', api: '1.6' },
    { id: 'now', name: 'Now', author: 'Someone', description: '', repository: 'someone/now', api: '' }
  ]);
  assert.deepEqual(mods.normalizeCatalog({ id: 'x' }), []);
  assert.deepEqual(mods.normalizeCatalog([{ id: 'later', repository: 'a/b', minLauncher: '0.1.0' }], 'dev'), []);
  assert.deepEqual(mods.normalizeCatalog([{ id: 'later', repository: 'a/b', minLauncher: '9.0.0' }]).map(entry => entry.id), ['later'], 'the bundled list keeps its own');
});

test('the published list wins for its mods and keeps the ones only this launcher has', () => {
  const merged = mods.mergeCatalog(
    [{ id: 'seamless-episodes', name: 'Renamed', description: '', repository: 'someone/moved', api: '1.4' },
      { id: 'new-mod', name: 'New Mod', description: '', repository: 'someone/new-mod', api: '' }],
    [ENTRY, { id: 'preview-only', name: 'Preview', description: '', repository: 'someone/preview', api: '' }]);
  assert.deepEqual(merged.map(entry => [entry.id, entry.repository]),
    [['seamless-episodes', 'someone/moved'], ['new-mod', 'someone/new-mod'], ['preview-only', 'someone/preview']]);
});

test('a mod added to the published list is offered, downloaded and listed without a launcher update', async t => {
  const userData = temporary(t);
  const env = { SMS_NATIVE_MODS_DATA: temporary(t) };
  t.after(() => mods.refreshCatalog(async () => ({ ok: true, json: async () => [] }), { url: 'test://reset' }));
  const asked = [];
  const ini = 'id = new-mod\nname = New Mod\nversion = 2.0.0\nauthor = Ann\nlibrary = new_mod\n';
  const files = zip([{ name: 'new-mod/mod.ini', data: Buffer.from(ini) }, { name: 'new-mod/bin/linux-x86_64/new_mod.so', data: Buffer.from('ELF') }]);
  const fetch = async (url) => {
    asked.push(url);
    if (url === 'test://catalog') return { ok: true, json: async () => [{ id: 'new-mod', name: 'New Mod', repository: 'someone/new-mod', api: '1.4' }] };
    if (url.endsWith('/repos/someone/new-mod/releases/latest'))
      return { ok: true, status: 200, json: async () => ({ tag_name: 'v2.0.0', assets: [{ name: 'new-mod-2.0.0.zip', browser_download_url: 'test://zip', size: files.length }] }) };
    if (url === 'test://zip') return { ok: true, status: 200, arrayBuffer: async () => files };
    throw new Error(`unexpected ${url}`);
  };
  const offered = await mods.refreshCatalog(fetch, { url: 'test://catalog', launcher: '0.1.68' });
  assert.deepEqual(offered.map(entry => entry.id), ['new-mod', 'seamless-episodes']);
  const entry = mods.catalog().find(item => item.id === 'new-mod');
  assert.equal((await mods.download(userData, entry, fetch)).version, '2.0.0');
  const row = mods.list(userData, gameRoot(t, 4), env).mods.find(mod => mod.id === 'new-mod');
  assert.equal(row.repository, 'someone/new-mod');
  assert.equal(row.author, 'Ann', 'credited from its mod.ini when the list names no author');
  assert.equal(mods.pageUrl('new-mod'), 'https://github.com/someone/new-mod');
  assert.equal(mods.pageUrl('not-listed'), null);
  assert.equal(row.installed.version, '2.0.0');
  assert.equal(row.supported, true);

  await assert.rejects(mods.refreshCatalog(async () => ({ ok: false, status: 503 }), { url: 'test://down' }), /503/);
  assert.ok(mods.catalog().some(item => item.id === 'new-mod'), 'a failed check keeps the last list');
  assert.equal(mods.catalogUrl({}), 'https://raw.githubusercontent.com/chasem-dev/sms-launcher/main/mods.json');
});

test('a mod the game is too old for says what to update: the game, or the launcher when the game is its newest', t => {
  const userData = temporary(t);
  const env = { SMS_NATIVE_MODS_DATA: temporary(t) };
  const row = (root, current) => mods.list(userData, root, env, undefined, { current }).mods.find(mod => mod.id === 'seamless-episodes');
  assert.equal(row(gameRoot(t, 4), true).unavailable, '', 'a game that can run it');
  assert.equal(row(gameRoot(t, 3), false).unavailable, 'Needs a newer game (mod API 1.4; this game has 1.3): update the game under Manage game.');
  assert.equal(row(gameRoot(t, 3), true).unavailable, 'Needs a newer launcher (mod API 1.4; this game has 1.3): update the launcher, then the game.');
  assert.equal(row(null, false).unavailable, 'Needs a newer game (mod API 1.4): update the game under Manage game.', 'no game yet');
  assert.equal(mods.unavailable({ major: 1, minor: 3 }, '', true), '', 'a mod that names no API');
});

test('FLUDD Weapons is offered only by launchers whose game has the mod API it needs', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mods.json'), 'utf8'));
  const offered = launcher => mods.normalizeCatalog(raw, launcher).some(entry => entry.id === 'fludd-weapons');
  assert.equal(offered('1.0.1'), false);
  assert.equal(offered('1.0.1-beta.356'), false);
  assert.equal(offered('1.1.0'), true);
  assert.equal(offered('1.1.0-beta.1'), true);
  const entry = mods.normalizeCatalog(raw, '1.1.0').find(item => item.id === 'fludd-weapons');
  assert.equal(mods.supports({ major: 1, minor: 6 }, entry.api), false);
  assert.equal(mods.supports({ major: 1, minor: 7 }, entry.api), true);
  // 1.8 took out the game's own weapons, which its 1.0 versions fire: a 1.8 game gets its 1.3 build.
  assert.deepEqual(entry.releases, { '1.7': 'v1.0.3', '1.8': 'v1.3.2' });
});

test('the published list (mods.json) is valid, credits every mod and has every mod the launcher builds in', () => {
  const root = path.join(__dirname, '..');
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'mods.json'), 'utf8'));
  const published = mods.normalizeCatalog(raw, require('../package.json').version);
  assert.equal(published.length, raw.length, 'every entry passes the launcher\'s checks');
  for (const entry of published) assert.ok(entry.author, `${entry.id} names its author`);
  const bundled = JSON.parse(fs.readFileSync(path.join(root, 'src', 'native-mods.json'), 'utf8'));
  for (const entry of mods.normalizeCatalog(bundled))
    assert.deepEqual(published.find(item => item.id === entry.id), entry, `${entry.id} is the same in both lists`);
});

test('the published list is saved, offered again without GitHub, and keyed so the Mods tab knows when it changed', async t => {
  const userData = temporary(t);
  t.after(() => mods.refreshCatalog(async () => ({ ok: true, json: async () => [] }), { url: 'test://reset' }));
  const list = [{ id: 'new-mod', name: 'New Mod', author: 'Ann', repository: 'someone/new-mod', api: '1.4' }];
  const serve = data => async () => ({ ok: true, json: async () => data });

  await mods.refreshCatalog(serve(list), { url: 'test://one', launcher: '0.1.68', userData });
  const first = mods.listKey();
  assert.match(first, /^[a-f0-9]{16}$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(mods.listFile(userData), 'utf8')), list);

  await mods.refreshCatalog(serve(list), { url: 'test://same', launcher: '0.1.68', userData });
  assert.equal(mods.listKey(), first, 'the same list keeps its key');
  const added = [...list, { id: 'other', name: 'Other', repository: 'someone/other', api: '1.4' }];
  await mods.refreshCatalog(serve(added), { url: 'test://two', launcher: '0.1.68', userData });
  const second = mods.listKey();
  assert.notEqual(second, first, 'a mod added changes the key');
  await mods.refreshCatalog(serve([...added, { id: 'later', repository: 'someone/later', minLauncher: '9.0.0' }]), { url: 'test://three', launcher: '0.1.68' });
  assert.equal(mods.listKey(), second, 'a mod this launcher cannot offer does not');

  await mods.refreshCatalog(serve([]), { url: 'test://empty' });
  assert.equal(mods.loadSavedCatalog(userData, '0.1.68'), true);
  assert.equal(mods.listKey(), second);
  assert.deepEqual(mods.catalog().map(entry => entry.id), ['new-mod', 'other', 'seamless-episodes']);

  await assert.rejects(mods.refreshCatalog(serve({ not: 'a list' }), { url: 'test://bad', userData }), /cannot read/);
  assert.equal(mods.listKey(), second, 'a list it cannot read changes nothing');
  assert.equal(mods.loadSavedCatalog(temporary(t), '0.1.68'), false);
  assert.equal(mods.listKey(null), null);
});
