'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, net, screen, Notification, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const port = require('./port');
const saves = require('./saves');
const gciSave = require('./gci-save');
const buildTools = require('./build-tools');
const compilerCache = require('./compiler-cache');
const windowsDlls = require('./windows-dlls');
const game = require('./game-version');
const updateChannel = require('./update-channel');
const steam = require('./steam');
const gcAdapter = require('./gc-adapter');
const appImageUpdate = require('./appimage-update');
const bindings = require('./bindings');
const savestates = require('./savestates');
const prompts = require('./prompts');
const gameSettings = require('./game-settings');
const gameSource = require('./game-source');
const portable = require('./portable');
const telemetry = require('./telemetry');
const discord = require('./discord');
const presence = require('./presence');
const achievements = require('./achievements');
const changelog = require('./changelog');
const multiplayer = require('./multiplayer');
const nat = require('./nat');
const rooms = require('./rooms');
const nativeMods = require('./native-mods');
const sharedLevels = require('./shared-levels');
const levelHack = require('./level-hack');
const patchDownload = require('./patch-download');
const ratings = require('./ratings');
const levelPatch = require('./level-patch');
const iconStore = require('./achievement-icons');
const eclipseDisc = require('./eclipse-disc');
const { cleanOutputLine, createActivityReader } = require('./progress');
const { createActivityLog } = require('./activity-log');
const { observeProcess, exitDescription, failureMessage } = require('./process-output');
const { createSessionLog } = require('./session-log');
const displayScale = require('./display-scale');
const marioModel = require('./mario-model');
const characterModel = require('./character-model');
const characterRoster = require('./character-roster');
const bspImport = require('./bsp-import');
const outfitPortraits = require('./outfit-portraits');
const { Worker } = require('node:worker_threads');
const world = require('./world');
const levelFolder = require('./level-folder');
const worldStage = require('./world-stage');
const worldModels = require('./world-model');
const marioColors = require('./mario-colors');
const marioPack = require('./mario-pack');
const { relaunchOptions } = require('./relaunch');
const { retrying, httpError } = require('./retry');
const vulkanStatus = require('./vulkan-status');

const DISCORD_INVITE = 'https://discord.gg/NvUXmm8dB9';
// Microsoft's free Windows HDR Calibration app (Microsoft Store product 9N7F2SM5D1LR).
const HDR_CALIBRATION_APP = 'https://apps.microsoft.com/detail/9n7f2sm5d1lr';
const ECLIPSE_GITHUB = 'https://github.com/JoshuaMKW/Super-Mario-Eclipse';
const CREDITS = require('./credits');

let window;
let config;
let active = null;
let preparingTools = false;
let operation = null;
// A level the mods bring being built from the disc meanwhile (syncModLevels): { name, done, total }, for Play's status.
let levelBuilding = null;
// When the player last stopped a task (Stop), so a stopped build isn't tried again.
let stoppedAt = 0;
const wasStopped = since => stoppedAt >= since;
let appUpdate = { state: 'idle', message: '' };
let updater = null;
// Before anything reads userData: the single-instance lock is keyed on it too,
// so each portable folder runs independently of an installed launcher.
const portableRoot = portable.root();
if (portableRoot) {
  fs.mkdirSync(portableRoot, { recursive: true });
  app.setPath('userData', portableRoot);
  app.setPath('sessionData', path.join(portableRoot, 'Electron'));
}
// Customize Mario draws with WebGL. Where the GPU can't be used (a blocklisted
// driver, or Chromium turning hardware acceleration off after its GPU process
// keeps crashing, as on a Windows 7 PC with an old Intel driver), WebGL falls
// back to SwiftShader on the CPU instead of being missing. Chromium only gates
// that as unsafe for untrusted web pages; the launcher shows only its own files.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
const activityLog = createActivityLog();
const partialOutput = new Map();
const sessionLog = createSessionLog(() => app.getPath('userData'), error =>
  logOutput(`Could not save the session log: ${error.message}`, 'launcher'));
let reporter = null;
let online = null;
let discordPresence = null;
// The running game's handler for its `[presence]` lines (src/presence.js).
let onPresence = null;
// The running game's handler for its `[achievement]` lines (src/achievements.js).
let onAchievement = null;
// The running game's handler for every other line it prints (noteRenderer).
let onGameLine = null;
// Discord started this launcher to join a friend's game (their invite, accepted while it was closed).
let launchedByDiscord = process.argv.some(arg => discord.isLaunchUrl(arg));
// `--play` (for a Steam shortcut's launch options) starts the game without the
// launcher's window and quits when the game closes.
const playOnStart = process.argv.includes('--play');
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();
else if (portableRoot && app.isPackaged)
  port.useLauncherScripts(portable.copyScripts(path.join(process.resourcesPath, 'scripts'), portableRoot));
app.on('second-instance', (_event, argv) => {
  if (argv.some(arg => discord.isLaunchUrl(arg))) startedByDiscord();
  showWindow();
});
// macOS hands the discord-<id>:// link Discord opened to the running launcher (or the one starting).
app.on('open-url', (event, url) => {
  if (!discord.isLaunchUrl(url)) return;
  event.preventDefault();
  startedByDiscord();
  showWindow();
});

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function broadcast(channel, data) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, data);
}

// The room code friends join with, while hosting (shown under Play, on Multiplayer and in the status bar).
let hostedRoom = null;

function activityState() {
  const task = active || operation;
  return task ? { label: task.label, detail: task.detail, percent: task.percent,
    startedAt: task.startedAt, canStop: Boolean(active?.child), room: hostedRoom, building: levelBuilding } : null;
}

function log(message) {
  const lines = String(message).replace(/\r/g, '').split('\n');
  for (const line of lines) {
    if (!line) continue;
    logOutput(cleanOutputLine(line), 'launcher');
    sessionLog.write(cleanOutputLine(line), 'launcher');
  }
}

function logOutput(text, stream, previous) {
  const entry = activityLog.write(text, stream, previous);
  if (stream !== 'launcher') partialOutput.set(entry.id, entry);
  broadcast('log', entry);
  return entry;
}

function completeOutput(text, stream, entry) {
  sessionLog.write(text, stream);
  if (entry) partialOutput.delete(entry.id);
}

function flushPartialOutput() {
  for (const entry of partialOutput.values()) sessionLog.write(entry.text, entry.stream);
  partialOutput.clear();
}

// Monitoring preserves Node's normal fatal-error behavior while retaining the
// diagnostic on disk, even when the launcher cannot keep its window alive.
process.on('uncaughtExceptionMonitor', error => {
  log(`Uncaught launcher error: ${error.stack || error.message}`);
  flushPartialOutput();
});
process.on('warning', warning => log(`Launcher warning: ${warning.stack || warning.message}`));
app.on('render-process-gone', (_event, _contents, details) => {
  log(`Launcher renderer ${details.reason}: ${exitDescription('Renderer', details.exitCode, null)}`);
});
app.on('child-process-gone', (_event, details) => {
  log(`Launcher ${details.type} process ${details.reason}: ${exitDescription(details.name || details.type, details.exitCode, null)}`);
});

// A game source chosen under Settings, with the commits it resolved to.
function savedGameSource(saved) {
  try {
    const override = gameSource.normalizeOverride(saved?.override);
    const resolved = saved?.resolved;
    if (!override || !/^[a-f0-9]{40}$/.test(resolved?.commit) || !/^[a-f0-9]{40}$/.test(resolved?.decomp)) return null;
    return { override, resolved: { ...resolved, custom: true, override } };
  } catch (_) { return null; }
}

function currentSource() { return config.gameSource?.resolved || game.release; }

async function chooseGameSource(input) {
  await ensureBuildTools();
  const override = gameSource.normalizeOverride(input);
  if (!override) {
    config.gameSource = null;
    saveConfig();
    log(`Game source: this launcher release (${game.release.version}). Update game to switch back.`);
    return state();
  }
  const resolved = await gameSource.resolve(override, { capture, env: toolEnv() });
  config.gameSource = { override, resolved };
  saveConfig();
  log(`Game source: ${resolved.repository} at ${resolved.commit.slice(0, 12)}, decomp ${resolved.decompRepository || 'pinned by it'} at ${resolved.decomp.slice(0, 12)}. Update game to build it.`);
  return state();
}

// Update game follows a chosen branch to its newest commit.
async function refreshGameSource() {
  if (!config.gameSource) return;
  try {
    const resolved = await gameSource.resolve(config.gameSource.override, { capture, env: toolEnv() });
    if (resolved.commit !== config.gameSource.resolved.commit || resolved.decomp !== config.gameSource.resolved.decomp) {
      config.gameSource = { ...config.gameSource, resolved };
      saveConfig();
      log(`Game source moved to ${resolved.version}.`);
    }
  } catch (error) { log(`Could not check the chosen game source for changes: ${error.message}`); }
}

function configFile() { return path.join(app.getPath('userData'), 'preferences.json'); }

function defaultRepo() {
  const sibling = path.resolve(__dirname, '..', '..', 'sms-port');
  return !app.isPackaged && port.isPort(sibling)
    ? sibling : path.join(app.getPath('userData'), 'sms-pc-port');
}

function saveConfig() {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(portable.storedPaths(config, portableRoot), null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

// Outfits (mario-colors.js) are who the game starts as, in their colours. Outfits of characters the
// launcher doesn't offer (any more) are Mario's.
// The game folder characters are made into and packs are read from.
function charactersRoot() { return config.repo && fs.existsSync(config.repo) ? config.repo : null; }
function outfitsFrom(saved, look) {
  const outfits = marioColors.normalizeOutfits(saved, look), root = charactersRoot();
  for (const slot of outfits.slots) if (slot && !characterRoster.offers(root, slot.character)) slot.character = 'mario';
  return outfits;
}
// An outfit of Mario's worn: his look is its look, with Use in the game.
function keepMarioLook() {
  const { slots, active } = config.marioOutfits;
  if (slots[active].character === 'mario')
    config.marioLook = marioColors.normalizeLook({ ...slots[active].look, inGame: config.marioLook.inGame });
}
// The outfit put on in the launcher: the game starts as its character.
function wearOutfit() {
  keepMarioLook();
  const { slots, active } = config.marioOutfits;
  config.settings = port.normalizeSettings({ ...config.settings, character: slots[active].character === 'mario' ? '' : slots[active].character });
}
// Who to play as chosen in the game's own menu (by id or name), or before outfits: their outfit is worn.
function followCharacter() {
  const chosen = String(config.settings.character || 'mario').toLowerCase();
  const character = characterRoster.list(charactersRoot()).find(c => c.id.toLowerCase() === chosen || c.name.toLowerCase() === chosen);
  if (character) config.marioOutfits = marioColors.wearCharacter(config.marioOutfits, character.id, character.name, config.marioLook);
  keepMarioLook();
}

function savedMultiplayer(saved) {
  const value = saved && typeof saved === 'object' ? saved : {};
  const portOr = text => { try { return multiplayer.parsePort(text); } catch (_) { return multiplayer.DEFAULT_PORT; } };
  const mostOr = text => { try { return multiplayer.parseMaxPlayers(text); } catch (_) { return multiplayer.DEFAULT_MAX_PLAYERS; } };
  const recent = (Array.isArray(value.recent) ? value.recent : [])
    .filter(item => item && typeof item.address === 'string' && item.address && Number.isInteger(item.port) && item.port > 0 && item.port < 65536)
    .slice(0, multiplayer.RECENT_HOSTS)
    .map(item => ({ address: item.address.slice(0, 255), port: item.port, name: multiplayer.playerName(item.name, '') }));
  return { name: multiplayer.playerName(value.name, ''), address: typeof value.address === 'string' ? value.address.slice(0, 255) : '',
    hostPort: portOr(value.hostPort), joinPort: portOr(value.joinPort), maxPlayers: mostOr(value.maxPlayers),
    public: value.public === true, collision: value.collision === true, achievements: value.achievements === true, recent };
}

function loadConfig() {
  let saved = {};
  try { saved = portable.resolvedPaths(JSON.parse(fs.readFileSync(configFile(), 'utf8')), portableRoot); } catch (_) { /* first run */ }
  config = {
    repo: typeof saved.repo === 'string' ? saved.repo : defaultRepo(),
    rom: typeof saved.rom === 'string' ? saved.rom : '',
    settings: port.normalizeSettings(port.savedSettings(saved.settings, typeof saved.repo === 'string' ? saved.repo : defaultRepo())),
    installRoot: typeof saved.installRoot === 'string' ? saved.installRoot : null,
    saveDirectory: typeof saved.saveDirectory === 'string' ? saved.saveDirectory : null,
    previousInstall: saved.previousInstall || null,
    completedSetup: Boolean(saved.completedSetup),
    gameSource: savedGameSource(saved.gameSource),
    // The Discord sign-in for rating mods and levels (src/ratings.js): the ratings server's token and the name.
    ratings: saved.ratings && typeof saved.ratings.token === 'string' && /^[A-Za-z0-9_.-]{1,2000}$/.test(saved.ratings.token)
      ? { token: saved.ratings.token, name: String(saved.ratings.name || '').slice(0, 40) } : undefined,
    // Random, made on first run, and only ever sent with usage heartbeats.
    installId: telemetry.validInstallId(saved.installId) ? saved.installId : crypto.randomUUID(),
    // The newest launcher version whose changelog the player has been shown.
    changelogSeen: changelog.baseVersion(saved.changelogSeen),
    // Which wording of Beta's notes a Beta build last showed.
    changelogBetaSeen: /^[a-f0-9]{16}$/.test(saved.changelogBetaSeen) ? saved.changelogBetaSeen : null,
    // Whether Play has offered Add to Steam on SteamOS yet (it does once).
    steamOffered: Boolean(saved.steamOffered),
    // Whether the launcher has offered to fix a Steam shortcut without --no-sandbox.
    steamFixOffered: Boolean(saved.steamFixOffered),
    // Whether the launcher has moved a Mac playing through Rosetta to the Apple Silicon build, once
    // for the game and once more for Super Mario Eclipse, whose game versions gained it later.
    appleSiliconSwitched: Boolean(saved.appleSiliconSwitched),
    eclipseAppleSiliconSwitched: Boolean(saved.eclipseAppleSiliconSwitched),
    // Whether the player has opened the Achievements tab, which is highlighted until then.
    achievementsSeen: Boolean(saved.achievementsSeen),
    // Which version of the published mod list the player last saw on the Mods tab (nativeMods.listKey).
    modsListSeen: /^[a-f0-9]{16}$/.test(saved.modsListSeen) ? saved.modsListSeen : null,
    // Why Vulkan couldn't start the last time the game was played with it (noteRenderer), or null.
    vulkanFailed: typeof saved.vulkanFailed === 'string' ? saved.vulkanFailed.slice(0, 300) : null,
    // Customize Mario: the colours the player chose and the Shine shirt.
    marioLook: marioColors.normalizeLook(saved.marioLook),
    // The Character tab's outfits (up to six characters in their colours) and the one worn.
    marioOutfits: marioColors.normalizeOutfits(saved.marioOutfits, saved.marioLook),
    // The Multiplayer window's fields, as last used.
    multiplayer: savedMultiplayer(saved.multiplayer)
  };
  config.marioOutfits = outfitsFrom(config.marioOutfits, config.marioLook);
  followCharacter();
  if (config.installId !== saved.installId) {
    try { saveConfig(); } catch (error) { log(`Could not save preferences: ${error.message}`); }
  }
  for (const root of [config.repo, config.previousInstall?.repo].filter(Boolean))
    for (const arch of port.platformInfo().arches)
      for (const eclipse of [false, true]) {
        try { if (game.recoverBuild(root, { arch, eclipse })) log('Recovered your previous game after interrupted setup.'); }
        catch (error) { log(`Game recovery: ${error.message}`); }
      }
  config.completedSetup ||= fs.existsSync(port.binaryPath(config.repo, config.settings));
  if (portableRoot) settleMovedPortableFolder();
  keepGameSettings();
}

// A portable folder copied to another drive or computer plays from where it is
// now: its updates' links follow it, and when the chosen disc stayed behind, a
// disc kept in the folder or beside the .exe is used.
function settleMovedPortableFolder() {
  for (const root of [config.repo, config.previousInstall?.repo].filter(Boolean)) {
    try {
      const relinked = game.relinkUserFolders(root, file => portable.relocated(file, portableRoot));
      if (relinked.length) log(`Reconnected ${relinked.join(', ')} after the portable folder moved.`);
    } catch (error) { log(`Could not reconnect the game's files after the portable folder moved: ${error.message}`); }
  }
  try { port.validateRom(config.rom); return; } catch (_) { /* missing or never chosen */ }
  const disc = portable.findDisc(portableRoot, port.validateRom);
  if (!disc) return;
  config.rom = disc;
  log(`Using the game disc at ${disc}.`);
  try { saveConfig(); } catch (error) { log(`Could not save preferences: ${error.message}`); }
}

async function exclusive(label, callback, newLog = false) {
  if (operation || active || preparingTools) throw new Error('Wait for the current task to finish, or stop it first.');
  if (newLog) {
    activityLog.reset();
    partialOutput.clear();
    broadcast('log-reset', activityLog.resetSequence());
    sessionLog.reset();
  }
  operation = { label, detail: 'Starting…', percent: null, startedAt: Date.now() };
  broadcast('activity', operation);
  try {
    if (removingOldVersions) {
      removingOldVersions.stop = true;
      await removingOldVersions.done;
    }
    return await callback();
  }
  catch (caught) {
    // A full drive, or Windows' Mandatory ASLR breaking MSYS2's fork(), says
    // what to do about it instead of the raw ENOSPC or Git's fork error.
    const error = hintedError(caught) || caught;
    if (!error.activityLogged) {
      log(`✕ ${label}: ${error.message}`);
      error.activityLogged = true;
    }
    throw error;
  }
  finally { operation = null; broadcast('activity', null); }
}

// Add to Steam (steam.js). Steam reads non-Steam games only when it starts and
// writes them back when it closes, so an open Steam closes first (steam://exit).
// On Windows it opens again afterwards; on Linux the player opens it, since a
// Steam started from the AppImage runs in its environment (a Steam Deck player
// saw it open as Game Mode inside Desktop Mode).
function steamRunning() {
  const [command, args] = process.platform === 'win32' ? ['tasklist', ['/FI', 'IMAGENAME eq steam.exe', '/NH']] : ['pgrep', ['-x', 'steam']];
  return new Promise(resolve => execFile(command, args, { windowsHide: true },
    (error, stdout) => resolve(process.platform === 'win32' ? /steam\.exe/i.test(stdout || '') : !error)));
}

// Closed once it has stayed closed for several checks in a row: a Steam that
// starts again straight after exiting (as SteamOS can) would write its own copy
// of the list over the launcher's when it next closes.
async function waitForSteamToClose() {
  const deadline = Date.now() + 60000;
  for (let closed = 0; closed < 5;) {
    if (Date.now() > deadline) throw new Error("Steam didn't close. Close Steam yourself, then choose Add to Steam again.");
    closed = (await steamRunning()) ? 0 : closed + 1;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

function windowsSteamPath() {
  return new Promise(resolve => execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true },
    (error, stdout) => resolve(error ? null : steam.registrySteamPath(stdout))));
}

// Steam artwork comes straight from SteamGridDB into memory: no-store keeps it
// out of the launcher's web cache, so the only copy is the one in Steam's folder.
async function downloadImage(url) {
  return retrying(async () => {
    const response = await net.fetch(url, { cache: 'no-store' });
    if (!response.ok) throw httpError(`${url}: HTTP ${response.status}`, response.status);
    return Buffer.from(await response.arrayBuffer());
  });
}

// The file Steam starts: the installed launcher, or the AppImage on Linux.
// Not in development, and not on macOS.
function launcherExe() {
  if (!app.isPackaged || !['win32', 'linux'].includes(process.platform)) return null;
  return (process.platform === 'linux' ? process.env.APPIMAGE : process.execPath) || null;
}

const startedFromSteam = () => Boolean(process.env.SteamGameId || process.env.SteamAppId);

async function locateSteam() {
  const registryPath = process.platform === 'win32' ? await windowsSteamPath() : null;
  const root = steam.findSteam(steam.steamRoots({ registryPath }));
  return root ? { root, accounts: steam.steamAccounts(root) } : null;
}

// SteamOS, as on a Steam Deck (LCD or OLED alike): Play offers Add to Steam there once.
function onSteamOS() {
  if (process.platform !== 'linux') return false;
  const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  return steam.isSteamOS({ osRelease: read('/etc/os-release'), vendor: read('/sys/devices/virtual/dmi/id/sys_vendor') });
}

// The home screen's Steam banner: Add to Steam while Steam is installed and the
// launcher is not in its library yet, and a tick once it is. `reason` says why,
// and goes in the log whenever it changes, so a player's saved log shows it.
// The AppImage needs `--no-sandbox` from Steam: without it, a shortcut opens
// the launcher in Desktop Mode but not in Game Mode. AppImages built with
// scripts/after-pack.js always pass it themselves (SMS_LAUNCHER_NO_SANDBOX), so
// for them a shortcut without it needs no fix; new shortcuts still get it.
const STEAM_LAUNCH_OPTIONS = process.platform === 'linux' ? '--no-sandbox' : '';
const sandboxAlwaysOff = process.env.SMS_LAUNCHER_NO_SANDBOX === '1';
delete process.env.SMS_LAUNCHER_NO_SANDBOX; // not passed on to the game or Steam

async function readSteamStatus() {
  const exe = launcherExe();
  if (!exe) return { available: false, reason: process.platform === 'linux' && app.isPackaged
    ? "Add to Steam isn't offered: the launcher isn't running from its AppImage." : null };
  if (startedFromSteam()) {
    // Steam's shortcut started this launcher, so its options are ours.
    const needsFix = !sandboxAlwaysOff && steam.missingOptions(process.argv.slice(1).join(' '), STEAM_LAUNCH_OPTIONS);
    return { available: false, inSteam: true, needsFix, reason: needsFix
      ? `Steam: the launcher was started from a Steam shortcut without ${STEAM_LAUNCH_OPTIONS}, so it won't open in Game Mode.`
      : 'Steam: the launcher was started from Steam, so it is in your Steam library.' };
  }
  const located = await locateSteam();
  if (!located) return { available: false, reason: "Add to Steam isn't offered: no signed-in Steam was found on this computer." };
  if (!located.accounts.length)
    return { available: false, reason: `Add to Steam isn't offered: nobody has signed in to Steam at ${located.root} yet.` };
  const options = steam.shortcutLaunchOptions({ ...located, exe });
  const inSteam = steam.hasShortcut({ ...located, exe });
  const steamOS = onSteamOS();
  const needsFix = inSteam && !sandboxAlwaysOff && steam.missingOptions(options, STEAM_LAUNCH_OPTIONS);
  return { available: true, inSteam, needsFix, skipLauncher: steam.skipsLauncher(options), steamOS,
    offer: steamOS && !inSteam && !config.steamOffered,
    offerFix: needsFix && !config.steamFixOffered,
    reason: needsFix ? `Steam: the launcher's shortcut in Steam is missing ${STEAM_LAUNCH_OPTIONS}, so it won't open in Game Mode (${located.root}).`
      : inSteam ? `Steam: the launcher is in your Steam library (${located.root}).`
      : `Steam: the launcher isn't in your Steam library yet (${located.root}${steamOS ? ', SteamOS' : ''}), so Add to Steam is offered.` };
}

let steamReasonLogged = null;
async function steamStatus() {
  let status;
  try { status = await readSteamStatus(); }
  catch (error) { status = { available: false, reason: `Add to Steam isn't offered: Steam could not be checked (${error.message}).` }; }
  if (status.reason && status.reason !== steamReasonLogged) log(status.reason);
  steamReasonLogged = status.reason;
  return status;
}

// GameCube adapter in Wii U mode (gc-adapter.js): Settings → Controls shows
// whether one is plugged in and the game can open it, and on Linux installs the
// udev rule that lets it. What it found goes in the log whenever that changes.
function commandOutput(command, args) {
  return new Promise(resolve => execFile(command, args, { windowsHide: true, timeout: 15000 }, (_error, stdout) => resolve(stdout || '')));
}

let gcAdapterLogged = null;
async function gcAdapterStatus() {
  let status = { present: false };
  if (process.platform === 'linux') status = gcAdapter.linuxStatus();
  else if (process.platform === 'win32') {
    status = gcAdapter.windowsStatus(await commandOutput('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', gcAdapter.WINDOWS_QUERY]));
  } else if (process.platform === 'darwin') status = gcAdapter.macStatus(await commandOutput('ioreg', ['-p', 'IOUSB', '-l', '-w0']));
  const line = !status.present ? 'GameCube adapter: none plugged in (Wii U mode).'
    : status.readable ? `GameCube adapter: plugged in, the game can read it${status.via ? ` (${status.via})` : status.driver ? ` (${status.driver} driver)` : ''}.`
    : status.fix === 'udev' ? `GameCube adapter: plugged in, but this user can't open it (${[status.hidraw?.file, status.usb?.file].filter(Boolean).join(', ')}); it needs a udev rule.`
    : status.fix === 'driver' ? `GameCube adapter: plugged in, but Windows has no working driver for it (${status.status || 'no status'}).`
    : 'GameCube adapter: plugged in, but libusb is not installed (brew install libusb).';
  if (line !== gcAdapterLogged && (status.present || gcAdapterLogged)) log(line);
  gcAdapterLogged = line;
  return status;
}

// pkexec asks for the password, then installs the rule and applies it to the
// adapter already plugged in. Without pkexec, or with no password to give (a
// Steam Deck's user has none until one is set with passwd), the player copies
// the terminal command instead.
async function allowGcAdapter() {
  if (process.platform !== 'linux') return { ok: false, status: await gcAdapterStatus() };
  const { command, args } = gcAdapter.allowCommand();
  const error = await new Promise(resolve => execFile(command, args, { timeout: 120000 }, resolve));
  if (error) {
    const reason = error.code === 'ENOENT' ? 'pkexec is not installed'
      : error.code === 126 ? 'the password prompt was closed' : error.code === 127 ? 'the password was not accepted' : error.message.split('\n')[0];
    log(`GameCube adapter: the udev rule was not installed (${reason}).`);
    return { ok: false, reason, status: await gcAdapterStatus() };
  }
  log(`GameCube adapter: installed ${gcAdapter.RULES_FILE}.`);
  await new Promise(resolve => setTimeout(resolve, 1500)); // for udev to apply it
  return { ok: true, status: await gcAdapterStatus() };
}

// Play offers Add to Steam on SteamOS only once, and opening the launcher
// offers to fix a shortcut without --no-sandbox only once, whatever the player chooses.
function markSteamOffered(prompt) {
  config[prompt === 'fix' ? 'steamFixOffered' : 'steamOffered'] = true;
  saveConfig();
}

// `play` (Skip Launcher) adds `--play`, so Steam starts the game without the launcher's window.
async function addToSteam({ play = false } = {}) {
  const exe = launcherExe();
  if (!exe) throw new Error(process.platform === 'linux' ? 'Add to Steam works from the launcher AppImage.' : 'Add to Steam works from the installed launcher on Windows and Linux.');
  if (startedFromSteam()) throw new Error('The launcher was started from Steam, so it is already in your Steam library.');
  const located = await locateSteam();
  if (!located) throw new Error("Steam isn't installed on this computer, or nobody has signed in to it yet.");
  const { root, accounts } = located;
  if (!accounts.length) throw new Error('Sign in to Steam once, then try again.');
  log('Downloading Steam artwork from SteamGridDB…');
  const artwork = await steam.downloadArtwork(downloadImage);
  const wasRunning = await steamRunning();
  const reopen = wasRunning && process.platform === 'win32';
  if (wasRunning) {
    const answer = await dialog.showMessageBox(window, {
      type: 'question', buttons: ['Cancel', 'Close Steam and add'], defaultId: 1, cancelId: 0,
      message: 'Close Steam to add the launcher?',
      detail: `Steam picks up new non-Steam games only when it starts, so it closes for a moment${reopen ? ' and opens again afterwards' : '. Open it again once the launcher says it was added'}.`
    });
    if (answer.response !== 1) return { cancelled: true };
  }
  // Each folder's list is backed up before Steam closes, since Steam writes its
  // own over it as it exits (see steam.snapshotShortcuts).
  const snapshot = steam.snapshotShortcuts({ root });
  log(`Steam's non-Steam games before ${wasRunning ? 'closing Steam' : 'adding'} (${root}): ${steam.describeShortcuts(snapshot)}. Adding to account ${accounts.join(', ')}.`);
  if (wasRunning) {
    log('Closing Steam…');
    await shell.openExternal('steam://exit');
    await waitForSteamToClose();
    log(`Steam's non-Steam games after Steam closed: ${steam.describeShortcuts(steam.snapshotShortcuts({ root, backUp: false }))}.`);
  }
  const results = steam.addShortcut({ root, accounts, exe, startDir: path.dirname(exe), artwork, snapshot,
    launchOptions: STEAM_LAUNCH_OPTIONS, play: Boolean(play) });
  const added = results.some(result => result.added);
  const images = Math.min(...results.map(result => result.artwork));
  log(`${added ? 'Added' : 'Updated'} ${steam.APP_NAME} in Steam${play ? ' with Skip Launcher' : ''} (${images} of ${steam.ARTWORK.length} artwork images, ${root}).`);
  for (const result of results)
    log(`Steam account ${result.account}: kept its ${result.kept} other non-Steam games${result.backup ? `; the list from before is saved as ${result.backup}` : ''}.`);
  if (reopen) shell.openExternal('steam://open/games').catch(() => {});
  return { added, play: Boolean(play), name: steam.APP_NAME, artwork: images, total: steam.ARTWORK.length, reopened: reopen };
}

function requireRepo() {
  if (!port.isPort(config.repo)) throw new Error('Download the setup files or choose a folder that already has them.');
  return config.repo;
}

function currentSaveDirectory() {
  return process.env.SMS_SAVE_DIR ? saves.saveDirectory(config.repo) : config.saveDirectory || saves.saveDirectory(config.repo);
}

// An older launcher's multiplayer guest save, inside the card folder, out of the way of backups.
function tidySaveDirectory() {
  if (!config.repo && !config.saveDirectory && !process.env.SMS_SAVE_DIR) return; // not set up: no card yet
  try { if (saves.moveOldGuestSaves(currentSaveDirectory())) log('Moved the multiplayer guest save out of your memory card folder.'); }
  catch (error) { log(`Couldn't move the multiplayer guest save out of your memory card folder: ${error.message}`); }
}

// The backups the launcher makes by itself, which Back up automatically (Saves) turns off. Back up saves, and the backups
// before a restore or a Dolphin import (which write over the card) or before moving a build the card is in, still happen.
const AUTOMATIC_BACKUPS = { 'before-play': 'before playing', 'after-play': 'after playing',
  'before-port-update': 'before the update', 'before-cleanup': 'before cleanup' };

function makeSaveBackup(reason) {
  if (active) throw new Error('Stop the running game or task before backing up saves.');
  tidySaveDirectory();
  if (AUTOMATIC_BACKUPS[reason] && config.settings.autoBackups === false) {
    log(`Saves not backed up ${AUTOMATIC_BACKUPS[reason]}: automatic backups are off under Saves.`);
    return { skipped: true };
  }
  const result = saves.backupSaves(currentSaveDirectory(), saves.backupRoot(), reason);
  log(result.empty ? result.message : `Saved ${result.count} memory card file(s)${result.mods ? ` and ${result.mods} mod save file(s)${result.levels ? ` (${result.levels} of them custom levels' Shines)` : ''}` : ''} to ${result.directory}`);
  return result;
}

async function launch(command, args, options = {}, label = 'Task', isGame = false) {
  if (active) throw new Error(`Wait for ${active.label} to finish, or stop it first.`);
  try {
    log(`▶ ${label}`);
    // Windows applies windowsHide's "start hidden" to a program's first window,
    // so the game would run with an invisible window. Detached instead, the game
    // (a console program) gets no console window and shows its own normally.
    const windowsGame = isGame && process.platform === 'win32';
    // Python writes UTF-8, as this log reads it: on Windows it otherwise uses
    // the system code page, and cp1251 can't print the "ñ" in "Español".
    const child = spawn(command, args, { ...options, detached: process.platform !== 'win32' || windowsGame,
      env: { ...(options.env || process.env), PYTHONUNBUFFERED: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      windowsHide: !windowsGame, stdio: ['ignore', 'pipe', 'pipe'] });
    active = { label, child, detail: label.includes('build tools') ? 'Downloading and preparing tools…' : 'Starting…',
      percent: null, startedAt: Date.now() };
    broadcast('activity', activityState());
    const recent = [], readActivity = createActivityReader();
    // The game's [presence] lines go to Discord, not the activity log; a
    // partial line that could become one waits for the rest.
    function output(text, stream, entry) {
      if (isGame && stream === 'stdout' && !entry && text
        && (presence.isPresenceLine(text) || presence.PREFIX.startsWith(text)
          || achievements.isLine(text) || achievements.PREFIX.startsWith(text))) return entry;
      return logOutput(text, stream, entry);
    }
    function line(value, stream, entry) {
      if (isGame && stream === 'stdout' && presence.isPresenceLine(value)) return onPresence?.(value);
      if (isGame && stream === 'stdout' && achievements.isLine(value)) return onAchievement?.(value);
      completeOutput(value, stream, entry);
      if (!value) return;
      if (isGame) onGameLine?.(value);
      if (recent.push(value) > 80) recent.shift();
      const progress = isGame ? null : readActivity(value);
      if (progress && active && active.child === child) {
        Object.assign(active, progress);
        broadcast('activity', activityState());
      }
    }
    const { error, code, signal } = await observeProcess(child, { output, line });
    active = null;
    broadcast('activity', activityState());
    if (error) throw error;
    if (code !== 0 || signal) {
      throw Object.assign(new Error(failureMessage(label, { code, signal }, recent, { game: isGame })), { exitCode: code, output: recent.slice() });
    }
    log(`✓ ${label} finished`);
    return { ok: true };
  } catch (error) {
    log(`✕ ${error.message}`);
    error.activityLogged = true;
    throw error;
  }
}

async function capture(command, args, cwd, env = process.env) {
  try {
    log(`▶ ${command} ${args.join(' ')}`);
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const { error, code, signal, stdout, stderr } = await observeProcess(child, { output: logOutput, line: completeOutput, capture: true });
    if (error) throw error;
    if (code !== 0 || signal) throw new Error(`${exitDescription(command, code, signal)}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
    return stdout.trim();
  } catch (error) {
    log(`✕ ${error.message}`);
    error.activityLogged = true;
    throw error;
  }
}

// The clearer error for a failed step that ran out of disk space or couldn't
// fork() on Windows, or null (build-tools.js hintedError). exclusive() logs it.
function hintedError(error) {
  try { return buildTools.hintedError(error, { dataFolder: app.getPath('userData'), gameFolder: config?.repo }); }
  catch (_) { return null; }
}

function toolEnv(base = process.env) {
  return buildTools.environment(app.getPath('userData'), base);
}

function toolOptions() {
  // The Apple Silicon build runs without Rosetta.
  return { archives: Boolean(config.settings.textures || config.settings.eclipse), rosetta: config.settings.arch !== 'arm64' };
}

function toolsStatus() {
  return buildTools.status(app.getPath('userData'), process.platform, process.env, toolOptions());
}

async function checkTools(refresh = false) {
  return buildTools.check(app.getPath('userData'), { ...toolOptions(), refresh });
}

// A Windows game folder or build tools too deep for the compiler fail deep
// into the build with "No such file or directory" for a file that is there.
// The launcher shows this when it opens, and stops before downloading the
// tools or building. root defaults to where the next game update builds.
function pathProblem(root = config.repo && game.snapshotPath(config.installRoot || config.repo, config.settings, currentSource()),
  settings = config.settings) {
  if (process.platform !== 'win32' || !root) return null;
  return port.longPathProblem(root, settings, { portable: Boolean(portableRoot),
    folder: portableRoot || path.dirname(config.installRoot || config.repo),
    msys: process.env.SMS_MSYS2_ROOT || path.join(buildTools.rootFor(app.getPath('userData')), 'msys64') });
}

// The last one that stopped a build, which the launcher shows in place of the
// next update's: a fresh build's folder is longer.
let blockedPath = null;
function requireShortPaths(root, settings) {
  const problem = blockedPath = pathProblem(root, settings);
  if (!problem) return;
  log(problem.message);
  throw new Error(problem.message);
}

async function ensureBuildTools() {
  await prepareBuildTools();
  shieldBuildTools();
}

// Another program's same-named DLLs in System32 stand in for the build tools'
// own (windows-dlls.js): the compiler then fails without a message, which
// CMake reports as "not able to compile a simple test program". The prepared
// tools get their DLLs beside each program that needs them; a player's own
// MSYS2 is left as it is, with the cause in the activity log.
let ownToolsWarned = false;
function shieldBuildTools() {
  if (process.platform !== 'win32') return;
  const own = toolsStatus().mode === 'own';
  if (own && ownToolsWarned) return;
  const msys = own ? process.env.SMS_MSYS2_ROOT : path.join(buildTools.rootFor(app.getPath('userData')), 'msys64');
  const result = windowsDlls.shieldToolchain(msys, { place: !own });
  for (const error of result.errors) log(`Could not give the build tools their own DLL: ${error}`);
  if (!result.conflicts.length) return;
  if (own) {
    ownToolsWarned = true;
    log(`Windows has its own copies of ${systemDllList(result.conflicts)}, which your MSYS2's compiler loads instead of MSYS2's. ` +
      'If the build says the compiler is not able to compile a simple test program, remove SMS_MSYS2_ROOT to use the prepared build tools.');
  } else if (result.placed.length) {
    log(`Windows has its own copies of ${systemDllList(result.conflicts)}. The build tools now use theirs instead.`);
  }
}

// The game loads its DLLs the same way: from its build folder before System32.
// Only from the tools it was built with: once they are removed (removeBuildTools),
// the DLLs beside it stay as they are, not replaced from some other C:\msys64.
function shieldGame(root, settings, env) {
  if (process.platform !== 'win32' || !env.MSYS2_ROOT) return;
  const result = windowsDlls.shield([port.binaryPath(root, settings)], port.gameRuntimeFolders(settings, env));
  for (const error of result.errors) log(`Could not give the game its own DLL: ${error}`);
  if (result.conflicts.length && result.placed.length)
    log(`Windows has its own copies of ${systemDllList(result.conflicts)}. The game now uses the ones it was built with.`);
}

// Windows stops a program before it starts when a DLL it needs is missing,
// lacks a function or fails to load, and says which only in a dialog.
const DLL_FAILURES = new Set([0xC0000135, 0xC0000139, 0xC0000142]);
function explainDllFailure(error, root, settings, env) {
  if (process.platform !== 'win32' || !Number.isInteger(error.exitCode) || !DLL_FAILURES.has(error.exitCode >>> 0)) return;
  const binary = port.binaryPath(root, settings);
  const { conflicts } = windowsDlls.shield([binary], port.gameRuntimeFolders(settings, env), { place: false });
  log('The game could not load one of its DLLs.' +
    (conflicts.length ? ` Windows has its own copies of ${systemDllList(conflicts)}; the game has its own beside it.` : '') +
    ` To see which DLL Windows means, open ${path.dirname(binary)} and double-click ${path.basename(binary)}, then send what it says with the activity log.`);
}

function systemDllList(files) {
  const names = [...new Set(files.map(file => path.basename(file)))];
  const folders = [...new Set(files.map(file => path.dirname(file)))];
  return `${names.join(', ')} in ${folders.join(' and ')}`;
}

async function prepareBuildTools() {
  requireShortPaths();
  if (preparingTools) throw new Error('Wait for build tools to finish preparing.');
  if (active) throw new Error(`Wait for ${active.label} to finish, or stop it first.`);
  const userData = app.getPath('userData');
  const forcePrivate = process.env.SMS_FORCE_PRIVATE_TOOLS === '1';
  if (process.platform === 'darwin') {
    preparingTools = true;
    try {
      const found = await checkTools(true);
      if (!found.appleReady) throw new Error(found.message);
      if (found.ready && !forcePrivate) return;
    } finally { preparingTools = false; }
  }
  const found = toolsStatus();
  if (found.mode === 'private' || (!forcePrivate && found.ready)) return;
  preparingTools = true;
  const startedAt = Date.now();
  log(`Downloading build tools to ${path.dirname(buildTools.rootFor(userData))}.`);
  active = { label: 'Download build tools', child: null, detail: 'Checking download…', percent: null, startedAt };
  broadcast('activity', { label: active.label, detail: active.detail, percent: null, startedAt });
  try {
    await buildTools.prepare(userData, {
      ...toolOptions(),
      forcePrivate,
      progress(percent, detail) {
        if (!active || active.child) return;
        if (detail && detail !== active.detail) log(detail);
        active.detail = detail || (percent === null ? 'Downloading tools…' : `Downloading tools: ${percent}%`);
        active.percent = percent;
        broadcast('activity', { label: active.label, detail: active.detail, percent, startedAt });
      },
      async run(command, args, options, label) {
        active = null;
        broadcast('activity', null);
        try { return await launch(command, args, options, label); }
        finally {
          if (preparingTools && !active) {
            active = { label: 'Download build tools', child: null, detail: 'Preparing build tools…', percent: null, startedAt };
            broadcast('activity', { label: active.label, detail: active.detail, percent: null, startedAt, canStop: false });
          }
        }
      }
    });
    log('Build tools are ready.');
  } catch (error) {
    // Rare, and the files go again on the next try unless the player acts, so
    // an alert rather than only a log line.
    if (error.missingTools && process.platform === 'win32' && window)
      void dialog.showMessageBox(window, { type: 'warning', buttons: ['OK'],
        message: 'Build tools are missing files after downloading', detail: error.message }).catch(() => {});
    throw error;
  } finally {
    preparingTools = false;
    if (active && !active.child && active.startedAt === startedAt) {
      active = null;
      broadcast('activity', null);
    }
  }
}

async function updatePort() {
  requireRepo();
  port.validateRom(config.rom);
  // Removed build tools download again only for a game that needs building.
  if (config.gameSource || !game.isCurrent(config.repo, config.settings, currentSource())) {
    await ensureBuildTools();
    await refreshGameSource();
  }
  if (game.isCurrent(config.repo, config.settings, currentSource())) {
    log(config.gameSource ? 'Your game is up to date with the chosen game source.' : 'Your game is up to date for this launcher release.');
    return state();
  }
  await build();
  return state();
}

async function installPort() {
  await ensureBuildTools();
  const destination = config.repo;
  if (port.isPort(destination)) return { ok: true };
  if (fs.existsSync(destination)) {
    if (!fs.statSync(destination).isDirectory() || fs.readdirSync(destination).length)
      throw new Error('That folder is not empty. Choose another download location.');
    fs.rmdirSync(destination);
  }
  await game.checkout(destination, { run: launch, capture, env: toolEnv(), source: currentSource(), stopped: wasStopped });
  return { ok: true };
}

// Eclipse patches only a 1:1 copy of the North American disc. Says so before
// any download or build, instead of the game's installer failing midway.
async function checkEclipseDisc(rom, root = config.repo) {
  log('Checking that Super Mario Eclipse can patch your disc…');
  try {
    await eclipseDisc.check(rom, { root: port.isPort(root) ? root : null });
  } catch (error) {
    if (error.eclipseDisc) log(`Your disc's MD5 is ${error.md5}; Super Mario Eclipse needs ${error.expected}.`);
    throw error;
  }
}

async function installEclipse(root = requireRepo()) {
  const rom = port.validateRom(config.rom);
  await checkEclipseDisc(rom, root);
  await ensureBuildTools();
  const cmd = port.commandFor(root, 'python', [rom], process.platform, toolEnv());
  return launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install Eclipse from your disc');
}

// Windows build tools removed under Manage game (removeBuildTools) or by hand,
// with a game that plays without them: the downloads that only add to it, and
// would otherwise download the tools first for their installers, wait for the
// next time the tools come back (a game update or rebuild). Says so in the log.
function toolsRemoved(what) {
  if (process.platform !== 'win32' || toolsStatus().ready) return false;
  log(`${what} wait for the next game update: their installer needs the build tools, which are removed, and the launcher downloads them again then.`);
  return true;
}

// Manage game → Remove build tools. Only Windows: its game has every DLL it
// imports beside it and plays without them (game.playsWithoutTools); on Linux
// and macOS the game loads libraries from the tools. Each kept game first gets
// its DLLs from the tools it was built with. The tools download again the next
// time the launcher builds or sets up the game (ensureBuildTools).
function buildToolsFolder() { return path.dirname(buildTools.rootFor(app.getPath('userData'))); }

async function removeBuildTools() {
  if (process.platform !== 'win32') throw new Error('On this computer the game runs with libraries from the build tools, so they stay.');
  if (toolsStatus().mode === 'own') throw new Error('The launcher builds with your own MSYS2 (SMS_MSYS2_ROOT) and never removes it.');
  requireRepo();
  for (const install of [{ repo: config.repo }, config.previousInstall].filter(item => item?.repo))
    for (const arch of port.platformInfo().arches)
      for (const eclipse of [false, true]) {
        const settings = { ...config.settings, arch, eclipse };
        if (!fs.existsSync(port.binaryPath(install.repo, settings))) continue;
        const recorded = game.toolRoot(install.repo, settings);
        const base = { ...process.env, SMS_ARCH: arch };
        shieldGame(install.repo, settings, recorded ? buildTools.environmentAtRoot(recorded, base) : toolEnv(base));
      }
  if (!binaryReady() || !game.playsWithoutTools(config.repo, config.settings))
    throw new Error('The game still needs DLLs from the build tools. Update or rebuild the game, then try again.');
  const folder = buildToolsFolder();
  if (operation) {
    Object.assign(operation, { detail: 'Removing build tools…', percent: null });
    broadcast('activity', activityState());
  }
  try { await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch (error) {
    throw new Error(`Some build tools could not be removed (${error.message}). Close programs using files in ${folder}, then try again.`);
  }
  log(`Removed the build tools from ${folder}. The game plays without them; the launcher downloads them again the next time it builds or sets up the game.`);
  return state();
}

// The texture extras' pinned release, downloaded on its own (not the UHD pack
// again) when it is missing or a newer one is pinned. They only add to the UHD
// pack, so a failed download is logged and never stops setup or play.
async function updateTextureExtras(root, settings) {
  if (!port.textureExtrasWanted(root, settings) || toolsRemoved('HD texture extras')) return;
  try {
    await ensureBuildTools();
    const cmd = port.commandFor(root, 'texture-extras', [], process.platform, toolEnv());
    await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install HD texture extras');
    if (!port.textureExtrasInstalled(root)) throw new Error('the installer finished without them');
  } catch (error) {
    log(`HD texture extras were not updated (${error.message}); the game plays without them and setup tries again next time.`);
  }
}

// The radar's maps of Eclipse's stages, when Eclipse is played with the radar
// and they are missing (an Eclipse install from before them) or another
// release is pinned. Only the radar needs them, so a failed download is logged
// and never stops setup or play.
async function updateEclipseMaps(root, settings) {
  if (!port.eclipseMapsWanted(root, settings) || !fs.existsSync(path.join(root, port.ECLIPSE_ISO)) ||
    toolsRemoved("Eclipse's radar maps")) return;
  try {
    await ensureBuildTools();
    const cmd = port.commandFor(root, 'eclipse-maps', [], process.platform, toolEnv());
    await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install Eclipse radar maps');
    if (!port.eclipseMapsInstalled(root)) throw new Error('the installer finished without them');
  } catch (error) {
    log(`Eclipse's radar maps were not installed (${error.message}); its own stages have no radar until setup tries again next time.`);
  }
}

// Eclipse's own HD textures, when Eclipse is played with HD textures and they are missing or another release is
// pinned: a 9 GB download, unpacked as it arrives. A failed or stopped one is logged and never stops play (the
// game shows Sunshine's HD textures in Eclipse meanwhile); what it installed is kept, and the next try carries on.
async function updateEclipseTextures(root, settings) {
  if (!port.eclipseTexturesWanted(root, settings) || toolsRemoved("Eclipse's HD textures")) return;
  try {
    await ensureBuildTools();
    const cmd = port.commandFor(root, 'eclipse-textures', [], process.platform, toolEnv());
    await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install Eclipse HD textures');
    if (!port.eclipseTexturesInstalled(root)) throw new Error('the installer finished without them');
  } catch (error) {
    log(`Super Mario Eclipse's HD textures were not installed (${error.message}); Eclipse plays with Sunshine's HD textures and setup carries on next time.`);
  }
}

// The achievements' icons, when they are missing or not the pinned release: before the game plays, for every
// player. A failed download does not stop the game: it plays without them, and setup tries again next time.
async function updateAchievementIcons(root) {
  if (!iconStore.wanted(app.getPath('userData'), root)) return;
  try { await installAchievementIcons(root); }
  catch (error) {
    log(`The achievement icons were not installed (${error.message}); achievements still unlock, and setup tries again next time.`);
  }
}
// The icons go in the launcher's folder, for every game version: the copy an older launcher put in the game
// folder when it is the pinned release, or else the download, a dropped one tried again (shown as the task's detail).
async function installAchievementIcons(root) {
  const userData = app.getPath('userData');
  if (iconStore.adopt(userData, root)) log('Copied the achievement icons from the game folder into the launcher\'s, for every game version.');
  else {
    const required = [false, true].flatMap(eclipse => (achievements.readList(root, eclipse) || [])
      .map(({ id }) => `achievements/${eclipse ? 'eclipse/' : ''}${id}.png`));
    const show = fields => { if (operation) { Object.assign(operation, fields); broadcast('activity', activityState()); } };
    log(`Downloading ${iconStore.pinned(root).name}.`);
    await iconStore.install(userData, root, { required,
      onProgress: percent => show({ detail: 'Downloading the icons…', percent }),
      onRetry(error, n) {
        const seconds = n * 2;
        log(`The achievement icons didn't download (${error.message}); trying again in ${seconds} s (try ${n + 1} of 3).`);
        show({ detail: `Download failed, trying again in ${seconds} s (try ${n + 1} of 3)…`, percent: null });
      } });
    log(`Installed the achievement icons in ${iconStore.directory(userData)}.`);
  }
  achievementIconCache.clear();
  broadcast('achievement', null);
}
// The Achievements tab's Download icons, when its page opens without them: only the icons, then the page.
// Any game version, or none set up yet: the icons are the launcher's, not the game's.
async function downloadAchievementIcons() {
  const root = achievementsRoot();
  if (!iconStore.wanted(app.getPath('userData'), root)) return achievementsState();
  try { await installAchievementIcons(root); }
  catch (error) {
    if (!operation || wasStopped(operation.startedAt)) throw error;
    throw new Error(`The icons didn't download: ${error.message.replace(/\.$/, '')}. Check your internet connection and try again; the activity log has the details`);
  }
  return achievementsState();
}

// The chosen language's pack, when it is missing or not the pinned release. A
// failed download does not stop the game: it plays in English, and setup tries
// again next time.
async function updateLanguagePack(root, settings) {
  if (!port.languagePackWanted(root, settings)) return;
  const name = port.LANGUAGE_PACKS[settings.language]?.english || settings.language;
  try {
    await ensureBuildTools();
    const cmd = port.commandFor(root, 'language', [settings.language], process.platform, toolEnv());
    await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install language pack');
    if (!port.languagePackInstalled(root, settings.language)) throw new Error('the installer finished without it');
  } catch (error) {
    log(`The ${name} language pack was not installed (${error.message}); the game plays in English and setup tries again next time.`);
  }
}

async function installTextures(root = requireRepo()) {
  await ensureBuildTools();
  if (config.settings.textures && !port.texturePackInstalled(root)) {
    const cmd = port.commandFor(root, 'textures', [], process.platform, toolEnv());
    await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install UHD textures');
    if (!port.texturePackInstalled(root)) throw new Error('Texture installer finished without a usable texture pack.');
  } else if (config.settings.textures) log('HD textures are already installed.');
  await updateTextureExtras(root, config.settings);
  if (port.wantsCutscenes(config.settings) && port.cutscenePackSupported(root) && !port.cutscenePackInstalled(root)) {
    const rom = port.validateRom(config.rom);
    const cmd = port.commandFor(root, 'cutscenes', [rom], process.platform, toolEnv());
    await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Install HD cutscenes');
    if (!port.cutscenePackInstalled(root)) throw new Error('HD cutscene setup finished without a complete movie pack. Please retry.');
  }
  log('HD visuals are ready for the next game launch.');
  return { installed: true };
}

function binaryReady(root = config.repo, settings = config.settings) {
  return port.isPort(root) && fs.existsSync(port.binaryPath(root, settings));
}

// Playable as the settings are, without an update: a Windows game picked to
// draw with Vulkan needs a build with the Vulkan backend in.
function buildReady() {
  return binaryReady() && !game.needsVulkanBuild(config.repo, config.settings);
}

async function build(forceFresh = false) {
  const original = requireRepo();
  const settings = { ...config.settings };
  const rom = port.validateRom(config.rom);
  if (settings.eclipse && !fs.existsSync(path.join(original, port.ECLIPSE_ISO))) await checkEclipseDisc(rom, original);
  const saveDirectory = currentSaveDirectory();
  makeSaveBackup('before-port-update');
  await ensureBuildTools();
  const source = currentSource();
  let root = original;
  const sourceMarker = path.join(root, 'launcher-source.json');
  const freshPinnedSource = fs.existsSync(sourceMarker) && !binaryReady(root, settings) && game.matchesSource(root, source);
  if (forceFresh || (!game.isCurrent(root, settings, source) && !freshPinnedSource)) {
    root = game.snapshotPath(config.installRoot || original, settings, source);
    if (forceFresh || (fs.existsSync(root) && !game.matchesSource(root, source))) root += `.fresh-${Date.now()}`;
    if (!fs.existsSync(root)) await game.checkout(root, { run: launch, capture, env: toolEnv(), reference: original, source, stopped: wasStopped });
    if (!game.matchesSource(root, source))
      throw new Error('The update folder has changed. Choose another setup location in Settings and try again.');
    game.carryUserFiles(original, root);
  }
  if (settings.arch === 'arm64' && !port.gameFeatures(root).appleSilicon)
    throw new Error('This game version has no Apple Silicon build. Turn off Apple Silicon build under Manage game, Files, or update the game.');
  if (settings.arch === 'arm64' && settings.eclipse && !port.gameFeatures(root).eclipseAppleSilicon)
    throw new Error('This game version plays Super Mario Eclipse through Rosetta only. Turn off Apple Silicon build under Manage game, Files, or update the game.');
  // A fresh build's folder is longer than the one ensureBuildTools checked.
  requireShortPaths(root, settings);
  if (!port.hdVisualsInstalled(root, settings)) await installTextures(root);
  else await updateTextureExtras(root, settings);
  await updateLanguagePack(root, settings);
  if (settings.eclipse && !fs.existsSync(path.join(root, port.ECLIPSE_ISO))) await installEclipse(root);
  await updateEclipseMaps(root, settings);
  await updateEclipseTextures(root, settings);
  const disc = port.gameDisc(root, rom, settings.eclipse);
  const env = await withBuildCaches(toolEnv(port.buildEnvironment(settings, disc, root)), root);
  env.NINJA_STATUS = '[%f/%t] ';
  const compile = buildEnv => {
    const cmd = settings.eclipse
      ? port.eclipseBuildCommand(root, settings, process.platform, buildEnv)
      : port.commandFor(root, 'build', [disc], process.platform, buildEnv);
    return game.buildSafely(root, settings, saveDirectory,
      // A build that fails because antivirus deleted or blocked a tool says so instead of CMake's error.
      () => launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, settings.eclipse ? 'Build Eclipse port' : 'Build Sunshine port')
        .catch(error => {
          const userData = app.getPath('userData');
          throw hintedError(error) || buildTools.deletedToolsError(userData) || buildTools.blockedToolError(userData, error.output) || error;
        }),
      undefined, source);
  };
  const startedAt = Date.now();
  let result;
  try { result = await compile(env); }
  catch (error) {
    // A failed build through the compiler cache is tried once more without it,
    // unless the player stopped it, the build tools lost files, or the drive is
    // full or Windows won't let them fork (which fail the same way again).
    if (!usesCompilerCache(env) || stoppedAt >= startedAt || error.blockedTool || error.buildHint || buildTools.missingTools(app.getPath('userData'))?.length) throw error;
    log('The build failed with the compiler cache. Building again without it…');
    result = await compile(Object.fromEntries(Object.entries(env).filter(([key]) => key !== 'SMS_COMPILER_CACHE' && !/^CCACHE_/i.test(key))));
  }
  // Ready for sms-standalone.exe, which players can also start from Explorer.
  shieldGame(root, settings, env);
  if (settings.renderer === 'vulkan' && game.vulkanBuiltIn(root, settings) === false)
    log('⚠ The game was built without Vulkan: its Vulkan downloads from github.com failed (the build\'s warnings above say which). '
      + 'It will draw with OpenGL, which can be much slower. Check your internet connection, firewall or antivirus, '
      + 'then choose Rebuild game under Settings → Manage game.');
  // Preferences switch only after a successful build. Closing the app or a
  // failed download/build leaves the last installation selected and playable.
  const earlier = { ...config };
  config = { ...config, repo: root, installRoot: config.installRoot || original,
    saveDirectory, completedSetup: true,
    previousInstall: root !== original && binaryReady(original, settings)
      ? { repo: original, settings, rom, saveDirectory } : config.previousInstall };
  try { saveConfig(); }
  catch (error) { config = earlier; throw error; }
  log(`Game ${source.version} is ready. Your saved games stay in the same folder.`);
  await removeOldVersions();
  await removeOldBuildTools();
  return result;
}

// What every game version's build shares: the compiler cache (compiler-cache.js),
// and the Eclipse sources' downloads (the game's SMS_ECLIPSE_GIT_CACHE, on the
// game's drive: game.eclipseSourcesPath). A player's own SMS_COMPILER_CACHE
// (empty for none) or SMS_ECLIPSE_GIT_CACHE is used instead. Without the cache
// the game builds as before.
function eclipseSourcesDirectory() {
  return game.eclipseSourcesPath(app.getPath('userData'), config.installRoot || config.repo);
}

function usesCompilerCache(env) { return Boolean(env.SMS_COMPILER_CACHE) && !('SMS_COMPILER_CACHE' in process.env); }

async function withBuildCaches(env, root) {
  const userData = app.getPath('userData');
  if (!('SMS_ECLIPSE_GIT_CACHE' in process.env))
    env = { ...env, SMS_ECLIPSE_GIT_CACHE: eclipseSourcesDirectory().replaceAll(path.sep, '/') };
  if ('SMS_COMPILER_CACHE' in process.env) return env;
  try { return compilerCache.environment(env, await compilerCache.prepare(userData, { log }), { userData, root }); }
  catch (error) {
    log(`Building without the compiler cache: ${error.message}.`);
    return env;
  }
}

// Build tools no kept game version was built with: an update's newer tools
// replaced them. A kept game loads its runtime libraries from its own.
async function removeOldBuildTools() {
  const keep = [];
  let unknown = false;
  for (const root of [config.repo, config.previousInstall?.repo].filter(Boolean))
    for (const arch of port.platformInfo().arches)
      for (const eclipse of [false, true]) {
        if (!fs.existsSync(port.binaryPath(root, { arch, eclipse }))) continue;
        const tools = game.toolRoot(root, { arch, eclipse });
        if (tools) keep.push(tools);
        else unknown = true;
      }
  const removed = await buildTools.pruneToolsets(app.getPath('userData'), keep, { leftoversOnly: unknown,
    onError: (error, item) => log(`Could not remove old build tools ${item}: ${error.message}`) });
  if (removed.length) log(`Removed ${removed.length === 1 ? 'old build tools' : `${removed.length} old build tool folders`} ` +
    'that no game version uses any more, to free up disk space.');
}

// Keep the current and previous game versions; older ones, the first install
// once two updates replaced it, and the builds a rebuild replaced or left
// unfinished only take up space.
async function removeOldVersions(shouldStop) {
  if (!config.installRoot || !binaryReady()) return;
  const protect = [currentSaveDirectory(), config.previousInstall?.saveDirectory, config.rom, config.previousInstall?.rom];
  const failed = what => (error, folder) => log(['EBUSY', 'EPERM', 'EACCES'].includes(error.code) && error.path
    ? `Could not remove all of ${what} ${folder}: another program has ` +
      `${path.basename(error.path)} open. The launcher tries again the next time it starts.`
    : `Could not remove ${what} ${folder}: ${error.message}`);
  const removed = await game.pruneSnapshots(config.installRoot, [config.repo, config.previousInstall?.repo],
    protect, failed('old game version'), shouldStop);
  if (removed.length) log(`Removed ${removed.length} old game version${removed.length === 1 ? '' : 's'} to free up disk space.`);
  let builds = 0;
  for (const root of [config.repo, config.previousInstall?.repo].filter(Boolean)) {
    if (shouldStop?.()) break;
    builds += (await game.pruneBuildLeftovers(root, protect, failed('old game build'), shouldStop)).length;
  }
  if (builds) log(`Removed ${builds} replaced or unfinished game build${builds === 1 ? '' : 's'} to free up disk space.`);
}

// At startup old game versions are removed beside the window rather than as a
// task: on Windows that can take minutes, and Play or Update & play would have
// to wait for it. A task stops it after the file it is on (exclusive); the rest
// goes after the next update or start.
let removingOldVersions = null;
function removeOldVersionsInBackground() {
  const job = { stop: false };
  job.done = removeOldVersions(() => job.stop)
    .catch(error => log(`Could not remove old game versions: ${error.message}`))
    .finally(() => { if (removingOldVersions === job) removingOldVersions = null; });
  removingOldVersions = job;
}

async function setupGame() {
  requireRepo();
  port.validateRom(config.rom);
  if (!game.isCurrent(config.repo, config.settings, currentSource())) await build();
  else if (!port.hdVisualsInstalled(config.repo, config.settings)) await installTextures();
  else await updateTextureExtras(config.repo, config.settings);
  await updateLanguagePack(config.repo, config.settings);
  await updateEclipseMaps(config.repo, config.settings);
  await updateEclipseTextures(config.repo, config.settings);
  await updateAchievementIcons(config.repo);
  return state();
}

// The Play menu's Update only / Prepare only: everything Play would do first (a build, HD visuals,
// Eclipse's maps and textures), then stay in the launcher. A chosen game source moves to its newest commit
// first, as Update game does.
async function prepareGame() {
  requireRepo();
  port.validateRom(config.rom);
  if (config.gameSource) {
    await ensureBuildTools();
    await refreshGameSource();
  }
  return setupGame();
}

const PLAYER_SETTINGS = [
  'volume', 'musicVolume', 'sfxVolume', 'invertCameraX', 'invertCameraY', 'invertFluddAimY', 'keyBindings', 'padBindings', 'softTrigger', 'stickDeadzone', 'rumbleStrength', 'fluddTrigger', 'freeCamera', 'cstickAim', 'cstickOrbit', 'backgroundInput', 'nintendoLayout', 'cameraSpeed', 'mouseCamera', 'closeCameraMouse',
  'coopSplit', 'mouseSensitivity', 'rawMouse', 'skipMovies', 'skipIntro', 'language', 'heatHaze', 'pauseTracker', 'specialShines', 'radar', 'autoSave', 'buttonPrompts', 'promptPad', 'hdr', 'hdrCalibration', 'hdrPaperWhite', 'hdrPeak', 'hdrContrast', 'hdrSaturation', 'hdrHighlights', 'overlay', 'fullscreenMode', 'exclusiveResolution', 'display', 'vsync',
  'msaa', 'fxaa', 'anisotropic', 'sharpen', 'fsrMode', 'brightness', 'colorSpace', 'gameGamma', 'displayGamma', 'aspect', 'presentFilter',
  'renderer', 'eclipseSunshineMovies'
];
function promptDirectory() { return path.join(app.getPath('userData'), 'prompts'); }

// Settings the player changed in the game's own settings menu (game-settings.js) become the launcher's,
// after the game closes (and at start, should the launcher have closed while the game ran). The file
// stays until they are saved, so a failed save is tried again.
function keepGameSettings() {
  const file = gameSettings.file(app.getPath('userData'));
  if (!fs.existsSync(file)) return;
  try {
    // the host's Player Collision, changed in its game: the Online tab's switch for next time
    const collision = gameSettings.readCollision(file);
    if (collision !== null && collision !== (config.multiplayer.collision === true)) {
      config.multiplayer = { ...config.multiplayer, collision };
      saveConfig();
      log(`Kept Player Collision ${collision ? 'on' : 'off'}, as you set it in the game.`);
    }
    const settings = port.normalizeSettings(gameSettings.merge(config.settings, gameSettings.read(file)),
      process.platform, process.arch, port.gameFeatures(port.isPort(config.repo) ? config.repo : null));
    const changed = gameSettings.changedKeys(config.settings, settings);
    if (changed.length) {
      config.settings = settings;
      if (changed.includes('character')) followCharacter();
      saveConfig();
      log(`Kept ${changed.length === 1 ? 'the setting' : `${changed.length} settings`} you changed in the game (${changed.join(', ')}).`);
    }
    gameSettings.remove(file);
  } catch (error) { log(`Could not keep the settings you changed in the game: ${error.message}`); }
}

function playerSettings(settings) { return Object.fromEntries(PLAYER_SETTINGS.map(key => [key, settings[key]])); }

// What Windows reports about each display's HDR: the game's --display-info (its peak brightness as calibrated,
// SDR content brightness and HDR calibration profile), for Settings → HDR.
async function displayInfo() {
  if (process.platform !== 'win32') return { displays: [], error: 'HDR settings are for Windows.' };
  const root = config.repo, settings = config.settings;
  if (!root || !binaryReady(root, settings)) return { displays: [], error: 'Set up the game first to read your display.' };
  const recordedTools = game.toolRoot(root, settings);
  const base = { ...process.env, SMS_ARCH: settings.arch };
  const env = recordedTools ? buildTools.environmentAtRoot(recordedTools, base) : toolEnv(base);
  shieldGame(root, settings, env);
  const cmd = port.commandFor(root, 'run', ['--display-info'], process.platform, env);
  const stdout = await new Promise(resolve => execFile(cmd.command, cmd.args,
    { cwd: cmd.cwd, env: cmd.env, timeout: 15000, windowsHide: true }, (_error, out) => resolve(String(out || ''))));
  const line = stdout.split(/\r?\n/).find(text => text.startsWith('{"displays"'));
  if (!line) return { displays: [], error: 'This game version cannot read your display yet. Update the game to see it.' };
  try { return { displays: JSON.parse(line).displays || [] }; }
  catch (_) { return { displays: [], error: 'The game reported your display in a way the launcher did not understand.' }; }
}

// `session`: a multiplayer game to host or join ({ mode: 'host' or 'join', env }: hostGame, joinGame), or null to play alone.
// The Mods page: the launcher's mods, and whether this game can run them.
// The mod API of the game the Mods page is for, or null: which release of a mod to fetch.
function nativeModsApi() {
  const root = config.repo && fs.existsSync(config.repo) ? config.repo : null;
  return root ? nativeMods.gameApi(root) : null;
}

function nativeModsState() {
  const root = config.repo && fs.existsSync(config.repo) ? config.repo : null;
  const current = Boolean(root) && !config.gameSource && game.isCurrent(root, config.settings, currentSource());
  return nativeMods.list(app.getPath('userData'), root, undefined, undefined, { current });
}

// The published list of mods, read from GitHub at launch and whenever the
// Mods page checks; development runs keep their own native-mods.json.
function remoteModList() { return app.isPackaged || Boolean(process.env.SMS_NATIVE_MODS_CATALOG_URL); }
async function refreshModList() {
  if (!remoteModList()) return;
  try { await nativeMods.refreshCatalog((url, options) => net.fetch(url, options), { launcher: app.getVersion(), userData: app.getPath('userData') }); }
  catch (error) { log(`Offering the mods already known: ${error.message}`); }
}

// The Mods tab shows a dot while the published list differs from the one the
// player last saw there, as when a mod is added.
function modsNews() {
  const key = nativeMods.listKey();
  return { unseen: Boolean(key) && key !== config.modsListSeen };
}
function markModsSeen() {
  const key = nativeMods.listKey();
  if (key && key !== config.modsListSeen) { config.modsListSeen = key; saveConfig(); }
  return modsNews();
}

// Each mod's newest release for this game, for the page's Update buttons; a mod GitHub
// cannot answer about just shows none. The list of mods is read again first.
async function nativeModsLatest() {
  await refreshModList();
  const latest = {}, api = nativeModsApi();
  await Promise.all(nativeMods.catalog().map(async entry => {
    try { latest[entry.id] = await nativeMods.latestRelease(entry, (url, options) => net.fetch(url, options), { api }); }
    catch (error) { latest[entry.id] = { error: error.message }; }
  }));
  return latest;
}

// --- Ratings of mods and levels (src/ratings.js): 1 to 5 stars, signed in with Discord ----------------
const ratingsFetch = (url, options) => net.fetch(url, options);
let ratingsServer = null; // the server's address once read ('' for none)
let ratingsSignIn = null; // the sign-in under way, if any
async function ratingsBase() {
  if (ratingsServer === null || !ratingsServer) {
    try { ratingsServer = await ratings.serverUrl(ratingsFetch); }
    catch (error) { log(`Ratings: ${error.message}`); if (ratingsServer === null) return ''; }
  }
  return ratingsServer;
}
// What the Mods and Levels pages show: everyone's averages and, signed in, the player's own stars.
async function ratingsState() {
  const base = await ratingsBase();
  if (!base) return { available: false };
  const state = { available: true, name: config.ratings?.name || '', summary: {}, mine: {} };
  try { state.summary = await ratings.summary(ratingsFetch, base); }
  catch (error) { log(`Ratings: ${error.message}`); return { available: false }; }
  if (config.ratings?.token) {
    try { state.mine = await ratings.mine(ratingsFetch, base, config.ratings.token); }
    catch (error) {
      if (error.status === 401) { delete config.ratings; saveConfig(); state.name = ''; }
      else log(`Ratings: ${error.message}`);
    }
  }
  return state;
}
async function ratingsSignInNow() {
  const base = await ratingsBase();
  if (!base) throw new Error('Ratings are not available right now.');
  if (ratingsSignIn) return ratingsSignIn;
  ratingsSignIn = (async () => {
    const state = ratings.newState();
    await shell.openExternal(ratings.loginUrl(base, state));
    const session = await ratings.waitForSession(ratingsFetch, base, state);
    if (!session?.token) throw new Error('Not signed in: the Discord sign-in was not finished in your browser.');
    config.ratings = { token: session.token, name: String(session.name || '') };
    saveConfig();
    log(`Ratings: signed in with Discord as ${config.ratings.name}.`);
  })().finally(() => { ratingsSignIn = null; });
  await ratingsSignIn;
  return ratingsState();
}
// The levels' ratings written into their folders for the game (Map Teleport shows them), at most 4 s before playing
async function levelRatingsForGame() {
  try {
    const base = await Promise.race([ratingsBase(), new Promise(done => setTimeout(() => done(''), 4000))]);
    if (!base) return;
    const summary = await Promise.race([ratings.summary(ratingsFetch, base), new Promise(done => setTimeout(() => done(null), 4000))]);
    if (summary) sharedLevels.writeRatings(levelsDirectory(), summary);
  } catch (error) { log(`Ratings: ${error.message}`); }
}
// A vote (0 takes it back), only for a mod or level the player has installed; signs in first if needed.
async function rateItem(kind, id, stars) {
  kind = kind === 'level' ? 'level' : 'mod';
  const installed = kind === 'mod'
    ? nativeModsState().mods.some(mod => mod.id === id && mod.installed)
    : sharedLevelsState().levels.some(level => level.id === id && level.installed);
  if (!installed) throw new Error(`Download the ${kind} to rate it.`);
  if (!config.ratings?.token) await ratingsSignInNow();
  const base = await ratingsBase();
  try { await ratings.rate(ratingsFetch, base, config.ratings.token, kind, id, stars); }
  catch (error) {
    if (error.status !== 401) throw error;
    delete config.ratings; saveConfig();
    await ratingsSignInNow();
    await ratings.rate(ratingsFetch, base, config.ratings.token, kind, id, stars);
  }
  return ratingsState();
}

// --- Levels to download (Settings, Levels: src/shared-levels.js) -----------------------------------
async function refreshLevelList() {
  if (!app.isPackaged && !process.env.SMS_LEVELS_CATALOG_URL) return;
  try { await sharedLevels.refreshCatalog((url, options) => net.fetch(url, options), { launcher: app.getVersion() }); }
  catch (error) { log(`Offering the levels already known: ${error.message}`); }
}
function sharedLevelsState() {
  const modNames = {};
  for (const mod of nativeMods.installed(app.getPath('userData'))) modNames[mod.id] = mod.name;
  return sharedLevels.list(levelsDirectory(), modNames);
}

// A level file (a World editor level, .smsworld, or a level patch, .smslevel) built from the player's own disc into
// the levels folder as `id`.
async function buildLevelInput(library, slot, input, id, release, onProgress = null) {
  if (levelPatch.isPatch(input)) {
    // a level made as whole stage archives: built again from the player's own disc (only its maker's changes are in it)
    function* discArchives() { for (const name of library.sceneFiles) yield library.read(name); }
    return sharedLevels.install(levelsDirectory(), id, release, dir => levelPatch.build(input, discArchives(), dir));
  }
  const project = worldProject(await worldPremade({ ...input, stamp: undefined }));
  return installWorldLevel(library, project, slot, id, release, onProgress);
}

// The levels the installed mods bring (a levels/ folder in a mod's folder; shared-levels.js, syncModLevels): built from
// the player's disc (build), or only put aside while their mod is off and removed with it. One at a time.
// The level being built shown with the task under way (Play waits for it).
let modLevelsTask = Promise.resolve();
function showLevelBuilding(value) {
  levelBuilding = value;
  if (active || operation) broadcast('activity', activityState());
}
function syncModLevels({ build = true } = {}) {
  const run = async () => {
    const mods = nativeMods.installed(app.getPath('userData')).map(mod => ({ ...mod, enabled: nativeMods.isEnabled(mod.id) }));
    let library = null, slot = null;
    const builder = build ? async (input, id, release) => {
      if (!library) { library = worldLib(); slot = levelSlotOf(library); }
      if (!slot) throw new Error('your game has no free stage slot for custom levels');
      const name = String(input?.name || '').trim() || id;
      showLevelBuilding({ name, done: 0, total: 0 });
      try {
        if (input?.patchFile) {
          showLevelBuilding({ name, done: 0, total: 100, kind: 'patch' });
          await installHackFile(input.patchFile, release, (hack, done, total) => showLevelBuilding({ name, done, total, kind: 'patch' }));
        }
        else await buildLevelInput(library, slot, input, id, release, (done, total) => showLevelBuilding({ name, done, total }));
      } finally { showLevelBuilding(null); }
    } : null;
    const result = await sharedLevels.syncModLevels(levelsDirectory(), mods, builder, { fetchPatch: build ? fetchModPatch : null });
    for (const id of result.built) log(`Levels: built ${id} from its mod, in ${path.join(levelsDirectory(), id)}.`);
    for (const failed of result.failed) log(`Levels: could not build ${failed.id} from the ${failed.mod} mod: ${failed.error}.`);
    for (const skipped of result.skipped) log(`Levels: the ${skipped.mod} mod's ${skipped.id} is left out: ${skipped.reason}.`);
    return result;
  };
  const task = modLevelsTask.then(run, run);
  modLevelsTask = task.catch(() => {});
  return task;
}
async function sharedLevelsLatest() {
  await refreshLevelList();
  const latest = {};
  await Promise.all(sharedLevels.catalog().map(async entry => {
    try { latest[entry.id] = await sharedLevels.latestRelease(entry, (url, options) => net.fetch(url, options)); }
    catch (error) { latest[entry.id] = { error: error.message }; }
  }));
  return latest;
}
// A level downloaded (its World editor file) and built from the player's own disc into the levels folder.
async function installSharedLevel(id) {
  const entry = sharedLevels.catalog().find(item => item.id === id);
  if (!entry) throw new Error('That level is not one the launcher offers.');
  const library = worldLib();
  const slot = levelSlotOf(library);
  if (!slot) throw new Error('Your game has no free stage slot for custom levels.');
  const fetch = (url, options) => net.fetch(url, options);
  const release = await sharedLevels.latestRelease(entry, fetch);
  let input;
  if (release.download) { // a link (Google Drive's, say): a zip of finished levels, or a level file
    const data = await sharedLevels.downloadZip(entry, release, fetch);
    if (sharedLevels.isZip(data)) {
      const ids = sharedLevels.installZip(levelsDirectory(), entry.id, release, data);
      log(`Levels: installed ${entry.name} ${release.version} (${ids.join(', ')}) in ${levelsDirectory()}.`);
      return sharedLevelsState();
    }
    try { input = JSON.parse(data.toString('utf8')); } catch (_) { throw new Error(`${entry.name}'s download is not a zip of levels or a level file.`); }
  } else input = await sharedLevels.downloadFile(entry, release, fetch);
  if (input && input.zip) {
    const ids = sharedLevels.installZip(levelsDirectory(), entry.id, release, input.zip);
    log(`Levels: installed ${entry.name} ${release.version} (${ids.join(', ')}) in ${levelsDirectory()}.`);
    return sharedLevelsState();
  }
  await buildLevelInput(library, slot, input, entry.id, release);
  log(`Levels: installed ${entry.name} ${release.version} in ${path.join(levelsDirectory(), entry.id)}.`);
  return sharedLevelsState();
}

// A zip of finished levels (level.ini and stage archives, as other tools make them) from the player's computer.
async function installLevelZip(file) {
  const data = fs.readFileSync(file);
  if (!sharedLevels.isZip(data)) throw new Error('That file is not a zip.');
  const levels = sharedLevels.zipLevels(data);
  if (!levels.length) throw new Error('The zip has no level in it (a folder with a level.ini and a stage0.szs).');
  // one level under its own id (its level.ini's, else the zip's name); several each under theirs, the player's own (no pack)
  const own = levels[0].id || path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  const ids = sharedLevels.installZip(levelsDirectory(), own, { tag: '', asset: path.basename(file) }, data, { pack: false });
  log(`Levels: installed ${ids.join(', ')} from ${file}.`);
  return { ...sharedLevelsState(), installedIds: ids };
}

// A World editor level file (.smsworld, as the Levels page downloads them) from the player's computer: built from their own
// disc into the levels folder, under the id its name gives (the same as the editor's Export, Custom level (install)).
async function installLevelFile(file) {
  let input;
  try { input = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { throw new Error('That file is not a World editor level file.'); }
  const library = worldLib();
  const slot = levelSlotOf(library);
  if (!slot) throw new Error('Your game has no free stage slot for custom levels.');
  const release = { tag: '', asset: path.basename(file) };
  const idOf = name => String(name || '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
    || path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'my-level';
  let id;
  if (levelPatch.isPatch(input)) {
    function* discArchives() { for (const name of library.sceneFiles) yield library.read(name); }
    id = idOf(input.name);
    sharedLevels.install(levelsDirectory(), id, release, dir => levelPatch.build(input, discArchives(), dir));
  } else {
    const project = worldProject(await worldPremade({ ...input, stamp: undefined }));
    id = idOf(project.name);
    await installWorldLevel(library, project, slot, id, release);
  }
  log(`Levels: installed ${id} from ${file}.`);
  return { ...sharedLevelsState(), installedIds: [id] };
}

// A level hack shared as an xdelta patch of the disc (level-hack.js), from the player's computer: applied to their own disc
// in a temporary file beside the levels folder, and the level it holds installed. In a worker, as it reads a whole disc.
function buildLevelHack(job, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'level-hack-worker.js'), { workerData: job });
    let done = false;
    worker.on('message', message => {
      if (message.percent !== undefined) { onProgress(message.percent, message.stages); return; }
      done = true;
      if (message.error) reject(Object.assign(new Error(message.error), message.code ? { code: message.code } : {}));
      else resolve(message.built);
    });
    worker.on('error', reject);
    worker.on('exit', code => { if (!done) reject(new Error(`The level patch stopped (${code}).`)); });
  });
}
async function installLevelPatch(file) {
  const built = await installHackFile(file, { tag: '', asset: path.basename(file) });
  return { ...sharedLevelsState(), installedIds: [built.levels ? `${built.name} (${built.levels.length} levels)` : built.name] };
}
// A level hack's xdelta patch applied to the player's disc and its levels installed with `release` (the Levels page's
// Install a level, or a mod's levels/ folder: syncModLevels). onBuilding(name, done, total) follows it.
async function installHackFile(file, release, onBuilding = null) {
  const library = worldLib(), slot = levelSlotOf(library), folder = levelsDirectory();
  if (!slot) throw new Error('Your game has no free stage slot for custom levels.');
  fs.mkdirSync(folder, { recursive: true });
  // (what one cut short, the launcher closed meanwhile, left behind)
  for (const name of fs.readdirSync(folder)) if (/^\.(level-patch|building-patch)-/.test(name)) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
  const space = fs.statfsSync(folder), free = space.bavail * space.bsize;
  if (free < levelHack.DISC_SIZE * 1.25) throw new Error(`Installing a level patch needs 1.8 GB free on the drive with the launcher's files, for a moment. There is ${(free / 1e9).toFixed(1)} GB.`);
  const key = crypto.randomUUID(), temp = path.join(folder, `.level-patch-${key}.iso`), dir = path.join(folder, `.building-patch-${key}`);
  const show = fields => { if (operation) { Object.assign(operation, fields); broadcast('activity', activityState()); } };
  log(`Levels: applying ${file} to your disc.`);
  try {
    const built = await buildLevelHack({ rom: library.rom, patchFile: file, slot, dir, temp }, (percent, stages) => {
      show(percent < 100
        ? { detail: `Applying the patch to a copy of your disc… ${percent}%`, percent }
        : { detail: stages ? `Making its levels… ${stages.done} of ${stages.total}` : 'Taking the level out of it…', percent: stages ? Math.floor(stages.done / stages.total * 100) : null });
      if (onBuilding) onBuilding(path.basename(file, path.extname(file)), percent < 100 ? percent : 100, 100);
    });
    if (built.levels) sharedLevels.installPack(folder, built, release, dir); // (a level for each of its worlds)
    else sharedLevels.install(folder, built.id, release, out => fs.renameSync(dir, out));
    for (const level of built.levels || [built]) {
      log(`Levels: installed ${level.name} (${level.stages.join(', ')}; ${level.shines} Shines, ${level.music} music tracks) in ${path.join(folder, level.id)}.`);
      if (level.without?.length) log(`Levels: ${level.name}: ${level.without.join(', ')} has no Shine, so the episodes after it stay locked.`);
    }
    const { moves } = built.levels ? built.levels[0] : built;
    if (moves.length) log(`Levels: ${built.name} has its own settings for how Mario moves and more, kept in its stages:\n${moves.map(line => `  ${line}`).join('\n')}`);
    if (built.left.length) log(`Levels: the patch also changes ${built.left.join(', ')}, which its level doesn't lead to: left out.`);
    return built;
  } finally {
    fs.rmSync(temp, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// A level hack a mod names by where its makers share it (its levels/<id>.ini: download, patch): downloaded and its xdelta
// patch taken out of the zip into the mod's levels folder (`file`).
async function fetchModPatch(url, pick, file, name) {
  const got = `${file}.download`, part = `${file}.part`;
  name = name || path.basename(file, path.extname(file));
  try {
    log(`Levels: downloading ${name} from ${url} into ${path.dirname(file)}.`);
    showLevelBuilding({ name, done: 0, total: 0, kind: 'download' });
    await patchDownload.download(url, got, (input, options) => net.fetch(input, options), percent => {
      showLevelBuilding({ name, done: Math.max(0, percent), total: percent >= 0 ? 100 : 0, kind: 'download' });
    });
    await patchDownload.extractPatch(got, part, pick);
    fs.renameSync(part, file);
  } finally {
    showLevelBuilding(null);
    fs.rmSync(got, { force: true });
    fs.rmSync(part, { force: true });
  }
}

// The Levels page's Install a level: one file from the player's computer, installed the way its kind is: a zip of finished
// levels (installLevelZip), a World editor level file or level patch (.smsworld, .smslevel: installLevelFile), or a level
// hack's xdelta patch of the disc (installLevelPatch). By its name's ending, else by what it starts with.
const LEVEL_KINDS = { zip: ['zip'], file: ['smsworld', 'smslevel'], patch: ['xdelta', 'xdelta3', 'vcdiff'] };
function levelKindOf(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  for (const [kind, exts] of Object.entries(LEVEL_KINDS)) if (exts.includes(ext)) return kind;
  const head = Buffer.alloc(4), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
  if (head[0] === 0x50 && head[1] === 0x4b) return 'zip';                       // PK
  if (head[0] === 0xd6 && head[1] === 0xc3 && head[2] === 0xc4) return 'patch'; // VCDIFF
  if (head.toString('latin1').trimStart().startsWith('{')) return 'file';
  return null;
}
async function installLevel(window) {
  const picked = await dialog.showOpenDialog(window, { title: 'Install a level', properties: ['openFile'], filters: [
    { name: 'Levels (zip, World editor file, xdelta patch)', extensions: Object.values(LEVEL_KINDS).flat() },
    { name: 'All files', extensions: ['*'] }] });
  if (picked.canceled || !picked.filePaths.length) return null;
  const file = picked.filePaths[0], kind = levelKindOf(file);
  if (kind === 'zip') return installLevelZip(file);
  if (kind === 'file') return installLevelFile(file);
  if (kind === 'patch') return installLevelPatch(file);
  throw new Error('That file is not a level: pick a level zip, a World editor level file (.smsworld) or a level patch (.xdelta).');
}

async function installNativeMod(id) {
  const entry = nativeMods.catalog().find(item => item.id === id);
  if (!entry) throw new Error('That mod is not one the launcher offers.');
  const problem = nativeModsState().mods.find(mod => mod.id === id)?.unavailable;
  if (problem) throw new Error(problem);
  const done = await nativeMods.download(app.getPath('userData'), entry, (url, options) => net.fetch(url, options), { api: nativeModsApi() });
  log(`Installed ${entry.name} ${done.version} in ${done.dir}.`);
  // the levels it brings, built now if the disc is ready (else at Play)
  syncModLevels().catch(error => log(`Levels: the mods' levels are built at Play (${error.message}).`));
  return nativeModsState();
}

// The game drawing with OpenGL though the player picked Vulkan, which can make it much slower: said
// plainly in the activity log, as the game's own line is easy to miss, and shown on the Play page
// (state: renderer) until Vulkan draws again.
function noteRenderer(line, settings) {
  if (settings.renderer !== 'vulkan') return;
  const seen = vulkanStatus.fromGameLine(line);
  if (!seen) return;
  const failed = seen.state === 'failed' ? seen.reason || 'Vulkan could not start' : null;
  if (seen.state === 'missing')
    log('⚠ The game is drawing with OpenGL, not the Vulkan you picked: this build of the game has no Vulkan backend, '
      + 'because its downloads failed when it was built. OpenGL can be much slower. Rebuild game, under Settings → Manage game, tries again.');
  if (seen.state === 'failed')
    log(`⚠ Vulkan could not start${seen.reason ? ` (${seen.reason})` : ''}, so the game is drawing with OpenGL, which can be much slower. `
      + 'Updating your graphics driver often fixes this; or choose OpenGL under Settings → Graphics.');
  if (seen.state !== 'missing' && config.vulkanFailed !== failed) {
    config.vulkanFailed = failed;
    try { saveConfig(); } catch (error) { log(`Could not save preferences: ${error.message}`); }
  }
}

// `extra.env` goes over the rest (the world editor's Play in game).
async function play(installation = null, session = null, extra = null) {
  keepGameSettings();
  const root = installation?.repo || requireRepo();
  // Controls, sound, display and picture choices are the player's, not the build's: an earlier install plays with them too.
  const settings = installation ? { ...installation.settings, ...playerSettings(config.settings) } : config.settings;
  const rom = port.validateRom(installation?.rom || config.rom);
  if (!binaryReady(root, settings)) throw new Error('Set up this version of the game before playing.');
  if (!port.hdVisualsInstalled(root, settings))
    throw new Error('HD visuals need to be set up. Return to the main screen to finish setup, or turn them off in Settings.');
  await levelRatingsForGame();
  // the levels the mods bring, built from this disc (or put aside while their mod is off)
  try { await syncModLevels(); } catch (error) { log(`Levels: the mods' levels could not be built (${error.message}).`); }
  const disc = port.gameDisc(root, rom, settings.eclipse);
  makeSaveBackup('before-play');
  // A player who joins plays the host's save: their own memory card stays out of it.
  const saveDir = saves.prepareSaveDirectory(session?.mode === 'join'
    ? saves.guestSaveDirectory(currentSaveDirectory()) : currentSaveDirectory());
  const recordedTools = game.toolRoot(root, settings);
  const playEnv = port.buildEnvironment(settings, disc, root,
    { customTextures: customTextureDirectory(), customCutscenes: customCutsceneDirectory() });
  const env = recordedTools
    ? buildTools.environmentAtRoot(recordedTools, { ...playEnv, SMS_SAVE_DIR: saveDir })
    : toolEnv({ ...playEnv, SMS_SAVE_DIR: saveDir });
  Object.assign(env, port.eclipseMovieEnvironment(root, settings, rom));
  // the custom levels installed (the World editor's Export, Custom level), for the game's mods to offer
  env.SMS_LEVELS_DIR = levelsDirectory();
  shieldGame(root, settings, env);
  // Changed keys go to a file of the launcher's own, so a bindings.txt kept by hand in the game folder is left alone.
  // A game older than the keyboard and mouse keys gets the whole layout the Controls page shows that way too.
  if (Object.keys(settings.keyBindings || {}).length || Object.keys(settings.padBindings || {}).length ||
      !port.gameFeatures(root).mouseKeys) {
    const file = path.join(app.getPath('userData'), 'bindings.txt');
    fs.writeFileSync(file, bindings.fileText(settings.keyBindings, settings.padBindings));
    env.SMS_BINDINGS = file;
  }
  // The prompt images the Controls page drew from these bindings (save-prompts).
  // Every style's images, Original prompts included: the pause menu's save state hint draws the buttons from them.
  env.SMS_BUTTON_PROMPT_DIR = promptDirectory();
  // What the player changes in the game's settings menu comes back to the launcher (keepGameSettings).
  env.SMS_SETTINGS_SAVE = gameSettings.file(app.getPath('userData'));
  // Unlocks are the player's, in the launcher's folder, so they survive a new game folder.
  // Eclipse's are its own (achievements-eclipse.txt), as are its icons.
  // Online, only with Earn achievements online on: without SMS_ACHIEVEMENTS the game unlocks none.
  const earning = achievements.earned(session, config.multiplayer?.achievements);
  if (!earning && achievements.supported(root, settings))
    log('Achievements are off in this online game. Turn on Earn achievements online on the Online page to unlock them while playing together.');
  if (earning && achievements.supported(root, settings)) env.SMS_ACHIEVEMENTS = achievements.file(app.getPath('userData'), settings.eclipse);
  // The achievements' icons (updateAchievementIcons), for the game's banner.
  const icons = earning && iconStore.folder(app.getPath('userData'), root, settings.eclipse);
  if (icons) env.SMS_ACHIEVEMENT_ICONS = icons;
  if (config.settings.discordPresence) env.SMS_PRESENCE = '1';
  const look = marioLookPack(rom, disc, root, settings);
  if (look) env.SMS_MARIO_LOOK = look;
  Object.assign(env, marioPack.outfitEnvironment(config.marioLook));
  // Together, each game paints the others in their own colours (theirs come over the network).
  if (session && session.mode !== 'coop') Object.assign(env, marioPaintEnvironment(rom, disc, root, settings));
  // and draws them as the characters they play (Eclipse plays as its own)
  if (session && session.mode !== 'coop' && !settings.eclipse && port.gameFeatures(root).onlineCharacters)
    await makeCharactersForOnline(root, rom);
  // Co-op: player 2 as the outfit chosen for them on the Characters page. A game with co-op always on
  // (coopAlways) takes a second player in any game alone, not only from Play co-op.
  if (session?.mode === 'coop' || (!session && port.gameFeatures(root).coopAlways)) {
    const playerTwo = await coopPlayerTwo(rom, disc, root, settings);
    Object.assign(env, playerTwo.env);
    log(`Co-op: player 2 presses START on another controller to join as ${playerTwo.name}, and holds START to leave.`);
  }
  // The game puts its version in the window title: the launcher's name for the build being played.
  const gameVersion = game.installed(root, settings)?.gameVersion;
  if (gameVersion) env.SMS_GAME_VERSION = String(gameVersion);
  // Mods from the Mods page, beside the game's own mods/ folder.
  Object.assign(env, nativeMods.environment(root, app.getPath('userData')));
  if (session) Object.assign(env, session.env);
  if (extra?.env) Object.assign(env, extra.env);
  if (portableRoot && !env.SMS_GX_SHADER_CACHE) {
    // The game only makes the folder for its default location.
    env.SMS_GX_SHADER_CACHE = portable.shaderCache(portableRoot, settings.arch);
    fs.mkdirSync(path.dirname(env.SMS_GX_SHADER_CACHE), { recursive: true });
  }
  if (portableRoot && !env.SMS_TEXTURE_PACK_CACHE) env.SMS_TEXTURE_PACK_CACHE = portable.textureCache(portableRoot);
  const cmd = settings.eclipse
    ? port.eclipseRunCommand(root, settings, disc, process.platform, env)
    : port.commandFor(root, 'run', [disc], process.platform, env);
  const startedAt = Date.now();
  startPresence(startedAt, settings.eclipse);
  onAchievement = earning ? line => announceAchievement(root, line) : null;
  onGameLine = line => noteRenderer(line, settings);
  try {
    return await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, 'Play Super Mario Sunshine', true);
  } catch (error) {
    explainDllFailure(error, root, settings, env);
    throw error;
  } finally {
    stopPresence(startedAt);
    onAchievement = null;
    onGameLine = null;
    keepGameSettings();
    try { makeSaveBackup('after-play'); }
    catch (error) { log(`Save backup failed: ${error.message}`); }
  }
}

// Mario's model from the chosen disc, read once per disc while the launcher runs.
let marioCache = null;
const characterCache = characterModel.createCache();
function marioFrom(rom) {
  if (marioCache?.rom !== rom) marioCache = { rom, model: marioModel.loadMario(rom) };
  return marioCache.model;
}

// The world editor: stages from the chosen disc, read as the editor asks for
// them. The catalog of everything placed in every stage takes a few seconds
// to build, so it's built a stage at a time, once per disc, and kept on disk.
let worldLibrary = null, worldCatalogTask = null;
function worldLib() {
  const rom = port.validateRom(config.rom);
  if (worldLibrary?.rom !== rom) { worldLibrary = new world.Library(rom); worldCatalogTask = null; }
  return worldLibrary;
}
const worldDirectory = (...parts) => path.join(app.getPath('userData'), 'world-editor', ...parts);
// Custom levels installed: a level folder each (ext/levels), the game told of it as SMS_LEVELS_DIR.
const levelsDirectory = () => path.join(app.getPath('userData'), 'levels');

function worldLevels() {
  const library = worldLib(), scenes = library.scenes();
  const worlds = [];
  const info = {};
  for (const scene of scenes) {
    const owner = world.worldOf(scene);
    let entry = worlds.find(w => w.id === owner.id);
    if (!entry) worlds.push(entry = { id: owner.id, name: owner.name, scenes: [] });
    entry.scenes.push(scene);
    info[scene] = { label: world.sceneLabel(scene), world: owner.id };
  }
  const order = id => { const i = world.WORLDS.findIndex(w => w.id === id); return i < 0 ? world.WORLDS.length : i; };
  worlds.sort((a, b) => order(a.id) - order(b.id));
  return {
    disc: { gameId: library.gameId }, worlds, scenes: info, surfaces: world.SURFACES, groundTypes: world.GROUND_TYPES, cameraTypes: world.CAMERA_TYPES,
    palette: worldStage.palette(library), paletteGroups: worldStage.PALETTE_GROUPS, prefabs: worldStage.prefabs(library),
    worldNames: Object.fromEntries(worlds.map(w => [w.id, w.name])),
    defaultScene: scenes.includes('dolpic0') ? 'dolpic0' : scenes[0],
  };
}

function worldCatalog() {
  const library = worldLib();
  const file = worldDirectory(`catalog-${library.gameId}-${library.stamp}-v${world.CATALOG_VERSION}.json`);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* not built for this disc yet */ }
  worldCatalogTask ||= world.buildCatalog(library).then(catalog => {
    fs.mkdirSync(worldDirectory(), { recursive: true });
    for (const old of fs.readdirSync(worldDirectory())) if (/^catalog-.*\.json$/.test(old)) fs.rmSync(worldDirectory(old), { force: true });
    fs.writeFileSync(file, JSON.stringify(catalog));
    return catalog;
  }).catch(error => { worldCatalogTask = null; throw error; });
  return worldCatalogTask;
}

// Model refs are "scene|path in its archive", from the catalog or a loaded stage.
// Also "palette|texture id" (a texture to paint and build with) and
// "prefab|scene|x0,z0,x1,z1" (a piece of a stage, such as a building).
function worldModel(ref) {
  const library = worldLib(), [scene, file, extra] = String(ref).split('|');
  if (scene === 'modmodel') return worldStage.modModel(library, String(ref), modModelFile(file, extra));
  if (scene === 'palette' && /^[a-z0-9-]{1,40}$/.test(file || '') && extra === undefined) return library.model(ref);
  if (scene === 'usermodel' && /^model-[0-9a-f]{12}$/.test(file || '') && (extra === undefined || /^g\d{1,4}$/.test(extra))) return library.model(ref);
  if (scene === 'prefab' && library.scenes().includes(file) && /^-?\d+,-?\d+,-?\d+,-?\d+$/.test(extra || '')) return library.model(ref);
  if (!file || file.includes('..') || (extra && !/^(npc:\d+:-?\d+,-?\d+:-?\d+,-?\d+,-?\d+:\d+|tint:\d{1,3},\d{1,3},\d{1,3})$/.test(extra))
    || !(scene === 'mario' || scene === 'common' || library.scenes().includes(scene))) throw new Error('That model isn\'t on your disc.');
  return library.model(ref);
}

const worldLevelsDirectory = () => worldDirectory('levels');
function worldLevelFile(file) {
  const resolved = path.resolve(String(file || ''));
  if (path.dirname(resolved) !== path.resolve(worldLevelsDirectory()) || !resolved.endsWith('.smsworld')) throw new Error('That level isn\'t in the world editor\'s folder.');
  return resolved;
}
// A level checked against this disc: its stage must be the one it was made on.
function worldProject(input) {
  const library = worldLib(), project = world.cleanProject(input, library.scenes());
  const stamp = library.stageStamp(project.base);
  if (project.stamp && project.stamp !== stamp)
    throw new Error(`This level was made with a different copy of ${world.sceneLabel(project.base)} (another disc, region or mod), so its changes wouldn't land in the right places.`);
  project.stamp = stamp;
  return project;
}

function worldSave(input) {
  const project = worldProject(input);
  fs.mkdirSync(worldLevelsDirectory(), { recursive: true });
  let file = null;
  try { file = input.file && worldLevelFile(input.file); } catch (_) { file = null; }
  if (!file) {
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'level';
    for (let n = 1; !file || fs.existsSync(file); n++) file = path.join(worldLevelsDirectory(), `${slug}${n > 1 ? `-${n}` : ''}.smsworld`);
  }
  fs.writeFileSync(file, JSON.stringify(project, null, 1));
  return { file };
}
function worldProjects() {
  let names = [];
  try { names = fs.readdirSync(worldLevelsDirectory()).filter(name => name.endsWith('.smsworld')); } catch (_) { return []; }
  return names.flatMap(name => {
    const file = path.join(worldLevelsDirectory(), name);
    try {
      const project = JSON.parse(fs.readFileSync(file, 'utf8'));
      return [{ file, name: String(project.name || name), base: project.base, savedAt: project.savedAt || fs.statSync(file).mtime.toISOString() }];
    } catch (_) { return []; }
  }).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
}
async function worldOpen(file) {
  const resolved = worldLevelFile(file);
  return { ...worldProject(await worldPremade(JSON.parse(fs.readFileSync(resolved, 'utf8')))), file: resolved };
}
// Things a premade level names by kind, found on this disc (world.resolvePremade).
async function worldPremade(input) {
  // its own levels too
  if (Array.isArray(input?.sublevels)) input = { ...input, sublevels: await Promise.all(input.sublevels.map(sub => worldPremade(sub))) };
  // its episodes' too
  if (Array.isArray(input?.episodes) && input.episodes.some(e => Array.isArray(e?.added) && !e.added.every(entry => entry?.source?.scene && (entry.label || entry.model))))
    input = { ...input, episodes: await Promise.all(input.episodes.map(async e => Array.isArray(e?.added) ? { ...e, added: (await worldPremade({ added: e.added })).added } : e)) };
  if (!Array.isArray(input?.added) || input.added.every(entry => entry?.source?.scene && (entry.label || entry.model))) return input;
  const resolved = world.resolvePremade(await worldCatalog(), input);
  if (resolved.unresolved) log(`World editor: this level places things this disc doesn't have, left out: ${resolved.unresolved.join(', ')}.`);
  delete resolved.unresolved;
  return resolved;
}

async function worldExport(event, input, kind) {
  const library = worldLib(), project = worldProject(input);
  const owner = BrowserWindow.fromWebContents(event.sender);
  const slug = project.name.replace(/[^\w -]+/g, '').trim() || project.base;
  const kinds = {
    szs: { name: `${project.base}.szs`, filters: [{ name: 'Stage archive', extensions: ['szs'] }] },
    'scene-bin': { name: 'scene.bin', filters: [{ name: 'Scene file', extensions: ['bin'] }] },
    collision: { name: 'map.col', filters: [{ name: 'Ground file', extensions: ['col'] }] },
    model: { name: 'map.bmd', filters: [{ name: 'Stage model', extensions: ['bmd'] }] },
    project: { name: `${slug}.smsworld`, filters: [{ name: 'World editor level', extensions: ['smsworld'] }] },
  };
  // a custom level: installed in the levels folder, for the game's own (Map Teleport's Custom levels)
  if (kind === 'level') {
    const slot = levelSlotOf(library);
    if (!slot) throw new Error('The game has no free stage slot for custom levels.');
    const id = project.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'my-level';
    const dir = path.join(levelsDirectory(), id);
    // written beside it first: a level that fails half way leaves the one installed before as it was
    const next = `${dir}.installing`;
    fs.rmSync(next, { recursive: true, force: true });
    try { await buildLevelFolder(library, project, slot, next); }
    catch (error) { fs.rmSync(next, { recursive: true, force: true }); throw error; }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(next, dir);
    const message = `Installed ${project.name} as a custom level. Play it from Map Teleport's Custom levels page (needs a game with custom levels).`;
    log(`World editor: ${message} (${dir})`);
    return { file: dir, message };
  }
  const choice = kinds[kind];
  if (!choice) throw new Error('The world editor can\'t export that.');
  const chosen = await dialog.showSaveDialog(owner, { title: 'Export level', defaultPath: path.join(app.getPath('documents'), choice.name), filters: choice.filters });
  if (chosen.canceled || !chosen.filePath) return null;
  let data, message;
  if (kind === 'szs') {
    const built = world.buildArchive(library, project);
    data = built.data;
    message = `Exported ${path.basename(chosen.filePath)}${built.copied ? `, with ${built.copied} model and animation files from other stages` : ''}. It replaces data/scene/${project.base}.szs in an extracted game.`;
  } else if (kind === 'scene-bin') {
    data = require('./scene-bin').serialize(world.buildScene(library, project).tree);
    message = `Exported ${path.basename(chosen.filePath)}. Models from other stages aren't in it; export a stage archive to bring them along.`;
  } else if (kind === 'collision') {
    data = world.buildCollision(library, project);
    message = `Exported ${path.basename(chosen.filePath)}.`;
  } else if (kind === 'model') {
    data = world.buildModel(library, project) || library.files(project.base).get('map/map/map.bmd');
    if (!data) throw new Error('This stage has no model.');
    message = `Exported ${path.basename(chosen.filePath)}. It replaces map/map/map.bmd in data/scene/${project.base}.szs.`;
  } else {
    data = Buffer.from(JSON.stringify(project, null, 1));
    message = `Exported ${path.basename(chosen.filePath)}. Anyone with the same disc can open it with Open → Import.`;
  }
  fs.writeFileSync(chosen.filePath, data);
  log(`World editor: ${message}`);
  return { file: chosen.filePath, message };
}

// Play in game: the level exported into a folder of its own that the game
// lays over its disc (SMS_MOD), then the game started on a memory card of
// its own (the player's saves stay out of it) and sent to the level's stage
// (SMS_WARP): straight there with SMS_WARP_DIRECT, or, in games before it,
// through the title and file select by scripted presses (SMS_AUTOPRESS). On
// every screen on the way, A takes the choice already picked (Yes to make a
// file, No to hearing an explanation again), and right walks Mario under
// file B; once the stage has loaded, the presses stop.
function worldPlayPresses(skipsIntro) {
  const presses = [];
  const press = (at, control, hold) => presses.push([at, `${control}@${at}+${hold}`]);
  // Without SMS_SKIP_INTRO (older games), A skips the logos and opening movie first.
  const title = skipsIntro ? 600 : 1500;
  if (!skipsIntro) for (let at = 150; at < title - 200; at += 100) press(at, 'A', 6);
  press(title, 'START', 8);
  press(title + 150, 'START', 8);
  // File select and the "hear my explanation again?" prompt (right keeps No)
  // are done by about title + 1000; the level's intro runs until about
  // title + 1300, when Mario becomes playable, so the presses stop before
  // they can make him jump or walk.
  for (let at = title + 300; at <= title + 1200; at += 100) { press(at, 'A', 6); press(at + 55, 'STICK_RIGHT', 10); }
  return presses.sort((a, b) => a[0] - b[0]).map(p => p[1]).join(',');
}

async function worldPlay(input) {
  const library = worldLib(), project = worldProject(input);
  const root = requireRepo(), settings = config.settings;
  if (settings.eclipse) throw new Error('Turn off Super Mario Eclipse in Settings to play your levels in the game.');
  if (!binaryReady(root, settings)) throw new Error('Set up the game on the Play page first, then play your level in it.');
  const source = file => { try { return fs.readFileSync(path.join(root, file), 'utf8'); } catch (_) { return ''; } };
  if (!fs.existsSync(path.join(root, 'decomp-patches', 'port-02-warp-after-file-select.patch')) || !source('platform/pad/pad.cpp').includes('SMS_AUTOPRESS'))
    throw new Error('This version of the game can\'t start in a level. Update the game, then try again.');
  const start = world.stageStart(library, project.base);
  if (!start) throw new Error(`The game has no way to start in ${world.sceneLabel(project.base)}.`);
  const folder = worldDirectory('play'), card = worldDirectory('play-card');
  for (const dir of [folder, card]) fs.rmSync(dir, { recursive: true, force: true });
  // A game with custom levels (ext/levels) plays the level in a stage slot the disc leaves empty,
  // as a level folder: no stage of the game is replaced.
  const slot = fs.existsSync(path.join(root, 'ext', 'levels', 'game', 'levels_game.cpp')) ? levelSlotOf(library) : null;
  if (slot) return worldPlayLevel(library, project, slot, folder, card, source, input?.playEpisode);
  const sceneFile = path.join(folder, 'files', 'data', 'scene', `${project.base}.szs`);
  fs.mkdirSync(path.dirname(sceneFile), { recursive: true });
  fs.mkdirSync(card, { recursive: true });
  fs.writeFileSync(sceneFile, world.buildArchive(library, project).data);
  // its own levels, that its stage exits lead to: each in place of the stage it's built on
  for (const sub of project.sublevels || []) {
    if (!world.stageStart(library, sub.base)) throw new Error(`The game has no way into ${world.sceneLabel(sub.base)}, which ${sub.name} is built on.`);
    fs.writeFileSync(path.join(folder, 'files', 'data', 'scene', `${sub.base}.szs`), world.buildArchive(library, sub).data);
  }
  // The title card and pause menu name the level, not the stage it's built on:
  // a folder named after common.szs puts these files inside it.
  for (const [file, data] of Object.entries(world.playTexts(library, project, start))) {
    const target = path.join(folder, 'files', 'data', 'common.szs', ...file.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
  log(`World editor: playing ${project.name} in ${world.sceneLabel(project.base)} (area ${start.area}, episode ${start.episode})${(project.sublevels || []).length ? `, with ${project.sublevels.map(sub => `${sub.name} in ${world.sceneLabel(sub.base)}`).join(' and ')}` : ''}.`);
  // A game with ext/warp starts in the level straight away, behind a black
  // screen, as a multiplayer guest joins; older ones go through the title and
  // file select by presses.
  const direct = fs.existsSync(path.join(root, 'ext', 'warp', 'game', 'warp_game.cpp'));
  return play(null, null, { env: {
    SMS_MOD: folder, SMS_WARP: `${start.area},${start.episode}`, SMS_SAVE_DIR: card, SMS_SKIP_INTRO: '1', SMS_SKIP_MOVIES: '1',
    ...direct ? { SMS_WARP_DIRECT: '1' } : { SMS_AUTOPRESS: worldPlayPresses(source('platform/port_runtime.cpp').includes('SMS_SKIP_INTRO')) },
  } });
}

// The custom levels' slot, with as many stages as the game makes room for (its kSlotStages: 20 since the game of
// December 16; the slot's own 10 before)
function levelSlotOf(library) {
  const slot = world.levelSlot(library);
  if (!slot) return slot;
  try {
    const found = fs.readFileSync(path.join(config.repo || '', 'ext', 'levels', 'game', 'levels_game.cpp'), 'utf8').match(/kSlotStages = (\d+)/);
    if (found) return { ...slot, episodes: Math.max(slot.episodes, Math.min(32, Number(found[1]))) };
  } catch (_) {}
  return slot;
}
// A level's folder (level-folder.js) built in a worker thread, so the launcher's window goes on while a big level's
// stages are built (one of 19 took about a minute); on this thread where a worker can't start.
function buildLevelFolder(library, project, slot, dir, onProgress = null) {
  return new Promise((resolve, reject) => {
    let started = false;
    const here = () => { try { resolve(levelFolder.writeLevelFolder(library, project, slot, dir, onProgress)); } catch (error) { reject(error); } };
    let worker;
    try { worker = new Worker(path.join(__dirname, 'level-build-worker.js'), { workerData: { rom: library.rom, project, slot, dir } }); } catch (_) { here(); return; }
    worker.on('message', message => {
      started = true;
      if (message.progress) { onProgress?.(message.progress.done, message.progress.total); return; }
      if (message.error) reject(new Error(message.error));
      else resolve(message.written);
    });
    worker.on('error', error => (started ? reject(error) : here()));
    worker.on('exit', code => { if (!started) reject(new Error(`The level build stopped (${code}).`)); });
  });
}
// A World editor level built (buildLevelFolder) and installed in the levels folder as `id` (shared-levels.js, install).
async function installWorldLevel(library, project, slot, id, release, onProgress = null) {
  const built = path.join(levelsDirectory(), `.building-${id}-${crypto.randomUUID()}`);
  fs.mkdirSync(levelsDirectory(), { recursive: true });
  try {
    await buildLevelFolder(library, project, slot, built, onProgress);
    return sharedLevels.install(levelsDirectory(), id, release, dir => fs.renameSync(built, dir));
  } finally { fs.rmSync(built, { recursive: true, force: true }); }
}

async function worldPlayLevel(library, project, slot, folder, card, source, playEpisode = 0) {
  const level = path.join(folder, 'level');
  fs.mkdirSync(card, { recursive: true });
  const written = await buildLevelFolder(library, project, slot, level);
  // the episode being edited, played straight away (not the episode select)
  const episode = Math.min(Math.max(0, Number(playEpisode) || 0), written.episodes - 1);
  log(`World editor: playing ${project.name} as a custom level (area ${slot.area}${written.episodes > 1 ? `, episode ${episode + 1} of ${written.episodes}` : ''}${(project.sublevels || []).length ? `, with ${project.sublevels.map(sub => sub.name).join(' and ')}` : ''}).`);
  const direct = fs.existsSync(path.join(requireRepo(), 'ext', 'warp', 'game', 'warp_game.cpp'));
  return play(null, null, { env: {
    SMS_LEVEL: level, SMS_WARP: `${slot.area},${episode}`, SMS_SAVE_DIR: card, SMS_SKIP_INTRO: '1', SMS_SKIP_MOVIES: '1',
    ...direct ? { SMS_WARP_DIRECT: '1' } : { SMS_AUTOPRESS: worldPlayPresses(source('platform/port_runtime.cpp').includes('SMS_SKIP_INTRO')) },
  } });
}

// A picture of the player's as a texture for their level: read (PNG, JPEG,
// WebP or BMP), each side made the nearest power of two from 8 to 512 (keeping
// its shape as near as that allows), and kept as a PNG.
const worldTextureSide = v => 2 ** Math.max(3, Math.min(9, Math.round(Math.log2(Math.max(1, v)))));
// A picture (from a file or inside a model) as RGBA with sides a power of two from 8 to 512.
function worldPicture(image) {
  if (image.isEmpty()) throw new Error('That isn\'t a picture the launcher can read (PNG, JPEG, WebP or BMP).');
  const size = image.getSize(), width = worldTextureSide(size.width), height = worldTextureSide(size.height);
  const resized = width === size.width && height === size.height ? image : image.resize({ width, height, quality: 'best' });
  // Chromium's pixels: blue, green, red, alpha, with colour multiplied by alpha.
  const bgra = resized.toBitmap(), rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = bgra[i + 3], undo = a ? 255 / a : 0;
    rgba[i] = Math.min(255, Math.round(bgra[i + 2] * undo)); rgba[i + 1] = Math.min(255, Math.round(bgra[i + 1] * undo));
    rgba[i + 2] = Math.min(255, Math.round(bgra[i] * undo)); rgba[i + 3] = a;
  }
  return { width, height, rgba, original: size };
}
async function worldTextureImport(event) {
  const chosen = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Add your own texture', properties: ['openFile'],
    filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
  if (chosen.canceled || !chosen.filePaths[0]) return null;
  const file = chosen.filePaths[0];
  if (fs.statSync(file).size > 64 << 20) throw new Error('That picture is too large.');
  const { width, height, rgba, original: size } = worldPicture(nativeImage.createFromPath(file));
  let seeThrough = false;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 128) { seeThrough = true; break; }
  const png = require('./texture-image').writePng(width, height, rgba);
  const label = path.basename(file, path.extname(file)).replace(/[_-]+/g, ' ').replace(/[^\w ()'.,-]+/g, '').trim().slice(0, 40) || 'My texture';
  return { id: `user-${crypto.createHash('sha1').update(png).digest('hex').slice(0, 12)}`, label, png: png.toString('base64'), width, height, cutout: seeThrough,
    resized: width !== size.width || height !== size.height, original: size };
}

// Mods' own models for objects a level marks for them (a mod's enemy standing on an invisible coin named
// "Gingerbread 1"): each installed mod's editor/markers.ini, lines of "Name # = model.obj, label" (# a number),
// the OBJ files beside it. They live in the mod, so the editor shows whatever version of it is installed.
const MOD_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/, MOD_FILE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}\.obj$/;
// The mods the game runs: the Mods page's, then the game's own mods/ folder's (one unzipped there by hand).
function modFolders() {
  const out = nativeMods.installed(app.getPath('userData')).map(mod => ({ id: mod.id, name: mod.name, dir: mod.dir }));
  const root = config.repo && fs.existsSync(config.repo) ? config.repo : null;
  let names = [];
  try { names = root ? fs.readdirSync(path.join(root, 'mods'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : []; } catch (_) {}
  for (const name of names) {
    const dir = path.join(root, 'mods', name), ini = nativeMods.parseIni((() => { try { return fs.readFileSync(path.join(dir, 'mod.ini'), 'utf8'); } catch (_) { return ''; } })());
    const id = ini.id || name;
    if (Object.keys(ini).length && !out.some(mod => mod.id === id)) out.push({ id, name: ini.name || id, dir });
  }
  return out;
}
function modEditorFolder(id) {
  const mod = MOD_ID.test(String(id)) && modFolders().find(m => m.id === id);
  return mod ? path.join(mod.dir, 'editor') : null;
}
function worldModMarkers() {
  const out = [];
  for (const mod of modFolders()) {
    if (!MOD_ID.test(mod.id) || !nativeMods.isEnabled(mod.id)) continue;
    let text = '';
    try { text = fs.readFileSync(path.join(mod.dir, 'editor', 'markers.ini'), 'utf8'); } catch (_) { continue; }
    for (const raw of text.split(/\r?\n/).slice(0, 64)) {
      const line = raw.trim(), eq = line.indexOf('=');
      if (!line || line[0] === '#' || line[0] === ';' || eq <= 0) continue;
      const name = line.slice(0, eq).trim().slice(0, 60), [file, ...label] = line.slice(eq + 1).split(',').map(v => v.trim());
      if (!name || !MOD_FILE.test(file || '') || !fs.existsSync(path.join(mod.dir, 'editor', file))) continue;
      out.push({ mod: mod.id, modName: mod.name, name, label: (label.join(', ') || file).slice(0, 40), ref: `modmodel|${mod.id}|${file}` });
    }
  }
  return out;
}
const modModels = new Map();  // "id|file" -> { stamp, encoded }
function modModelFile(id, file) {
  const folder = modEditorFolder(id);
  if (!folder || !MOD_FILE.test(String(file || ''))) throw new Error('That mod model isn\'t installed.');
  const target = path.join(folder, file), stat = fs.statSync(target);
  if (stat.size > 32 << 20) throw new Error('That mod model is too large.');
  const key = `${id}|${file}`, stamp = `${stat.size}-${stat.mtimeMs}`, known = modModels.get(key);
  if (known?.stamp === stamp) return known.encoded;
  const near = () => null;  // vertex colours only: no .mtl or pictures
  const data = require('./obj-glb').objToGlb(fs.readFileSync(target, 'utf8'), near);
  const read = worldModels.readGlb(data, bytes => worldPicture(nativeImage.createFromBuffer(bytes)));
  const encoded = worldModels.encodeModel({ id: `model-${crypto.createHash('sha1').update(key + stamp).digest('hex').slice(0, 12)}`, label: path.basename(file, '.obj'), ...read });
  modModels.set(key, { stamp, encoded });
  return encoded;
}

// A 3D model of the player's (binary glTF, .glb) for their level, read into
// parts with their textures as the game needs them.
async function worldModelImport(event) {
  const chosen = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Add your own 3D model', properties: ['openFile'],
    filters: [{ name: '3D models (binary glTF or OBJ)', extensions: ['glb', 'obj'] }] });
  if (chosen.canceled || !chosen.filePaths[0]) return null;
  const file = chosen.filePaths[0];
  if (fs.statSync(file).size > 128 << 20) throw new Error('That model is too large.');
  let data = fs.readFileSync(file);
  // An OBJ, with its .mtl and pictures from beside it (or below it), as a .glb
  if (/\.obj$/i.test(file)) {
    const folder = path.dirname(file);
    const near = name => {
      const target = path.resolve(folder, String(name));
      if (path.relative(folder, target).startsWith('..') || path.isAbsolute(path.relative(folder, target))) return null;
      try { return fs.statSync(target).isFile() && fs.statSync(target).size <= 64 << 20 ? fs.readFileSync(target) : null; } catch (_) { return null; }
    };
    data = require('./obj-glb').objToGlb(data.toString('utf8'), near);
  }
  const read = worldModels.readGlb(data, bytes => worldPicture(nativeImage.createFromBuffer(bytes)));
  const label = path.basename(file, path.extname(file)).replace(/[_-]+/g, ' ').replace(/[^\w ()'.,-]+/g, '').trim().slice(0, 40) || 'My model';
  const id = `model-${crypto.createHash('sha1').update(data).digest('hex').slice(0, 12)}`;
  return worldModels.encodeModel({ id, label, ...read });
}

// A texture's picture saved where the player picks (to paint over it and bring it back).
async function worldSavePicture(event, png, name) {
  const data = Buffer.from(String(png || ''), 'base64');
  if (data.length < 8 || data.readUInt32BE(0) !== 0x89504e47) throw new Error('That isn\'t a picture.');
  const chosen = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Save the texture',
    defaultPath: path.join(app.getPath('pictures'), `${String(name || 'texture').replace(/[^\w .()-]+/g, '_').slice(0, 60)}.png`), filters: [{ name: 'PNG picture', extensions: ['png'] }] });
  if (chosen.canceled || !chosen.filePath) return null;
  fs.writeFileSync(chosen.filePath, data);
  return { file: chosen.filePath };
}

// A Source engine map (.bsp) as a World editor level (bsp-import.js), off the main thread (here when a worker can't start).
function convertBsp(file) {
  const options = { name: path.basename(file).replace(/\.bsp$/i, '').replace(/[^\w .,()'-]+/g, ' ').trim().slice(0, 40) || 'Source map',
    source: path.basename(file) };
  return new Promise((resolve, reject) => {
    let started = false;
    const here = () => { try { resolve(bspImport.convert(fs.readFileSync(file), options)); } catch (error) { reject(error); } };
    let worker;
    try { worker = new Worker(path.join(__dirname, 'bsp-import-worker.js'), { workerData: { file, options } }); } catch (_) { here(); return; }
    worker.on('message', message => {
      started = true;
      if (message.error) reject(new Error(message.error));
      else resolve(message);
    });
    worker.on('error', error => (started ? reject(error) : here()));
  });
}

async function worldImport(event, kind) {
  if (kind === 'bsp') {
    const chosen = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Import a Source map', properties: ['openFile'],
      filters: [{ name: 'Source engine map (TF2, CS:S, HL2)', extensions: ['bsp'] }] });
    if (chosen.canceled || !chosen.filePaths[0]) return null;
    if (fs.statSync(chosen.filePaths[0]).size > 512 << 20) throw new Error('That map is too large to bring over.');
    const started = Date.now();
    const { level, stats } = await convertBsp(chosen.filePaths[0]);
    log(`World editor: brought ${path.basename(chosen.filePaths[0])} over in ${((Date.now() - started) / 1000).toFixed(1)} s: ${stats.models} models, ${stats.textures} textures, ${stats.teleports} teleports${stats.dropped ? `; ${stats.dropped} of its smallest models left out (a level holds 16)` : ''}.`);
    return worldProject(await worldPremade(level));
  }
  const chosen = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Import a level', properties: ['openFile'], filters: [{ name: 'World editor level', extensions: ['smsworld'] }] });
  if (chosen.canceled || !chosen.filePaths[0]) return null;
  const stat = fs.statSync(chosen.filePaths[0]);
  if (stat.size > 256 << 20) throw new Error('That file is too large to be a level.');
  let input;
  try { input = JSON.parse(fs.readFileSync(chosen.filePaths[0], 'utf8')); } catch (_) { throw new Error('That file isn\'t a level from the world editor.'); }
  return worldProject(await worldPremade(input));
}

// Customize Mario's colours for the game: Mario's textures repainted, as a
// pack the game reads before its texture packs (SMS_MARIO_LOOK). Painted from
// the disc the game plays (Eclipse's own, with Eclipse on), so the names match
// what the game loads, with the preview's colours from the player's disc.
// Made again only when the colours, the disc or the HD images change; never in
// the way of playing. Mario's mouth, which Eclipse's Luigi and Il Piantissimo
// draw too, is painted only for a game that keeps them out of the look.
function marioLookPack(rom, disc, root, settings) {
  const directory = path.join(app.getPath('userData'), 'mario-look');
  const look = marioColors.normalizeLook(config.marioLook);
  if (!look.inGame || !Object.keys(look.colors).length) {
    if (!look.inGame && Object.keys(look.colors).length) log('Mario keeps his usual colours: Use in the game is off in Customize Mario.');
    fs.rmSync(directory, { recursive: true, force: true });
    return null;
  }
  try {
    const started = Date.now();
    const made = marioPack.bake({ rom: disc, look, references: marioFrom(rom).references, directory,
      packDirectories: port.texturePackFolders(settings, root, customTextureDirectory()),
      othersKeepOwn: port.gameFeatures(root).characterLook });
    if (Date.now() - started > 250) log(`Painted Mario in your colours in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    return made;
  } catch (error) {
    log(`Mario keeps his usual colours: ${error.message}`);
    return null;
  }
}

// A character of the launcher's (character-roster.js) made from the disc into the game's mods/characters, off the
// main thread (a worker that can't start, as in some packaged builds, makes it here instead).
function makeCharacter(root, rom, id, progress = () => {}) {
  const job = { root, rom, id };
  return new Promise((resolve, reject) => {
    let started = false;
    const here = () => { try { characterRoster.build(job.root, job.rom, job.id, progress); resolve(); } catch (error) { reject(error); } };
    let worker;
    try { worker = new Worker(path.join(__dirname, 'character-build-worker.js'), { workerData: job }); } catch (_) { here(); return; }
    worker.on('message', message => {
      started = true;
      if (message.progress) progress(message.progress);
      else if (message.error) reject(new Error(message.error));
      else resolve();
    });
    worker.on('error', error => (started ? reject(error) : here()));
  });
}

// Online, each game draws the other players as the characters they play, from its own copy of each: every
// character not made yet is made from the disc before the game starts (once; the Character tab makes them too).
// One that can't be made (Luigi without Eclipse set up) is drawn as Mario; never in the way of playing.
async function makeCharactersForOnline(root, rom) {
  const missing = characterRoster.list(root).filter(character => character.id !== 'mario' && !character.ready && character.makeable);
  if (!missing.length) return;
  log(`Making ${missing.length === 1 ? missing[0].name : `${missing.length} characters`} from your disc, so you see the others as who they play.`);
  for (const character of missing) {
    try {
      await makeCharacter(root, rom, character.id);
      log(`Made ${character.name} from your disc.`);
    } catch (error) {
      log(`${character.name} couldn't be made (${error.message}): anyone playing as them shows as Mario.`);
    }
  }
}

// Multiplayer: what the game needs to paint the other players in their colours (SMS_MARIO_PAINT, a folder of
// Mario's pictures and their paint maps) and to send its own (SMS_MULTIPLAYER_LOOK). Without them everyone keeps
// their character's colours; never in the way of playing. Painted from the disc the game plays, as marioLookPack
// is (Eclipse's Mario with Eclipse on, in a folder of its own so switching doesn't paint him again).
function marioPaintEnvironment(rom, disc, root, settings) {
  const env = { SMS_MULTIPLAYER_LOOK: marioPack.lookText(config.marioLook) };
  const paint = marioPaint(rom, disc, root, settings, 'the other players', 'The other players keep their characters\' colours');
  if (paint) env.SMS_MARIO_PAINT = paint;
  return env;
}
// Mario's textures sorted into colour regions (marioPack.bakePaint), for the game to paint another Mario in
// someone's colours (`whom`); null, said with `failed`, when it can't be made.
function marioPaint(rom, disc, root, settings, whom, failed) {
  try {
    const started = Date.now();
    const paint = marioPack.bakePaint({ rom: disc, references: marioFrom(rom).references,
      directory: path.join(app.getPath('userData'), settings.eclipse ? 'mario-paint-eclipse' : 'mario-paint'),
      packDirectories: port.texturePackFolders(settings, root, customTextureDirectory()) });
    if (Date.now() - started > 250) log(`Got Mario ready to paint ${whom} in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    return paint || null;
  } catch (error) {
    log(`${failed}: ${error.message}`);
    return null;
  }
}

// The outfit chosen as co-op's player 2 on the Characters page, or null for the game's own Luigi.
function coopOutfit() {
  const { slots, coop } = config.marioOutfits;
  return Number.isInteger(coop) && slots[coop] ? slots[coop] : null;
}
// Split-screen co-op's player 2 (SMS_COOP_CHARACTER, ext/coop): the outfit chosen for them, its character
// made from the disc first if it isn't yet, and Mario's in the outfit's colours (SMS_COOP_LOOK, painted from
// SMS_MARIO_PAINT as online players are). The game's own Luigi without one, with Super Mario Eclipse (which
// plays its own characters), or with a game version from before. Returns the environment and who joins.
async function coopPlayerTwo(rom, disc, root, settings) {
  const luigi = { env: {}, name: 'Luigi' }, outfit = coopOutfit();
  if (!outfit) return luigi;
  if (settings.eclipse) {
    log(`Co-op: with Super Mario Eclipse on, player 2 is Eclipse's own, not ${outfit.name}.`);
    return luigi;
  }
  if (!port.gameFeatures(root).coopCharacter) {
    log(`Co-op: player 2 is Luigi in this game version. Update the game to play player 2 as ${outfit.name}.`);
    return luigi;
  }
  const character = characterRoster.list(root).find(c => c.id === outfit.character);
  if (!character) return luigi;
  if (!character.ready) {
    if (!character.makeable) {
      log(`Co-op: ${character.name} comes from Super Mario Eclipse and isn't made yet, so player 2 is Luigi. Set up Eclipse once to make ${character.name}.`);
      return luigi;
    }
    log(`Making ${character.name} from your disc for player 2.`);
    try { await makeCharacter(root, rom, character.id); log(`Made ${character.name} from your disc.`); }
    catch (error) {
      log(`${character.name} couldn't be made (${error.message}), so player 2 is Luigi.`);
      return luigi;
    }
  }
  const env = { SMS_COOP_CHARACTER: character.id };
  // Mario in the outfit's colours; with Use in the game off, his usual ones, as for player 1
  const look = character.id === 'mario' && config.marioLook.inGame ? marioPack.lookText(outfit.look) : '';
  const paint = look && marioPaint(rom, disc, root, settings, 'player 2', `Player 2 keeps Mario's usual colours`);
  if (paint) Object.assign(env, { SMS_COOP_LOOK: look, SMS_MARIO_PAINT: paint });
  return { env, name: outfit.name };
}

// Custom textures (port.customTextureDirectory): the player's own texture packs, in the launcher's folder
// (the portable folder for the portable launcher).
function customTextureDirectory() { return port.customTextureDirectory(app.getPath('userData')); }
// Custom cutscenes (port.customCutsceneDirectory): the player's own movies, kept the same way.
function customCutsceneDirectory() { return port.customCutsceneDirectory(app.getPath('userData')); }

// Time spent in the game, in milliseconds, for Discord; kept apart from preferences.
function playtimeFile() { return path.join(app.getPath('userData'), 'playtime.json'); }

function playtime() {
  try {
    const { ms } = JSON.parse(fs.readFileSync(playtimeFile(), 'utf8'));
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  } catch (_) { return 0; }
}

// The Achievements page: every achievement of the game folder's list, and the player's unlocks;
// without the icons, the tab offers to download them first.
// The game folder the page reads, or null before one is set up: the launcher's lists and icons serve then.
function achievementsRoot() { return config.repo && fs.existsSync(config.repo) ? config.repo : null; }

function achievementsState() {
  const root = achievementsRoot();
  return { ...achievements.state(root, config.settings, app.getPath('userData')),
    iconsNeeded: iconStore.wanted(app.getPath('userData'), root), seen: config.achievementsSeen };
}
// The Achievements tab stands out until it is first opened.
function markAchievementsSeen() {
  if (config.achievementsSeen) return;
  config.achievementsSeen = true;
  saveConfig();
}

// Small copies of the icons for the page (the files are 512 px), made once each.
const achievementIconCache = new Map();
function achievementIcons() {
  const root = achievementsRoot();
  const eclipse = Boolean(config.settings.eclipse);
  const directory = iconStore.folder(app.getPath('userData'), root, eclipse), icons = {};
  if (!directory) return {};
  for (const { id } of achievements.readList(root, eclipse) || []) {
    const fileName = achievements.iconFile(directory, id);
    if (!achievementIconCache.has(fileName)) {
      const image = nativeImage.createFromPath(fileName);
      achievementIconCache.set(fileName, image.isEmpty() ? null : image.resize({ width: 128, quality: 'best' }).toDataURL());
    }
    if (achievementIconCache.get(fileName)) icons[id] = achievementIconCache.get(fileName);
  }
  return icons;
}

// An unlock as it happens: the page marks it at once, and the log says which.
function announceAchievement(root, line) {
  const unlock = achievements.parseLine(line);
  if (!unlock) return;
  const item = (achievements.readList(root, unlock.eclipse) || []).find(entry => entry.id === unlock.id);
  log(`🏆 Achievement unlocked: ${item ? item.title : `#${unlock.id}`}`);
  broadcast('achievement', unlock);
}

// Discord shows the game only while it runs, and only with the setting on. In a room game (hosted or joined) it is
// one friends can be invited to from Discord: `discordParty`, { code, players, maxPlayers, public }.
let presenceShown = null, discordParty = null;
function showPresence() {
  if (!presenceShown || !discordPresence) return;
  const { game, startedAt, eclipse, before } = presenceShown;
  discordPresence.set(presence.activity(game, { startedAt, eclipse, playtime: before + Date.now() - startedAt, party: discordParty }));
}

function setDiscordParty(party) {
  discordParty = party;
  showPresence();
}

function startPresence(startedAt, eclipse) {
  if (!config.settings.discordPresence) return;
  discordClient();
  presenceShown = { game: null, startedAt, eclipse, before: playtime() };
  onPresence = line => {
    const game = presence.parseLine(line);
    if (game && presenceShown) { presenceShown.game = game; showPresence(); }
  };
  showPresence();
}

function stopPresence(startedAt) {
  onPresence = null;
  presenceShown = null;
  discordPresence?.stop();
  try { fs.writeFileSync(playtimeFile(), JSON.stringify({ ms: playtime() + Date.now() - startedAt })); }
  catch (error) { log(`Could not save play time: ${error.message}`); }
}

// Update & play asks for the update even when updates are not automatic.
async function launchGame(session = null, update = config.settings.autoUpdate) {
  requireRepo();
  port.validateRom(config.rom);
  if (!buildReady() || (update && !game.isCurrent(config.repo, config.settings, currentSource()))) await build();
  if (!port.hdVisualsInstalled(config.repo, config.settings)) await installTextures();
  else await updateTextureExtras(config.repo, config.settings);
  await updateLanguagePack(config.repo, config.settings);
  await updateEclipseMaps(config.repo, config.settings);
  await updateEclipseTextures(config.repo, config.settings);
  await updateAchievementIcons(config.repo);
  // last checks, with the game as it will run (multiplayer: the network check is done, the host's version matches)
  if (session?.beforePlay) await session.beforePlay();
  return play(null, session);
}

// The Multiplayer window's fields, kept for next time. Host Game and Join throw a sentence for a field that is wrong
// (`strict`); saving as the player types keeps the last good port or player count instead, so the other fields are
// still kept.
function saveMultiplayer(input = {}, { strict = true } = {}) {
  const checked = parse => (text, previous) => {
    if (text === undefined) return previous;
    try { return parse(text); } catch (error) { if (strict) throw error; return previous; }
  };
  const portField = checked(multiplayer.parsePort), mostField = checked(multiplayer.parseMaxPlayers);
  const value = { name: multiplayer.playerName(input.name, ''), address: String(input.address ?? config.multiplayer.address).trim().slice(0, 255),
    hostPort: portField(input.hostPort, config.multiplayer.hostPort), joinPort: portField(input.joinPort, config.multiplayer.joinPort),
    maxPlayers: mostField(input.maxPlayers, config.multiplayer.maxPlayers ?? multiplayer.DEFAULT_MAX_PLAYERS),
    public: typeof input.public === 'boolean' ? input.public : config.multiplayer.public === true,
    collision: typeof input.collision === 'boolean' ? input.collision : config.multiplayer.collision === true,
    achievements: typeof input.achievements === 'boolean' ? input.achievements : config.multiplayer.achievements === true,
    recent: config.multiplayer.recent || [] };
  config.multiplayer = value;
  saveConfig();
  return value;
}

// The game build a host must also be running for this game to join it: the
// game's commit (as the game names its build), with Eclipse marked.
function localGameBuild() {
  const installed = config.repo && game.installed(config.repo, config.settings);
  if (!installed?.commit) return null;
  return `${installed.commit.slice(0, 12)}${config.settings.eclipse ? '-eclipse' : ''}`;
}

// This player's game build, game version and launcher version, to compare with a host's and to show both when they
// differ. `built` false: the game is about to be built or updated, so its build is compared after that (null here).
function localVersions(built = true) {
  const installed = built && config.repo && game.installed(config.repo, config.settings);
  return { build: built ? localGameBuild() : null, version: installed?.gameVersion || currentSource().version || null,
    launcher: app.getVersion() };
}

// The network check (src/nat.js) holds the port a hosted game listens on for a few seconds: one runs at a time, and
// Host Game waits for it to let go of the port.
let natCheck = null, lastNat = null;
function checkNat(input) {
  if (!natCheck) {
    let port = multiplayer.DEFAULT_PORT;
    try { port = multiplayer.parsePort(input?.port); } catch (_) { /* the default */ }
    natCheck = nat.detect({ port }).then(result => {
      // what to give friends: the public address with the port players reach (the hosting port, or the router's
      // own when it showed the port open under another number), as an invite code too, and the address on this network
      const reach = result.canHost && result.publicPort && !result.portBusy ? result.publicPort : port;
      const lan = multiplayer.lanAddresses()[0] || null;
      result.share = result.publicAddress ? { address: result.publicAddress, port: reach,
        invite: multiplayer.inviteCode(result.publicAddress, reach), lan: lan && `${lan}:${port}` } : null;
      lastNat = result;
      return result;
    }).finally(() => { natCheck = null; });
  }
  return natCheck;
}

// Discord game invites. The launcher stays connected to Discord while it is open (with the Discord setting on), so a
// friend's invite accepted in Discord joins their room here; with the launcher closed, Discord starts it first.
function discordClient() {
  return discordPresence ||= discord.createPresence({ log, onJoin: joinFromDiscord, onJoinRequest: discordJoinRequest });
}

function syncDiscord() {
  if (config.settings.discordPresence) registerDiscordLaunch();
  if (config.settings.discordPresence || launchedByDiscord) discordClient().listen(true);
  else discordPresence?.listen(false);
}

function startedByDiscord() {
  launchedByDiscord = true;
  if (app.isReady() && config) syncDiscord();
}

// What Discord runs to start the launcher: the installed launcher, the portable .exe or the AppImage (Linux, like
// Steam's shortcut, with --no-sandbox). Not in development, where it would start Electron.
let discordLaunchRegistered = false;
function registerDiscordLaunch() {
  if (discordLaunchRegistered || !app.isPackaged) return;
  discordLaunchRegistered = true;
  const { execPath } = relaunchOptions({ argv: [], env: process.env, packaged: true, platform: process.platform, execPath: process.execPath });
  try {
    discord.registerLaunch({ execPath, args: process.platform === 'linux' ? ['--no-sandbox'] : [],
      setProtocolClient: (scheme, file, args) => app.setAsDefaultProtocolClient(scheme, file, args) });
  } catch (error) { log(`Discord can't start the launcher from a game invite: ${error.message}`); }
}

// An accepted invite: the Multiplayer page joins the room (the renderer takes it, now or once it has loaded).
let discordJoin = null;
function joinFromDiscord(secret) {
  const code = rooms.parseRoomCode(presence.secretRoom(secret));
  if (!code) return log("Discord sent a game invite this launcher can't read: is the launcher up to date?");
  discordJoin = rooms.formatRoomCode(code);
  log(`Joining room ${discordJoin} from a Discord invite.`);
  showWindow();
  broadcast('discord-join');
}

// A friend's "Ask to Join" on Discord: let in at once to a public game (anyone can join it from the list), otherwise
// when the player clicks the notification. Notifications are kept until they close, so their click still arrives.
const joinNotifications = new Set();
function discordJoinRequest(user) {
  const who = multiplayer.playerName(user.global_name || user.username, 'A friend');
  if (!discordParty) return discordPresence.reply(user.id, false);
  if (discordParty.public) {
    log(`${who} asked on Discord to join your public game: invited.`);
    return discordPresence.reply(user.id, true);
  }
  log(`${who} asked on Discord to join your game.`);
  if (!Notification.isSupported()) return;
  const note = new Notification({ title: `${who} asks to join your game`, body: 'Click to invite them through Discord.' });
  joinNotifications.add(note);
  note.on('click', () => {
    if (discordParty && discordPresence?.reply(user.id, true)) log(`Invited ${who} through Discord.`);
  });
  note.on('close', () => joinNotifications.delete(note));
  note.show();
}

// Host Game: plays like Play, with the game listening for players on this computer and the launcher passing their
// packets on from the chosen port (src/rooms.js), so friends can join with a room code and no port forwarding.
async function hostGame(input) {
  const settings = saveMultiplayer(input);
  const name = multiplayer.playerName(settings.name, 'Host');
  let room = null;
  const showRoom = (code, changed) => {
    hostedRoom = rooms.formatRoomCode(code);
    setDiscordParty({ code, players: discordParty?.players || 1, maxPlayers: settings.maxPlayers, public: settings.public });
    clipboard.writeText(hostedRoom);
    log(changed ? `Your room code changed to ${hostedRoom} (copied). Give friends the new one.`
      : `Room code ${hostedRoom} (copied): friends join with it from their Multiplayer window.`);
    broadcast('activity', activityState());
  };
  const session = { mode: 'host', env: multiplayer.environment('host', { port: settings.hostPort, name, maxPlayers: settings.maxPlayers,
    collision: settings.collision, versions: localVersions() }),
    beforePlay: async () => {
      await natCheck?.catch(() => {});
      const { build, version, launcher } = localVersions();
      room = await rooms.host({ port: settings.hostPort, name, build, version, launcher, isPublic: settings.public, log,
        onRoom: showRoom, onStatus: config.settings.discordPresence ? info => discordParty
          && setDiscordParty({ ...discordParty, players: info.players, maxPlayers: info.maxPlayers }) : null });
      Object.assign(session.env, { SMS_MULTIPLAYER_PORT: String(room.gamePort), SMS_MULTIPLAYER_LOCAL: '1',
        SMS_MULTIPLAYER_ROOM: room.code ? rooms.formatRoomCode(room.code) : '' });
    } };
  log(`Hosting a multiplayer game for up to ${settings.maxPlayers} players on UDP port ${settings.hostPort}${settings.public ? ', listed publicly' : ''}.`);
  try { return await launchGame(session); }
  finally {
    room?.close();
    hostedRoom = null;
    setDiscordParty(null);
    broadcast('activity', activityState());
  }
}

// The public list, for the Multiplayer window: each game with why it can't be joined from here (another version, or
// full), or null. A game whose host may take this build (the room server didn't say) can be tried: its game decides.
async function publicGames() {
  const list = await rooms.listPublic();
  setPublicOnline(list);
  const mine = localVersions();
  return list.map(room => ({ code: rooms.formatRoomCode(room.code), name: multiplayer.playerName(room.name, 'Host'),
    status: String(room.status || '').slice(0, 63), players: room.players, maxPlayers: room.maxPlayers, minutes: room.minutes,
    problem: multiplayer.hostDecides(room, mine) ? null : multiplayer.joinProblem(room, mine) }));
}

// Players in public games right now, shown on the Multiplayer tab (hidden at 0) as a sign someone is playing. The
// list is checked every two minutes while the window shows, and whenever the Multiplayer page loads it; a check
// is skipped when the page's own refresh has just loaded the list.
const PUBLIC_ONLINE_EVERY = 2 * 60 * 1000;
let publicOnline = null, publicOnlineTimer = null, publicOnlineAt = 0;
function setPublicOnline(list) {
  if (list) publicOnlineAt = Date.now();
  const value = list && rooms.publicPlayers(list, rooms.parseRoomCode(hostedRoom));
  if (JSON.stringify(value) === JSON.stringify(publicOnline)) return;
  publicOnline = value;
  broadcast('public-online', publicOnline);
}
async function checkPublicOnline({ fresh = PUBLIC_ONLINE_EVERY / 2 } = {}) {
  if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) return;
  if (Date.now() - publicOnlineAt < fresh) return;
  // Offline, or the server can't answer: no count rather than an old one.
  try { setPublicOnline(await rooms.listPublic()); } catch (_) { setPublicOnline(null); }
}
function watchPublicOnline() {
  clearInterval(publicOnlineTimer);
  publicOnlineTimer = setInterval(checkPublicOnline, PUBLIC_ONLINE_EVERY);
  checkPublicOnline();
}

// "Ping": how long a host's game takes to answer, the way a join would reach it (for a room code: connected like a
// join, directly or through the relay, then let go). Pings of the same game share one check.
const pings = new Map();
function pingGame(input = {}) {
  const code = rooms.parseRoomCode(input.address);
  const target = code ? null : multiplayer.parseAddress(input.address, input.port);
  const id = code || `${target.host}:${target.port}`;
  if (!pings.has(id)) pings.set(id, (async () => {
    const mine = localVersions();
    let info, mode = null;
    if (code) {
      const room = await rooms.lookup(code);
      const link = await rooms.join({ code, name: multiplayer.playerName(config.multiplayer.name), check: true });
      try { info = { ...room, ...await multiplayer.probe('127.0.0.1', link.localPort, { timeout: 3000 }) }; }
      catch (_) { throw new Error('Reached the host, but their game didn\'t answer. Check that it\'s still running.'); }
      finally { link.close(); }
      mode = link.mode;
    } else {
      info = await multiplayer.probe(target.host, target.port, { timeout: 3000 });
    }
    return { name: multiplayer.playerName(info.name, 'Host'), players: info.players, maxPlayers: info.maxPlayers,
      status: String(info.status || '').slice(0, 63), ping: info.ping, mode, problem: multiplayer.joinProblem(info, mine) };
  })().finally(() => pings.delete(id)));
  return pings.get(id);
}

// The log's line for a host's game: "Chase's game: 2 of 8 players, in Bianco Hills, ping 42 ms".
function hostedLine(info, nobody = 'The host') {
  return `${info.name || nobody}'s game: ${info.players} of ${info.maxPlayers} players${info.status ? `, in ${info.status}` : ''}`
    + (Number.isFinite(info.ping) ? `, ping ${multiplayer.formatPing(info.ping)}` : '');
}

// Join with a room code: the room server says whose game it is and which build it runs, then the launcher connects
// to the host's launcher (src/rooms.js) and the game joins through it, on this computer.
async function joinRoom(code, settings) {
  const shown = rooms.formatRoomCode(code);
  const check = async mine => {
    const info = await rooms.lookup(code);
    const room = { ...info, open: true, players: 0, maxPlayers: multiplayer.MAX_PLAYERS };
    // another build the host may take (the room server didn't say): its game's answer, once connected, decides
    const problem = multiplayer.hostDecides(room, mine) ? null : multiplayer.joinProblem(room, mine);
    if (problem) throw new Error(problem);
    return info;
  };
  log(`Looking for room ${shown}…`);
  const updateDue = !buildReady() || (config.settings.autoUpdate && !game.isCurrent(config.repo, config.settings, currentSource()));
  const info = await check(localVersions(!updateDue));
  log(`Found ${info.name || 'the host'}'s room. ${updateDue ? 'Updating the game first, then joining it.' : 'Connecting…'}`);
  const name = multiplayer.playerName(settings.name);
  let link = null;
  const session = { mode: 'join', env: {},
    beforePlay: async () => {
      if (updateDue) await check(localVersions());
      link = await rooms.join({ code, name, log });
      log(link.mode === 'relay' ? 'Connected through the relay, which adds a little delay: your networks couldn\'t connect '
        + 'directly. If the host forwards their UDP port on their router, you\'ll connect directly.'
        : `Connected ${link.mode === 'lan' ? 'over your local network' : 'directly over the internet'}.`);
      let hosted;
      try { hosted = await multiplayer.probe('127.0.0.1', link.localPort); }
      catch (_) { throw new Error('Reached the host, but their game didn\'t answer. Check that it\'s still running.'); }
      // the room server's word on the host's versions, for a message about a different one
      const problem = multiplayer.joinProblem({ ...info, ...hosted }, localVersions());
      if (problem) throw new Error(problem);
      log(`${hostedLine(hosted)}. Starting the game to join it.`);
      session.env = multiplayer.environment('join', { host: '127.0.0.1', port: link.localPort, name, versions: localVersions() });
      // friends can be invited from Discord too (the count is the one at joining)
      setDiscordParty({ code, players: hosted.players + 1, maxPlayers: hosted.maxPlayers, public: false });
    } };
  try { return await launchGame(session); }
  finally { link?.close(); setDiscordParty(null); }
}

// Join: finds the host's game first, so a wrong address or a full game is reported before anything else happens.
// The versions are compared with the game as it will run: after an update, if one is due, the host is asked again.
async function joinGame(input) {
  const settings = saveMultiplayer(input);
  const code = rooms.parseRoomCode(settings.address);
  if (code) return joinRoom(code, settings);
  const target = multiplayer.parseAddress(settings.address, settings.joinPort);
  const find = async mine => {
    // the log is often pasted in public: the host's address is not written out in full
    log(`Looking for a multiplayer game at ${multiplayer.maskAddress(target.host)}:${target.port}…`);
    let info;
    try { info = await multiplayer.probe(target.host, target.port); }
    catch (error) {
      // from inside the host's own network their public address usually doesn't answer (the router won't loop it back)
      if (lastNat?.publicAddress && lastNat.publicAddress === target.host)
        throw new Error(`${error.message} You and the host seem to be on the same network: use the "Same Wi-Fi" address `
          + 'from their Multiplayer window instead.');
      throw error;
    }
    const problem = multiplayer.joinProblem(info, mine);
    if (problem) throw new Error(problem);
    return info;
  };
  const updateDue = !buildReady() || (config.settings.autoUpdate && !game.isCurrent(config.repo, config.settings, currentSource()));
  const info = await find(localVersions(!updateDue));
  config.multiplayer.recent = multiplayer.rememberHost(config.multiplayer.recent, { ...target, name: info.name });
  saveConfig();
  log(`Found ${hostedLine(info, 'the host')}. `
    + (updateDue ? 'Updating the game first, then joining it.' : 'Starting the game to join it.'));
  return launchGame({ mode: 'join', env: multiplayer.environment('join', { ...target, name: multiplayer.playerName(settings.name), versions: localVersions() }),
    beforePlay: updateDue ? () => find(localVersions()) : null });
}

// Why `--play` opens the launcher instead of the game, or null if the game can start as it is.
function directPlayBlocker() {
  if (!port.isPort(config.repo) || !binaryReady()) return 'the game is not set up yet.';
  try { port.validateRom(config.rom); } catch (error) { return error.message; }
  if (!buildReady()) return 'the game needs building again to draw with Vulkan.';
  if (config.settings.autoUpdate && !game.isCurrent(config.repo, config.settings, currentSource()))
    return 'a game update is ready.';
  if (!port.hdVisualsInstalled(config.repo, config.settings)) return 'HD visuals need to be set up.';
  return null;
}

// Plays with the launcher's settings, without downloading or building anything.
// False when the launcher should open: the game needs setup or an update, or it
// failed (the activity log shows why).
async function playDirectly() {
  const blocker = directPlayBlocker();
  if (blocker) {
    log(`Opened the launcher instead of the game: ${blocker}`);
    return false;
  }
  try { await exclusive('Play Super Mario Sunshine', () => play(), true); }
  catch (_) { return false; }
  return true;
}

// Split-screen co-op from Play co-op, for game versions before co-op was always on (coopAlways): one game,
// two players on this computer. The game runs as ever with the first player on the keyboard or a
// controller; a second player joins by pressing Start on another controller (SMS_COOP). In those versions
// plain Play never takes a second player. Newer games take one in every game, and the menu hides Play co-op.
async function playCoop() {
  const root = requireRepo();
  if (fs.existsSync(port.binaryPath(root, config.settings)) && !port.gameFeatures(root).coop && !config.settings.autoUpdate)
    throw new Error('This game version has no co-op yet. Update the game (Update & play) to play co-op.');
  return launchGame({ mode: 'coop', env: { SMS_COOP: '1' },
    beforePlay: async () => {
      if (!port.gameFeatures(config.repo).coop) throw new Error('This game version has no co-op yet. Update the game to play co-op.');
    } });
}

async function playInstalled() {
  const root = requireRepo();
  // Playing without setup uses only packs already on disk. Keep the player's
  // preferences so choosing setup later still installs the requested visuals.
  const settings = { ...config.settings,
    textures: config.settings.textures && port.texturePackInstalled(root),
    cutscenes: config.settings.cutscenes && port.cutscenePackInstalled(root) };
  if (settings.textures !== config.settings.textures || settings.cutscenes !== config.settings.cutscenes)
    log('Playing the installed game without missing HD downloads. Your visual settings are saved for later setup.');
  return play({ repo: root, settings });
}

async function clean(dryRun) {
  await ensureBuildTools();
  const root = requireRepo();
  if (!dryRun && saves.cleanupWouldRemoveSaves(root, currentSaveDirectory()))
    throw new Error('Your memory card is inside a build folder. Move it outside the build folders before cleanup.');
  if (!dryRun) makeSaveBackup('before-cleanup');
  const env = toolEnv();
  delete env.SMS_ARCH;
  const cmd = port.commandFor(root, 'clean', dryRun ? ['--dry-run'] : [], process.platform, env);
  const result = await launch(cmd.command, cmd.args, { cwd: cmd.cwd, env: cmd.env }, dryRun ? 'Preview cleanup' : 'Clean build output');
  if (dryRun) return result;
  // The compiler cache and the Eclipse downloads are made again by the next builds too.
  try {
    await compilerCache.clear(app.getPath('userData'));
    for (const folder of new Set([game.eclipseSourcesPath(app.getPath('userData')), eclipseSourcesDirectory()]))
      await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    log('Removed the compiler cache and the downloaded Super Mario Eclipse sources.');
  } catch (error) { log(`Could not remove the compiler cache: ${error.message}`); }
  await removeOldBuildTools();
  return result;
}

function state() {
  const info = port.platformInfo();
  let romError = '';
  if (config.rom) { try { port.validateRom(config.rom); } catch (error) { romError = error.message; } }
  const repoReady = port.isPort(config.repo);
  const ready = repoReady && binaryReady();
  const installedBuild = ready ? game.installed(config.repo, config.settings) : null;
  const features = port.gameFeatures(repoReady ? config.repo : null);
  return {
    config, platform: info, repoReady, portable: Boolean(portableRoot), pathProblem: blockedPath || pathProblem(),
    // Where the build tools download: the launcher's data folder, wherever the game is installed.
    toolsFolder: path.dirname(buildTools.rootFor(app.getPath('userData'))),
    features,
    // A Mac with Apple Silicon playing through Rosetta moves to the native build, as a new setup has it,
    // once its game has that build (for Eclipse, once it builds Eclipse too).
    switchAppleSilicon: info.arches.includes('arm64') && config.completedSetup && config.settings.arch === '64' && features.appleSilicon &&
      (config.settings.eclipse ? !config.eclipseAppleSiliconSwitched && features.eclipseAppleSilicon : !config.appleSiliconSwitched),
    romReady: Boolean(config.rom) && !romError, romError,
    eclipseInstalled: repoReady && fs.existsSync(path.join(config.repo, port.ECLIPSE_ISO)),
    hdVisualsReady: repoReady && port.hdVisualsInstalled(config.repo, config.settings),
    texturesInstalled: repoReady && port.texturePackInstalled(config.repo),
    // Eclipse's own HD textures: the game's pin (download and installed sizes) and whether they are installed.
    eclipseTextures: repoReady && port.eclipseTexturesSupported(config.repo) ? {
      installed: port.eclipseTexturesInstalled(config.repo),
      size: port.pinnedRelease(config.repo, 'eclipse-textures.json')?.size || 0,
      unpacked: port.pinnedRelease(config.repo, 'eclipse-textures.json')?.unpacked || 0,
    } : null,
    cutscenesInstalled: repoReady && port.cutscenePackInstalled(config.repo),
    cutscenesSupported: repoReady && port.cutscenePackSupported(config.repo),
    languagesSupported: repoReady && port.languagePacksSupported(config.repo),
    languages: port.languageChoices(repoReady ? config.repo : null),
    languageInstalled: repoReady && config.settings.language !== 'en' && port.languagePackInstalled(config.repo, config.settings.language),
    cutsceneRequirements: repoReady ? port.cutscenePackRequirements(config.repo) : null,
    binaryReady: ready,
    // Vulkan was picked but the game draws with OpenGL: its build has none (building again didn't bring it),
    // or Vulkan couldn't start the last time it was played (why).
    renderer: config.settings.renderer === 'vulkan'
      ? { vulkanMissing: ready && game.vulkanMissing(config.repo, config.settings), vulkanFailed: config.vulkanFailed }
      : { vulkanMissing: false, vulkanFailed: null },
    tools: toolsStatus(),
    gameSource: config.gameSource ? { override: config.gameSource.override, version: config.gameSource.resolved.version } : null,
    game: { launcherVersion: app.getVersion(), availableVersion: currentSource().version,
      installedVersion: installedBuild?.gameVersion || null,
      installedToolVersion: installedBuild?.toolVersion || null,
      toolVersion: buildTools.toolsetFor(), needsUpdate: repoReady && !game.isCurrent(config.repo, config.settings, currentSource()),
      previousReady: Boolean(config.previousInstall && binaryReady(config.previousInstall.repo, config.previousInstall.settings)) },
    active: activityState(), appUpdate, online, publicOnline, logs: activityLog.snapshot(), logResetSequence: activityLog.resetSequence(),
    saveDirectory: currentSaveDirectory(), backupDirectory: saves.backupRoot(),
    backups: saves.listBackups().filter(item => item.source === currentSaveDirectory())
  };
}

// Stable never sees a pre-release. Beta and pull request previews are opt-in,
// and may be older than what is installed, so leaving one can go back down.
function applyUpdateChannel() {
  if (!updater) return;
  const channel = config.settings.updateChannel;
  const url = process.env.SMS_LAUNCHER_UPDATE_URL;
  updater.setFeedURL(url ? { provider: 'generic', url } : updateChannel.feedFor(channel));
  updater.channel = 'latest';
  updater.allowPrerelease = channel !== 'stable';
  updater.allowDowngrade = channel !== 'stable' || app.getVersion().includes('-');
}

async function checkAppUpdate() {
  if (!updater) return appUpdate;
  try { await updater.checkForUpdates(); }
  catch (error) {
    const missing = config.settings.updateChannel !== 'stable' && /\b404\b/.test(error.message);
    appUpdate = { state: 'error', message: missing
      ? `${updateChannel.channelLabel(config.settings.updateChannel)} is no longer available. Choose another update channel in Settings.`
      : `Launcher update check failed: ${error.message}` };
    broadcast('app-update', appUpdate);
    log(appUpdate.message);
  }
  return appUpdate;
}

async function updateChannels() {
  let releases = null;
  try {
    const response = await net.fetch(`https://api.github.com/repos/${updateChannel.REPOSITORY}/releases?per_page=100`,
      { headers: { Accept: 'application/vnd.github+json' } });
    if (response.ok) releases = await response.json();
  } catch (_) { /* offline: Stable, Beta and the current choice are still offered */ }
  const channels = updateChannel.channelsFromReleases(releases);
  const chosen = config.settings.updateChannel;
  if (!channels.some(item => item.id === chosen))
    channels.push({ id: chosen, label: updateChannel.channelLabel(chosen), detail: 'No longer available', missing: true });
  return channels;
}

let releaseNotes = null;
// The published changelog, or the copy bundled with this launcher when GitHub
// cannot be reached. Development runs read the local file so edits show.
async function loadChangelog() {
  if (releaseNotes) return releaseNotes;
  let bundled = changelog.normalize(null);
  try { bundled = changelog.normalize(JSON.parse(fs.readFileSync(path.join(__dirname, '..', changelog.FILE), 'utf8'))); }
  catch (error) { log(`Could not read the bundled changelog: ${error.message}`); }
  if (!app.isPackaged && !process.env.SMS_CHANGELOG_URL) return (releaseNotes = bundled);
  try {
    const response = await net.fetch(changelog.url(), { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    releaseNotes = changelog.merge(changelog.normalize(await response.json()), bundled);
    return releaseNotes;
  } catch (error) {
    log(`Showing the changelog bundled with this launcher: ${error.message}`);
    return bundled;
  }
}

let betaShown = null;
async function changelogState() {
  const { releases, beta } = await loadChangelog();
  const options = { current: app.getVersion(), returning: config.completedSetup };
  betaShown = changelog.isBeta(app.getVersion()) ? beta : null;
  return { releases, current: changelog.baseVersion(app.getVersion()),
    unseen: changelog.unseen(releases, { ...options, seen: config.changelogSeen }).map(release => release.version),
    beta: betaShown && { ...betaShown, unseen: changelog.unseenBeta(betaShown, { ...options, seen: config.changelogBetaSeen }) } };
}

// The release only moves forward, so leaving a preview for an older release
// and coming back does not repeat notes already shown.
function markChangelogSeen() {
  const version = changelog.baseVersion(app.getVersion());
  const betaKey = changelog.betaKey(betaShown);
  const newer = version && (!config.changelogSeen || changelog.compareVersions(version, config.changelogSeen) > 0);
  if (!newer && (!betaKey || betaKey === config.changelogBetaSeen)) return;
  if (newer) config.changelogSeen = version;
  if (betaKey) config.changelogBetaSeen = betaKey;
  saveConfig();
}

function heartbeatPayload() {
  const installed = port.isPort(config.repo) && binaryReady() ? game.installed(config.repo, config.settings) : null;
  return telemetry.payload({ installId: config.installId, launcherVersion: app.getVersion(),
    gameVersion: installed?.gameVersion, availableVersion: currentSource().version,
    channel: config.settings.updateChannel, playing: active?.label === 'Play Super Mario Sunshine' });
}

// Development runs stay out of the numbers unless pointed at a test API.
function setupTelemetry() {
  const url = telemetry.endpoint();
  if (!url || (!app.isPackaged && !process.env.SMS_TELEMETRY_URL)) return;
  reporter = telemetry.createReporter({
    url, fetch: (target, options) => net.fetch(target, options),
    sharing: () => config.settings.shareUsage, getPayload: heartbeatPayload,
    onCount: count => { online = count; broadcast('online', online); }
  });
  reporter.start();
}

function setupAppUpdater() {
  const url = process.env.SMS_LAUNCHER_UPDATE_URL;
  const bundledFeed = fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
  // The updater would replace a portable launcher with the installer build.
  if (portableRoot) {
    appUpdate = portable.updateNotice(app.getVersion(), null);
    const check = async () => {
      try {
        const response = await net.fetch(`https://api.github.com/repos/${updateChannel.REPOSITORY}/releases/latest`,
          { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
        if (response.ok) {
          const before = appUpdate.state;
          appUpdate = portable.updateNotice(app.getVersion(), (await response.json())?.tag_name);
          broadcast('app-update', appUpdate);
          if (appUpdate.state === 'available' && before !== 'available') log(appUpdate.message);
        }
      } catch (_) { /* offline, or GitHub's hourly limit: keep the last notice */ }
      return appUpdate;
    };
    if (app.isPackaged) setTimeout(() => { if (config.settings.autoUpdate) check(); }, 10000);
    ipcMain.handle('check-app-update', check);
    return;
  }
  if (!app.isPackaged || (!url && !bundledFeed) || (process.platform === 'linux' && !process.env.APPIMAGE)) {
    appUpdate = { state: 'unconfigured', message: app.isPackaged ? 'Launcher updates are unavailable for this install.' : 'Launcher updates come with new releases.' };
    ipcMain.handle('check-app-update', () => appUpdate);
    return;
  }
  ({ autoUpdater: updater } = require('electron-updater'));
  // Updates keep the AppImage's name and folder, so Steam shortcuts to it keep working
  if (process.platform === 'linux') appImageUpdate.keepAppImagePath(updater);
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  applyUpdateChannel();
  const set = (state, message) => {
    appUpdate = { state, message }; broadcast('app-update', appUpdate);
    if (state !== 'downloading' || !message.startsWith('Downloading launcher update:')) log(message);
  };
  updater.on('checking-for-update', () => set('checking', 'Checking launcher updates…'));
  updater.on('update-available', info => set('downloading', `Downloading launcher ${info.version}…`));
  updater.on('update-not-available', () => set('current', 'Launcher is up to date.'));
  updater.on('download-progress', progress => set('downloading', `Downloading launcher update: ${Math.round(progress.percent)}%`));
  updater.on('update-downloaded', info => set('ready', `Launcher ${info.version} downloaded; it will install when you quit.`));
  updater.on('error', error => set('error', `Launcher update check failed: ${error.message}`));
  const check = () => { if (config.settings.autoUpdate) checkAppUpdate(); };
  setTimeout(check, 10000);
  setInterval(check, 30 * 60 * 1000);
  ipcMain.handle('check-app-update', () => checkAppUpdate());
  ipcMain.handle('install-app-update', () => {
    if (appUpdate.state !== 'ready') throw new Error('No launcher update is ready to install.');
    if (operation || active) throw new Error('Finish the current task or close the game before installing the update.');
    // Install silently, then relaunch from the installer itself. Opening the
    // launcher by hand while the installer still runs gets that copy closed.
    updater.quitAndInstall(true, true);
  });
}

function registerHandlers() {
  ipcMain.handle('copy-activity-log', () => {
    clipboard.writeText(sessionLog.read([...partialOutput.values()].sort((a, b) => a.id - b.id)));
    return { copied: true };
  });
  ipcMain.handle('save-activity-log', async () => {
    const chosen = await dialog.showSaveDialog(window, { title: 'Save activity log',
      defaultPath: path.join(app.getPath('downloads'), 'SMS-activity.log'),
      filters: [{ name: 'Activity log', extensions: ['log'] }] });
    if (chosen.canceled || !chosen.filePath) return { cancelled: true };
    sessionLog.save(chosen.filePath, [...partialOutput.values()].sort((a, b) => a.id - b.id));
    return { saved: true };
  });
  const senderWindow = event => BrowserWindow.fromWebContents(event.sender);
  ipcMain.handle('window-state', event => windowState(senderWindow(event)));
  ipcMain.handle('window-minimize', event => {
    const target = senderWindow(event);
    target?.minimize();
    return { minimized: target?.isMinimized() || false };
  });
  // The middle window button maximizes, which leaves the taskbar or Dock showing. Full screen is F11
  // (window-toggle-full-screen), and the same button leaves it.
  ipcMain.handle('window-toggle-maximize', event => {
    const target = senderWindow(event);
    if (!target) return windowState(null);
    if (target.isFullScreen()) target.setFullScreen(false);
    else if (target.isMaximized()) target.unmaximize();
    else target.maximize();
    return windowState(target);
  });
  ipcMain.handle('window-toggle-full-screen', event => {
    const target = senderWindow(event);
    if (!target) return windowState(null);
    target.setFullScreen(!target.isFullScreen());
    return windowState(target);
  });
  ipcMain.handle('window-close', event => senderWindow(event)?.close());
  ipcMain.handle('state', async () => { await checkTools(); return state(); });
  ipcMain.handle('check-tools', async () => { await checkTools(true); return state(); });
  ipcMain.handle('copy-mac-command', (_event, index) => {
    if (process.platform !== 'darwin') throw new Error('This help is for macOS.');
    const commands = toolsStatus().commands.split('\n').filter(Boolean);
    if (!Number.isInteger(index) || !commands[index]) throw new Error('Check your Mac tools again.');
    clipboard.writeText(commands[index]);
  });
  // The button prompt strips the renderer drew (src/prompts.js), one PNG per style.
  ipcMain.handle('save-prompts', (_event, images) => {
    const dir = promptDirectory();
    fs.mkdirSync(dir, { recursive: true });
    for (const style of prompts.DRAWN) {
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(images?.[style] || '');
      if (match) fs.writeFileSync(path.join(dir, `${style}.png`), Buffer.from(match[1], 'base64'));
    }
  });
  ipcMain.handle('save-settings', async (_event, input) => {
    if (operation || active) throw new Error('Finish the current task before changing settings.');
    const settings = port.normalizeSettings(input, process.platform, process.arch, port.gameFeatures(port.isPort(config.repo) ? config.repo : null));
    // Turning Eclipse on with a disc it can't patch says so now, not midway through setup.
    if (settings.eclipse && !config.settings.eclipse && !fs.existsSync(path.join(config.repo, port.ECLIPSE_ISO))) {
      let rom = null;
      try { rom = port.validateRom(config.rom); } catch (_) { /* no usable disc yet: setup checks it later */ }
      if (rom) await checkEclipseDisc(rom);
      if (operation || active) throw new Error('Finish the current task before changing settings.');
    }
    if (settings.arch !== config.settings.arch || settings.eclipse !== config.settings.eclipse)
      config.previousInstall = port.playableInstall({ ...config, saveDirectory: currentSaveDirectory() }) || config.previousInstall;
    const channelChanged = settings.updateChannel !== config.settings.updateChannel;
    const sharingChanged = settings.shareUsage !== config.settings.shareUsage;
    const discordChanged = settings.discordPresence !== config.settings.discordPresence;
    config.settings = settings;
    saveConfig();
    if (sharingChanged) reporter?.tick();
    if (discordChanged) syncDiscord();
    if (channelChanged) {
      applyUpdateChannel();
      log(`Launcher updates now follow ${updateChannel.channelLabel(settings.updateChannel)}.`);
      checkAppUpdate();
    }
    return state();
  });
  ipcMain.handle('update-channels', () => updateChannels());
  ipcMain.handle('choose-rom', async () => {
    if (operation || active) throw new Error('Finish the current task before changing game files.');
    const chosen = await dialog.showOpenDialog(window, {
      title: 'Choose a file from your own Super Mario Sunshine disc',
      properties: ['openFile'],
      filters: [{ name: 'Game disc files', extensions: ['iso', 'gcm', 'ciso'] }, { name: 'All files', extensions: ['*'] }]
    });
    if (chosen.canceled) return state();
    config.rom = port.validateRom(chosen.filePaths[0]);
    saveConfig();
    return state();
  });
  ipcMain.handle('world-levels', () => worldLevels());
  ipcMain.handle('world-catalog', () => worldCatalog());
  ipcMain.handle('world-load', (_event, scene) => world.loadLevel(worldLib(), String(scene)));
  ipcMain.handle('world-model', (_event, ref) => worldModel(ref));
  ipcMain.handle('world-mod-markers', () => worldModMarkers());
  ipcMain.handle('world-play', (_event, project) => exclusive('Play Super Mario Sunshine', () => worldPlay(project), true));
  ipcMain.handle('world-save', (_event, project) => worldSave(project));
  ipcMain.handle('world-projects', () => worldProjects());
  ipcMain.handle('world-open', (_event, file) => worldOpen(file));
  ipcMain.handle('world-delete', (_event, file) => { fs.rmSync(worldLevelFile(file), { force: true }); });
  ipcMain.handle('world-import', (event, kind) => worldImport(event, kind));
  ipcMain.handle('world-release', () => worldLibrary?.release());
  ipcMain.handle('world-texture-import', event => worldTextureImport(event));
  ipcMain.handle('world-model-import', event => worldModelImport(event));
  // The textures a placed thing shows that can be given another picture, as PNGs.
  // The stages the level is played as, and how many the custom levels' slot has room for (the World editor's Stages list)
  ipcMain.handle('world-stage-plan', (_event, project) => {
    const plan = world.stagePlan(project || {}), room = (() => { try { return levelSlotOf(worldLib())?.episodes || null; } catch (_) { return null; } })();
    return { room, stages: [...plan.main.map((_, k) => ({ kind: 'episode', episode: k, name: plan.episodes[k]?.name || project.name })),
      ...plan.subStages.map((stage, i) => ({ kind: 'part', part: plan.partOf[i], name: stage.name, episodes: plan.usedBy[i] }))] };
  });
  ipcMain.handle('world-retexturable', (_event, ref) => {
    if (String(ref).startsWith('modmodel|')) return [];  // a mod's own: changed in the mod
    worldModel(ref);  // checks the ref
    const { writePng } = require('./texture-image');
    return world.retexturable(worldLib(), String(ref)).map(({ rgba, ...texture }) => ({ ...texture, png: writePng(texture.width, texture.height, rgba).toString('base64') }));
  });
  ipcMain.handle('world-save-picture', (event, png, name) => worldSavePicture(event, png, name));
  ipcMain.handle('world-models', (_event, base, models) => worldStage.setUserModels(worldLib(), String(base || ''), models));
  // A model's pieces (its triangles that don't touch the rest, with what lies inside them), biggest first: how many
  // triangles, how big; at most 5000
  ipcMain.handle('world-model-pieces', (_event, id) => {
    const stored = worldStage.userModelStored(worldLib(), String(id || ''));
    if (!stored) return [];
    const model = require('./world-model'), decoded = model.decodeModel(stored);
    void decoded;
    // each, with the first piece of the same kind (the same thing elsewhere in the model): the catalog lists one a kind
    return model.modelPieces(stored).slice(0, 5000).map(piece => ({ triangles: piece.triangles, size: piece.hi.map((v, a) => Math.round(v - piece.lo[a])), same: piece.same }));
  });
  // The level's own textures, for the editor to draw them (palette|user-… models) and list them.
  ipcMain.handle('world-textures', (_event, base, textures) => worldStage.setUserTextures(worldLib(), String(base || ''), textures));
  ipcMain.handle('world-export', (event, project, kind) => worldExport(event, project, kind));
  // How much of the game's corner limits the level uses (the editor's budget meter), for the episode shown: its
  // pieces only, as its stage is built (pieces in other episodes have no place in it)
  ipcMain.handle('world-budget', (_event, project, episode) => {
    const p = worldProject(project);
    return world.levelBudget(worldLib(), { ...p, pieces: world.piecesInEpisode(p, Number.isInteger(episode) ? episode : 0) });
  });
  ipcMain.handle('mario-model', () => ({ model: marioFrom(port.validateRom(config.rom)), look: config.marioLook }));
  // The Characters page: the launcher's characters (character-roster.js), each made from the player's disc
  // the first time it is chosen, posed by its animations; the outfit worn is who the game starts as.
  const characterData = id => {
    const root = charactersRoot(), character = characterRoster.find(String(id), root), rom = port.validateRom(config.rom);
    if (id !== 'mario' && !characterRoster.list(root).find(c => c.id === id).ready) throw new Error(`${character.name} isn't made yet.`);
    const stamp = id === 'mario' ? rom : fs.statSync(characterRoster.modelFile(root, id)).mtimeMs;
    try { return characterCache.get(character, stamp, () => characterRoster.archive(root, rom, id)); }
    catch (error) {
      if (!character.own) throw error;
      throw new Error(`${character.name}'s pack can't be read: ${error.message}`);
    }
  };
  ipcMain.handle('characters', () => {
    // a character no longer offered, or a pack of the player's own taken out, played as: Mario again
    if (charactersRoot()) characterRoster.removeRetired(charactersRoot());
    const before = config.marioOutfits, outfits = outfitsFrom(before, config.marioLook);
    if (outfits.slots.some((slot, index) => slot?.character !== before.slots[index]?.character)) {
      config.marioOutfits = outfits;
      wearOutfit();
      saveConfig();
    }
    return { characters: characterRoster.list(charactersRoot()).map(character => ({ ...character, stamp: characterStamp(character) })), outfits: config.marioOutfits,
      eclipse: Boolean(config.settings.eclipse), ready: Boolean(charactersRoot() && config.rom),
      // whether the game on disk plays co-op's player 2 as an outfit (an update brings it)
      coopOutfit: Boolean(charactersRoot() && port.gameFeatures(charactersRoot()).coopCharacter) };
  });
  // What a character's model is made from, so its outfit portraits are drawn again when it changes: the
  // disc for Mario, the made pack for the others.
  const characterStamp = character => {
    try {
      if (character.id === 'mario') { const stat = fs.statSync(config.rom); return `${stat.size}-${Math.round(stat.mtimeMs)}`; }
      if (!character.ready) return null;
      return String(Math.round(fs.statSync(characterRoster.modelFile(charactersRoot(), character.id)).mtimeMs));
    } catch (_) { return null; }
  };
  const portraitsDirectory = () => path.join(app.getPath('userData'), 'outfit-portraits');
  ipcMain.handle('outfit-portraits', (_event, keys) => outfitPortraits.read(portraitsDirectory(), keys));
  ipcMain.handle('outfit-portrait-save', (_event, key, url) => outfitPortraits.save(portraitsDirectory(), key, url));
  ipcMain.handle('character-build', async (event, id) => {
    const root = charactersRoot();
    if (!root) throw new Error('Set up the game first: characters are made into its mods/characters folder.');
    const character = characterRoster.find(String(id), root);
    const progress = text => { if (!event.sender.isDestroyed()) event.sender.send('character-build-progress', text); };
    await makeCharacter(root, port.validateRom(config.rom), character.id, progress);
    log(`Made ${character.name} from your disc.`);
    return characterRoster.list(root).map(made => ({ ...made, stamp: characterStamp(made) }));
  });
  ipcMain.handle('character-model', (_event, id) => characterData(String(id)).model);
  let fluddRig = null;
  ipcMain.handle('character-fludd', () => (fluddRig ||= { rom: config.rom, rig: characterModel.loadFluddRig(port.validateRom(config.rom)) }).rig);
  ipcMain.handle('character-animation', (_event, id, name) => {
    const { files, model } = characterData(String(id));
    if (!model.animations.includes(name)) throw new Error(`There is no animation ${name}.`);
    return characterModel.loadAnimation(files, model.joints, name);
  });
  // Customize Mario's way out when its 3D view can't start: a new launcher
  // gets a new GPU process. Not while the game or a task runs.
  ipcMain.handle('relaunch-launcher', () => {
    if (operation || active) throw new Error('Close the game and let the current task finish before restarting the launcher.');
    log('Restarting the launcher to reset its graphics.');
    app.relaunch(relaunchOptions({ argv: process.argv, env: process.env, packaged: app.isPackaged,
      platform: process.platform, execPath: process.execPath }));
    app.quit();
  });
  ipcMain.handle('save-mario-look', (_event, look) => {
    // a change to Mario's look is a change to the outfit of his worn
    config.marioLook = marioColors.normalizeLook(look);
    const { slots, active } = config.marioOutfits;
    if (slots[active].character === 'mario') slots[active] = { ...slots[active], look: marioColors.slotLook(config.marioLook) };
    saveConfig();
  });
  // Outfits added, renamed, changed to another character, deleted or put on.
  ipcMain.handle('save-mario-outfits', (_event, outfits) => {
    const before = config.settings.character;
    config.marioOutfits = outfitsFrom(outfits, config.marioLook);
    wearOutfit();
    saveConfig();
    if (config.settings.character !== before) {
      const id = config.settings.character || 'mario';
      // a pack out of reach has no name to go by
      log(`The game starts as ${characterRoster.list(charactersRoot()).find(c => c.id === id)?.name || id}.`);
    }
    return config.marioOutfits;
  });
  // Where the player puts character packs of their own.
  ipcMain.handle('open-characters-folder', () => {
    const root = charactersRoot();
    if (!root) throw new Error('Set up the game first: character packs go in its mods/characters folder.');
    fs.mkdirSync(characterRoster.packsDirectory(root), { recursive: true });
    return shell.openPath(characterRoster.packsDirectory(root));
  });
  ipcMain.handle('choose-repo', async () => {
    if (portableRoot) throw new Error('The portable launcher keeps its setup files in its own folder.');
    if (operation || active) throw new Error('Finish the current task before changing game files.');
    const chosen = await dialog.showOpenDialog(window, { title: 'Choose a folder with setup files', properties: ['openDirectory'] });
    if (chosen.canceled) return state();
    if (!port.isPort(chosen.filePaths[0])) throw new Error('That folder does not have the setup files this launcher needs.');
    config.repo = chosen.filePaths[0];
    config.installRoot = null;
    config.saveDirectory = null;
    config.previousInstall = null;
    config.completedSetup = fs.existsSync(port.binaryPath(config.repo, config.settings));
    saveConfig();
    return state();
  });
  ipcMain.handle('choose-location', async () => {
    if (portableRoot) throw new Error('The portable launcher keeps its setup files in its own folder.');
    if (operation || active) throw new Error('Finish the current task before changing game files.');
    const chosen = await dialog.showOpenDialog(window, { title: 'Choose where to download setup files', properties: ['openDirectory'] });
    if (chosen.canceled) return state();
    const destination = path.join(chosen.filePaths[0], 'sms-pc-port');
    if (fs.existsSync(destination) && (!fs.statSync(destination).isDirectory() || fs.readdirSync(destination).length))
      throw new Error('That location already has a game setup folder. Choose another location.');
    config.repo = destination;
    config.installRoot = null;
    config.saveDirectory = null;
    config.previousInstall = null;
    config.completedSetup = fs.existsSync(port.binaryPath(config.repo, config.settings));
    saveConfig();
    return state();
  });
  const actions = { 'install-port': ['Download port source', installPort],
    'update-port': ['Update game', updatePort], 'install-eclipse': ['Install Eclipse', () => installEclipse()],
    'install-textures': ['Install UHD textures', () => installTextures()], 'build': ['Build game', () => build(true)],
    'setup-game': ['Build game', setupGame], 'prepare-game': ['Prepare game', prepareGame], 'play': ['Play Super Mario Sunshine', playInstalled],
    'launch-game': ['Prepare game', () => launchGame()], 'update-and-play': ['Prepare game', () => launchGame(null, true)],
    'play-coop': ['Play co-op', playCoop],
    'play-previous': ['Play Super Mario Sunshine', () => {
      if (!config.previousInstall) throw new Error('There is no previous version available.');
      return play(config.previousInstall);
    }] };
  for (const [channel, [label, callback]] of Object.entries(actions))
    ipcMain.handle(channel, () => exclusive(label, callback, ['play', 'launch-game', 'update-and-play', 'play-previous', 'play-coop'].includes(channel)));
  ipcMain.handle('set-game-source', (_event, input) => exclusive('Choose game source', () => chooseGameSource(input)));
  ipcMain.handle('save-multiplayer', (_event, input) => saveMultiplayer(input, { strict: false }));
  ipcMain.handle('forget-multiplayer-host', (_event, input) => {
    config.multiplayer.recent = (config.multiplayer.recent || [])
      .filter(item => !(item.address === input?.address && item.port === input?.port));
    saveConfig();
    return config.multiplayer;
  });
  ipcMain.handle('copy-text', (_event, text) => { clipboard.writeText(String(text ?? '').slice(0, 1000)); });
  // NAT type, checked from the port the player would host on (src/nat.js).
  ipcMain.handle('check-nat', (_event, input) => checkNat(input));
  ipcMain.handle('public-games', () => publicGames());
  ipcMain.handle('ping-game', (_event, input) => pingGame(input));
  // the room of a Discord invite accepted since the last ask, once
  ipcMain.handle('take-discord-join', () => { const code = discordJoin; discordJoin = null; return code; });
  ipcMain.handle('host-game', (_event, input) => exclusive('Host multiplayer game', () => hostGame(input), true));
  ipcMain.handle('join-game', (_event, input) => exclusive('Join multiplayer game', () => joinGame(input), true));
  ipcMain.handle('clean-preview', () => exclusive('Preview cleanup', () => clean(true)));
  ipcMain.handle('backup-saves', () => exclusive('Back up saves', () => makeSaveBackup('manual')));
  ipcMain.handle('steam-status', () => steamStatus());
  ipcMain.handle('gc-adapter-status', () => gcAdapterStatus());
  ipcMain.handle('gc-adapter-allow', () => allowGcAdapter());
  ipcMain.handle('gc-adapter-copy-command', () => clipboard.writeText(gcAdapter.terminalCommand()));
  ipcMain.handle('steam-offered', (_event, prompt) => markSteamOffered(prompt));
  // Keeping Rosetta keeps it for Eclipse too.
  ipcMain.handle('apple-silicon-switched', (_event, keptRosetta) => {
    config.appleSiliconSwitched = true;
    if (config.settings.eclipse || keptRosetta) config.eclipseAppleSiliconSwitched = true;
    saveConfig();
  });
  ipcMain.handle('add-to-steam', (_event, options) => exclusive('Add to Steam', () => addToSteam(options)));
  // Takes one or more .gci files: a player's Dolphin card often has both the
  // Sunshine (01-GMSE) and the Eclipse (04-GMSE) save, and either may be empty.
  ipcMain.handle('import-dolphin-save', (_event, files) => exclusive('Import Dolphin save', async () => {
    if (files == null) {
      const chosen = await dialog.showOpenDialog(window, { title: 'Import Dolphin save',
        properties: ['openFile', 'multiSelections'], filters: [{ name: 'Dolphin save', extensions: ['gci'] }] });
      if (chosen.canceled || !chosen.filePaths.length) return { cancelled: true };
      files = chosen.filePaths;
    }
    if (!Array.isArray(files) || !files.length) throw new Error('Choose a Dolphin .gci save file.');
    const { found, skipped } = gciSave.readGciFiles(files);
    const directory = currentSaveDirectory();
    const existing = found.some(({ converted }) => fs.existsSync(path.join(directory, `${converted.name}.dat`)));
    const bad = found.filter(({ converted }) => converted.badBlocks.length);
    const warning = bad.map(({ file, converted }) => `\n\n${path.basename(file)}: save checksums failed in block(s) ${converted.badBlocks.join(', ')}. Some blocks may be unused or damaged; the game may be unable to load this save.`).join('');
    const summary = found.map(({ file, converted }) => `${converted.title} (${path.basename(file)})\n` +
      converted.shines.map((count, i) => `File ${'ABC'[i]}: ${count === null ? 'empty' : `${count} Shine${count === 1 ? '' : 's'}`}`).join('\n')).join('\n\n');
    const skippedNote = skipped.length ? `\n\nSkipping ${skipped.map(save => `${save.file} (${save.reason})`).join(', ')}.` : '';
    const titles = found.map(save => save.converted.title).join(' and ');
    const answer = await dialog.showMessageBox(window, {
      type: existing || warning ? 'warning' : 'question',
      buttons: ['Cancel', found.length > 1 ? 'Import saves' : 'Import save'], defaultId: 0, cancelId: 0,
      message: existing ? `Replace your ${titles} save${found.length > 1 ? 's' : ''} with ${found.length > 1 ? 'these Dolphin saves' : 'this Dolphin save'}?`
        : `Import ${found.length > 1 ? 'these' : 'this'} ${titles} save${found.length > 1 ? 's' : ''} from Dolphin?`,
      detail: `${summary}${skippedNote}\n\nDestination: ${directory}\n\nEach save is imported whole, including all three save files. Your current memory card will be backed up first. The original .gci files are kept.${warning}`
    });
    if (answer.response !== 1) return { cancelled: true };
    const imported = [];
    for (const { file, converted } of found) {
      const result = gciSave.importGci(converted, directory);
      log(`Imported Dolphin ${converted.title} save into ${directory}.${result.previous ? ` Previous saves: ${result.previous}` : ''}`);
      imported.push({ ...result, game: converted.game, title: converted.title, shines: converted.shines, file: path.basename(file) });
    }
    return { imported, skipped };
  }));
  // Sunshine's and Eclipse's files on the card, for Copy Sunshine progress to Eclipse (Saves).
  ipcMain.handle('eclipse-copy-info', () => gciSave.eclipseCopyInfo(currentSaveDirectory()));
  ipcMain.handle('copy-to-eclipse', (_event, from, to) => exclusive('Copy Sunshine progress to Eclipse', async () => {
    const directory = currentSaveDirectory();
    const copy = gciSave.sunshineToEclipse(directory, from, to);
    const count = file => `${file.shines} Shine${file.shines === 1 ? '' : 's'} and ${file.blueCoins} blue coin${file.blueCoins === 1 ? '' : 's'}`;
    const answer = await dialog.showMessageBox(window, {
      type: copy.replaced ? 'warning' : 'question',
      buttons: ['Cancel', copy.replaced ? 'Replace Eclipse file' : 'Copy to Eclipse'], defaultId: 0, cancelId: 0,
      message: copy.replaced ? `Replace Super Mario Eclipse's file ${'ABC'[to]}?` : `Copy Sunshine's file ${'ABC'[from]} to Super Mario Eclipse?`,
      detail: `Sunshine file ${'ABC'[from]} (${count(copy.copied)}) goes to Eclipse file ${'ABC'[to]}` +
        (copy.replaced ? `, replacing its ${count(copy.replaced)}. Eclipse's own Shines in that file are lost.` : '.') +
        "\n\nYour Sunshine save stays as it is, and your current memory card is backed up first."
    });
    if (answer.response !== 1) return { cancelled: true };
    const result = gciSave.copyToEclipse(directory, from, to);
    log(`Copied Sunshine file ${'ABC'[from]} to Super Mario Eclipse file ${'ABC'[to]}.${result.previous ? ` Previous saves: ${result.previous}` : ''}`);
    return { from, to, copied: result.copied };
  }));
  // The Shines and blue coins in each file of a backup's saves, for the Saves page's backup picker.
  ipcMain.handle('backup-progress', (_event, id) => gciSave.cardProgress(path.join(saves.backupFolder(id), 'files')));
  ipcMain.handle('restore-saves', async (_event, id) => {
    if (operation || active) throw new Error('Stop the running game or task before restoring saves.');
    if (!saves.listBackups().some(item => item.id === id && item.source === currentSaveDirectory()))
      throw new Error('Choose a backup for this memory card.');
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Restore memory card'], defaultId: 0, cancelId: 0,
      message: 'Restore this backup?',
      detail: "We'll back up your current saves first, then replace matching files."
    });
    if (answer.response !== 1) return { cancelled: true };
    const result = saves.restoreBackup(id, currentSaveDirectory());
    log(`Restored ${result.restored} memory card file(s) from ${id}.`);
    return result;
  });
  ipcMain.handle('show-path-folder', () => { const problem = blockedPath || pathProblem(); if (problem) shell.showItemInFolder(problem.folder); });
  ipcMain.handle('open-backups', () => {
    fs.mkdirSync(saves.backupRoot(), { recursive: true, mode: 0o700 });
    return shell.openPath(saves.backupRoot());
  });
  // Save states: files the game keeps in a savestates folder beside the memory card (src/savestates.js).
  const stateDirectory = () => savestates.stateDirectory(currentSaveDirectory());
  ipcMain.handle('shared-levels', () => sharedLevelsState());
  ipcMain.handle('shared-levels-latest', () => sharedLevelsLatest());
  ipcMain.handle('shared-level-install', (_event, id) => exclusive('Download level', () => installSharedLevel(String(id))));
  ipcMain.handle('level-install', event => exclusive('Install level', () => installLevel(BrowserWindow.fromWebContents(event.sender))));
  ipcMain.handle('shared-level-remove', (_event, id) => { sharedLevels.remove(levelsDirectory(), String(id)); return sharedLevelsState(); });
  ipcMain.handle('shared-level-picture', (_event, id) => sharedLevels.picture(levelsDirectory(), path.join(app.getPath('userData'), 'level-pictures'), String(id), (url, options) => net.fetch(url, options)));
  ipcMain.handle('open-shared-level-page', (_event, id) => {
    const url = sharedLevels.pageUrl(String(id));
    if (url) return shell.openExternal(url);
  });
  ipcMain.handle('open-shared-levels', () => {
    fs.mkdirSync(levelsDirectory(), { recursive: true });
    return shell.openPath(levelsDirectory());
  });
  ipcMain.handle('native-mods', () => nativeModsState());
  ipcMain.handle('ratings', () => ratingsState());
  ipcMain.handle('ratings-sign-in', () => ratingsSignInNow());
  ipcMain.handle('ratings-sign-out', () => { delete config.ratings; saveConfig(); return ratingsState(); });
  ipcMain.handle('ratings-rate', (_event, kind, id, stars) => rateItem(String(kind), String(id), Number(stars)));
  ipcMain.handle('native-mods-latest', () => nativeModsLatest());
  ipcMain.handle('native-mods-news', () => modsNews());
  ipcMain.handle('native-mods-seen', () => markModsSeen());
  ipcMain.handle('native-mod-install', (_event, id) => exclusive('Download mod', () => installNativeMod(id)));
  ipcMain.handle('native-mod-remove', async (_event, id) => {
    nativeMods.remove(app.getPath('userData'), String(id));
    await syncModLevels({ build: false }).catch(error => log(`Levels: ${error.message}`)); // its levels go with it
    return nativeModsState();
  });
  ipcMain.handle('native-mod-enable', async (_event, id, on) => {
    nativeMods.setEnabled(String(id), Boolean(on));
    await syncModLevels({ build: false }).catch(error => log(`Levels: ${error.message}`)); // its levels put aside or back
    return nativeModsState();
  });
  ipcMain.handle('open-native-mod-page', (_event, id) => {
    const url = nativeMods.pageUrl(String(id));
    if (url) return shell.openExternal(url);
  });
  ipcMain.handle('open-native-mods', () => {
    fs.mkdirSync(nativeMods.directory(app.getPath('userData')), { recursive: true });
    return shell.openPath(nativeMods.directory(app.getPath('userData')));
  });
  ipcMain.handle('open-custom-textures', () => {
    fs.mkdirSync(customTextureDirectory(), { recursive: true });
    return shell.openPath(customTextureDirectory());
  });
  // Opens files/data/ itself, where the movies go.
  ipcMain.handle('open-custom-cutscenes', () => {
    const movies = port.customCutsceneMovies(customCutsceneDirectory());
    fs.mkdirSync(movies, { recursive: true });
    return shell.openPath(movies);
  });
  ipcMain.handle('achievements', () => achievementsState());
  ipcMain.handle('achievement-icons', () => achievementIcons());
  ipcMain.handle('download-achievement-icons', () => exclusive('Install achievement icons', downloadAchievementIcons));
  ipcMain.handle('achievements-seen', () => markAchievementsSeen());
  ipcMain.handle('save-states', () => ({ directory: stateDirectory(), states: savestates.listStates(stateDirectory()) }));
  ipcMain.handle('open-save-states', () => {
    fs.mkdirSync(stateDirectory(), { recursive: true });
    return shell.openPath(stateDirectory());
  });
  ipcMain.handle('show-save-state', (_event, name) => shell.showItemInFolder(savestates.statePath(stateDirectory(), name)));
  ipcMain.handle('import-save-state', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Import save states', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Super Mario Sunshine save states', extensions: ['smsstate'] }]
    });
    if (result.canceled || !result.filePaths.length) return { cancelled: true };
    const imported = result.filePaths.map(file => savestates.importState(file, stateDirectory()));
    log(`Imported ${imported.length} save state(s) into ${stateDirectory()}.`);
    return { imported: imported.length };
  });
  ipcMain.handle('delete-save-state', async (_event, name) => {
    const file = savestates.statePath(stateDirectory(), name);
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Delete state'], defaultId: 0, cancelId: 0,
      message: 'Delete this save state?', detail: path.basename(file)
    });
    if (answer.response !== 1) return { cancelled: true };
    savestates.deleteState(stateDirectory(), name);
    return { deleted: true };
  });
  ipcMain.handle('clean', () => exclusive('Clean build output', async () => {
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Free up space'], defaultId: 0, cancelId: 0,
      message: 'Remove files the launcher can make again?', detail: 'The next play may take longer. Your disc file and saved games will be kept.'
    });
    return answer.response === 1 ? clean(false) : { cancelled: true };
  }));
  ipcMain.handle('remove-build-tools', () => exclusive('Remove build tools', async () => {
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Remove build tools'], defaultId: 0, cancelId: 0,
      message: 'Remove the build tools?',
      detail: `They take a few GB in ${buildToolsFolder()} and are only needed to build the game, which plays without them. ` +
        'The launcher downloads them again when it next needs them: to update or rebuild the game, or to set up HD visuals, ' +
        'a language or Super Mario Eclipse. Your game, disc file and saved games are kept.'
    });
    return answer.response === 1 ? removeBuildTools() : { cancelled: true };
  }));
  ipcMain.handle('stop', () => {
    if (!active) return false;
    if (!active.child) return false;
    stoppedAt = Date.now();
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(active.child.pid), '/T', '/F'], { windowsHide: true });
    else { try { process.kill(-active.child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
    return true;
  });
  ipcMain.handle('open-docs', () => shell.openPath(path.join(requireRepo(), 'BUILD.md')));
  // Only this fixed invite opens: the page never chooses a URL.
  ipcMain.handle('open-discord', () => shell.openExternal(DISCORD_INVITE));
  ipcMain.handle('changelog', () => changelogState());
  ipcMain.handle('changelog-seen', () => markChangelogSeen());
  ipcMain.handle('open-changelog-page', () => shell.openExternal(changelog.PAGE_URL));
  ipcMain.handle('open-hdr-calibration', () => shell.openExternal(HDR_CALIBRATION_APP));
  ipcMain.handle('open-eclipse-github', () => shell.openExternal(ECLIPSE_GITHUB));
  ipcMain.handle('open-credit', (_event, name) => Object.hasOwn(CREDITS, name) ? shell.openExternal(CREDITS[name]) : undefined);
  ipcMain.handle('display-info', () => displayInfo());
}

function windowState(target) {
  return { fullscreen: target?.isFullScreen() || false, maximized: target?.isMaximized() || false,
    minimized: target?.isMinimized() || false };
}

const WINDOW_SIZE = { width: 1080, height: 760, minWidth: 900, minHeight: 600 };

function createWindow() {
  // Only Windows display scaling is capped: a Mac's Retina 2x is its normal size.
  const windowsScaling = process.platform === 'win32';
  const zoom = windowsScaling ? displayScale.displayZoom(screen.getPrimaryDisplay()) : 1;
  window = new BrowserWindow({
    ...displayScale.scaledSize(WINDOW_SIZE, zoom),
    frame: false, backgroundColor: '#0a3045', title: 'SMS Launcher',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  if (windowsScaling) displayScale.followDisplayScale(window, screen, WINDOW_SIZE, zoom);
  window.setMenuBarVisibility(false);
  const sendWindowState = () => broadcast('window-state', windowState(window));
  for (const event of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize', 'restore']) window.on(event, sendWindowState);
  // Back from the taskbar: the online count catches up at once rather than at the next minute.
  window.on('restore', () => checkPublicOnline({ fresh: 30 * 1000 }));
  window.loadFile(path.join(__dirname, 'index.html'));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('console-message', details => {
    if (details.level === 'error' || details.level === 'warning')
      log(`Renderer ${details.level}: ${details.message} (${details.sourceId}:${details.lineNumber})`);
  });
}

if (ownsInstance) app.whenReady().then(async () => {
  loadConfig();
  tidySaveDirectory();
  if (remoteModList()) nativeMods.loadSavedCatalog(app.getPath('userData'), app.getVersion());
  registerHandlers();
  setupTelemetry();
  if (playOnStart && await playDirectly()) return app.quit();
  createWindow();
  refreshModList().then(() => broadcast('native-mods-news', modsNews()));
  watchPublicOnline();
  syncDiscord();
  // Only with the window: a launcher update installs on quit, which `--play` does as the game closes.
  setupAppUpdater();
  removeOldVersionsInBackground();
  // The bundled manifest is the update check. Source downloads and builds
  // start with Update & play, so opening the launcher never changes a game.
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

app.on('before-quit', () => {
  flushPartialOutput();
  // Stop an in-flight compiler before another launcher process can recover it.
  if (!active?.child || active.label === 'Play Super Mario Sunshine') return;
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(active.child.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-active.child.pid, 'SIGTERM'); } catch (_) { /* already exited */ } }
});
