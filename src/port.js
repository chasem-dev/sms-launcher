'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { normalizeChannel } = require('./update-channel');
const bindings = require('./bindings');
const prompts = require('./prompts');
const presets = require('./presets');
const { prependWindowsPath } = require('./windows-path');
const { describe } = require('./disc');

const PORT_URL = 'https://github.com/chasem-dev/sms-pc-port.git';
const ECLIPSE_ISO = path.join('mods', 'eclipse', 'Super Mario Eclipse v1.1.0.iso');
// The keyboard layout saved key bindings are changes from: 2 is the keyboard and mouse one (savedControls).
const CONTROLS_LAYOUT = 2;

// renderers: the game's graphics APIs the launcher offers. On a Mac with
// Apple Silicon, arm64 is the native build (the Apple Silicon setting) and the
// default for a new setup; 64 is the x86_64 build Rosetta runs.
function platformInfo(platform = process.platform, hostArch = process.arch) {
  if (platform === 'linux') return { name: 'Linux', id: 'linux', arches: ['64', '32'], defaultArch: '64', renderers: ['opengl', 'vulkan'] };
  if (platform === 'darwin') return { name: 'macOS', id: 'macos', arches: hostArch === 'arm64' ? ['64', 'arm64'] : ['64'],
    defaultArch: hostArch === 'arm64' ? 'arm64' : '64',
    renderers: ['opengl', 'vulkan'] };
  if (platform === 'win32') return { name: 'Windows', id: 'windows', arches: ['64', '32'], defaultArch: '64', renderers: ['opengl', 'vulkan'] };
  throw new Error(`This port does not support ${platform}.`);
}

function isPort(root) {
  return Boolean(root && ['CMakeLists.txt', 'build.sh', 'run.sh', 'clean.sh', path.join('tools', 'mods', 'get.py')]
    .every(file => fs.existsSync(path.join(root, file))));
}

const OWN_DISC = 'Choose a copy of your own North American Super Mario Sunshine disc (GMSE01) as an ISO, GCM, or CISO file.';
const CONVERT = 'In Dolphin, right-click the game, choose Convert File, set the format to ISO, and choose the .iso it makes.';
const OTHER_FORMATS = {
  rvz: `This is an RVZ file, a compressed format the game can't read. ${CONVERT}`,
  wia: `This is a WIA file, a compressed format the game can't read. ${CONVERT}`,
  gcz: `This is a GCZ file, a compressed format the game can't read. ${CONVERT}`,
  zip: 'This is a ZIP archive. Extract the disc file inside it first, and choose that.',
  '7z': 'This is a 7-Zip archive. Extract the disc file inside it first, and choose that.',
  rar: 'This is a RAR archive. Extract the disc file inside it first, and choose that.',
  wbfs: `This is a Wii disc file, not a GameCube one. ${OWN_DISC}`,
  wii: `This is a Wii disc file, not a GameCube one. ${OWN_DISC}`,
  'damaged-ciso': 'This compressed game disc file appears to be damaged. Make a new copy of your disc, and choose that.',
  unknown: `This isn't a GameCube disc file. ${OWN_DISC}`
};
const REGIONS = { GMSP01: 'European', GMSJ01: 'Japanese' };
const megabytes = bytes => `${Math.round(bytes / 1048576).toLocaleString('en-US')} MB`;

// The player's disc, identified by its contents: the original North American
// release, holding everything the game reads. Other files get a reason that
// names what they are and what to do instead.
function validateRom(file) {
  if (!file || typeof file !== 'string') throw new Error('Choose your own game disc file first.');
  const absolute = path.resolve(file);
  let stat;
  try { stat = fs.statSync(absolute); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('That game file cannot be found. Choose it again.');
    throw error;
  }
  if (!stat.isFile()) throw new Error('Choose a game disc file, not a folder.');
  const disc = describe(absolute);
  if (OTHER_FORMATS[disc.format]) throw new Error(OTHER_FORMATS[disc.format]);
  if (REGIONS[disc.gameId])
    throw new Error(`This is the ${REGIONS[disc.gameId]} release of Super Mario Sunshine (${disc.gameId}). ${OWN_DISC}`);
  if (disc.gameId !== 'GMSE01')
    throw new Error(`This is ${disc.title ? `"${disc.title}"` : 'another game'} (${disc.gameId}), not Super Mario Sunshine. ${OWN_DISC}`);
  if (disc.revision !== 0)
    throw new Error(`This is revision ${disc.revision} of Super Mario Sunshine; the game needs the original release (GMSE01, revision 0). ${OWN_DISC}`);
  const again = 'It may not have finished copying. Copy it from your disc again, and choose the new file.';
  if (disc.needed === null) throw new Error(`This game disc file is incomplete or damaged. ${again}`);
  if (disc.size < disc.needed)
    throw new Error(`This game disc file is incomplete: it's ${megabytes(disc.size)}, but the game needs ${megabytes(disc.needed)}. ${again}`);
  return absolute;
}

// A whole-number setting within lo..hi, or the fallback when unset or unreadable.
function numberSetting(value, fallback, lo, hi) {
  const number = value === null || value === '' || value === undefined ? NaN : Number(value);
  return Number.isFinite(number) ? Math.min(hi, Math.max(lo, Math.round(number))) : fallback;
}
function choiceSetting(value, choices, fallback) { return choices.includes(value) ? value : fallback; }
// The game's SMS_RUMBLE_STRENGTH (100 is the console's, up to 200) for the launcher's slider (50 is the console's).
function rumbleGameStrength(slider) { return numberSetting(slider, 50, 0, 100) * 2; }

function normalizeSettings(input = {}, platform = process.platform, hostArch = process.arch, features = null) {
  const info = platformInfo(platform, hostArch);
  // Older game versions build Eclipse for x86_64 only on macOS (gameFeatures).
  const chosen = info.arches.includes(String(input.arch)) ? String(input.arch) : info.defaultArch;
  const rosettaEclipse = chosen === 'arm64' && input.eclipse && features && !features.eclipseAppleSilicon;
  const arch = rosettaEclipse ? '64' : chosen;
  const widescreen = ['off', '16:9', '16:10', '21:9', '32:9'].includes(input.widescreen) ? input.widescreen : '16:9';
  const resolution = [1, 2, 3, 4].includes(Number(input.resolution)) ? Number(input.resolution) : 4;
  // Migrate the previous 60 fps toggle without changing a saved preference.
  const frameRate = [30, 60, 120].includes(Number(input.frameRate))
    ? Number(input.frameRate) : input.fps60 === false ? 30 : 60;
  const volume = Number.isFinite(Number(input.volume)) && input.volume !== null && input.volume !== ''
    ? Math.min(100, Math.max(0, Math.round(Number(input.volume)))) : 100;
  const settings = {
    arch, widescreen, resolution,
    frameRate,
    hudEdges: input.hudEdges !== false,
    fullscreen: Boolean(input.fullscreen),
    // Borderless (desktop) fullscreen, or exclusive, which switches the display to exclusiveResolution.
    fullscreenMode: choiceSetting(input.fullscreenMode, ['desktop', 'exclusive'], 'desktop'),
    exclusiveResolution: /^\d{3,5}x\d{3,5}$/.test(String(input.exclusiveResolution)) ? String(input.exclusiveResolution) : 'desktop',
    // The monitor under the mouse (usually the launcher's), the primary one, or another chosen in the
    // game's settings menu (monitor2 is the game's Monitor 2, and so on).
    display: /^monitor([2-9]|1[0-6])$/.test(String(input.display)) ? String(input.display)
      : choiceSetting(input.display, ['launcher', 'primary'], 'launcher'),
    vsync: choiceSetting(input.vsync, ['off', 'on', 'adaptive'], 'off'),
    // Straight to the title screen, and the game's frame-time overlay at start.
    skipMovies: Boolean(input.skipMovies),
    // Who the game starts as: a character's id (mods/characters/<id>), or the name the game's own menu
    // keeps; empty for Mario.
    character: typeof input.character === 'string' && /^[\w .()'-]{1,48}$/.test(input.character) && input.character.toLowerCase() !== 'mario' ? input.character : '',
    // Straight to the title: no Nintendo and Dolby logos or opening movie; off unless turned on.
    skipIntro: Boolean(input.skipIntro),
    // The game's language: the disc's own English, or a language pack (French, German, Spanish, Italian).
    language: choiceSetting(input.language, languageCodes(), 'en'),
    // The heat-wave shimmer in sunny areas; on unless turned off.
    heatHaze: input.heatHaze !== false,
    // The pause menu's Shine and blue coin tracker; on unless turned off (Eclipse has its own instead).
    pauseTracker: input.pauseTracker !== false,
    specialShines: input.specialShines !== false,
    // The radar: a map of the stage around Mario with its Shines and blue coins; off unless turned on.
    radar: Boolean(input.radar),
    // Auto save: the game saves by itself after Shines and blue coins instead of asking; on unless turned off.
    autoSave: input.autoSave !== false,
    // Which buttons the game's text shows (src/prompts.js): the GameCube's own, or another controller's or the keys.
    buttonPrompts: prompts.normalizeStyle(input.buttonPrompts),
    promptPad: prompts.normalizePad(input.promptPad),
    // HDR output (Windows): off unless chosen. With hdrCalibration the game takes peak brightness from the
    // Windows HDR Calibration profile and paper white from Windows' SDR content brightness; otherwise these
    // nits. Contrast and saturation are percent (100 unchanged); highlights is how far whites reach toward the peak.
    hdr: Boolean(input.hdr),
    hdrCalibration: input.hdrCalibration !== false,
    hdrPaperWhite: numberSetting(input.hdrPaperWhite, 200, 80, 500),
    hdrPeak: numberSetting(input.hdrPeak, 1000, 400, 4000),
    hdrContrast: numberSetting(input.hdrContrast, 100, 50, 150),
    hdrSaturation: numberSetting(input.hdrSaturation, 100, 0, 200),
    hdrHighlights: numberSetting(input.hdrHighlights, 40, 0, 100),
    overlay: Boolean(input.overlay),
    invertCameraX: input.invertCameraX !== false,
    invertCameraY: input.invertCameraY !== false,
    // The control stick's up and down while FLUDD aims in place (R all the way, or L); until it is chosen, as
    // Invert camera Y, which used to flip it too.
    invertFluddAimY: input.invertFluddAimY == null ? input.invertCameraY !== false : input.invertFluddAimY !== false,
    // The camera stays where it is put instead of swinging back behind Mario; manual turning speed; mouse look.
    freeCamera: Boolean(input.freeCamera),
    // The C-stick turns (and aims FLUDD in) the close-up camera Y opens, as well as the control stick.
    cstickAim: Boolean(input.cstickAim),
    // The C-stick's up and down tilts the camera around Mario, as the mouse does, instead of the GameCube's
    // nearer-or-further; holding the right stick in gives that back. Off unless chosen.
    cstickOrbit: Boolean(input.cstickOrbit),
    // Every controller is printed like Nintendo's (A on the right, B at the bottom): the game swaps A and B, and
    // X and Y, on the ones it doesn't read by their letters already. Off unless chosen.
    nintendoLayout: Boolean(input.nintendoLayout),
    // Controllers keep playing while another window has focus (the game on a second screen); off unless chosen.
    backgroundInput: Boolean(input.backgroundInput),
    cameraSpeed: numberSetting(input.cameraSpeed, 100, 10, 400),
    // Split-screen co-op's two views: side by side, or one above the other.
    coopSplit: input.coopSplit === 'stacked' ? 'stacked' : 'sides',
    // On unless turned off: the default keys are laid out for the mouse (left click jumps).
    mouseCamera: input.mouseCamera !== false,
    // With mouse look, the mouse turns (and aims FLUDD in) the close-up camera Y opens; on unless turned off.
    closeCameraMouse: input.closeCameraMouse !== false,
    mouseSensitivity: numberSetting(input.mouseSensitivity, 100, 5, 1000),
    // Raw mouse input for mouse look; off follows the system's pointer speed (Windows and X11). On unless turned off.
    rawMouse: input.rawMouse !== false,
    // Picture: anti-aliasing, texture filtering, sharpening, brightness (percent; 100 unchanged), fit and scaler.
    msaa: [0, 2, 4, 8].includes(Number(input.msaa)) ? Number(input.msaa) : 0,
    fxaa: Boolean(input.fxaa),
    anisotropic: [0, 2, 4, 8, 16].includes(Number(input.anisotropic)) ? Number(input.anisotropic) : 0,
    sharpen: numberSetting(input.sharpen, 0, 0, 100),
    brightness: numberSetting(input.brightness, 100, 50, 200),
    // Colour correction, as Dolphin's; off unless chosen. colorSpace: the colours of the TVs the game was made for
    // (America's, Japan's with its bluer white, Europe's); gameGamma: their gamma, which displayGamma (the player's
    // display's: sRGB, or a TV's 2.2 or 2.4) encodes again.
    colorSpace: choiceSetting(input.colorSpace, ['off', 'ntsc-m', 'ntsc-j', 'pal'], 'off'),
    gameGamma: choiceSetting(String(input.gameGamma), ['off', '2.2', '2.35', '2.5', '2.8'], 'off'),
    displayGamma: choiceSetting(String(input.displayGamma), ['srgb', '2.2', '2.4'], 'srgb'),
    aspect: choiceSetting(input.aspect, ['keep', 'stretch', 'integer'], 'keep'),
    // fsr: AMD FSR 1, which upscales a low picture sharpness with clean edges (the game's sharpening sets its strength).
    presentFilter: choiceSetting(input.presentFilter, ['bilinear', 'sharp', 'nearest', 'fsr', 'nis'], 'bilinear'),
    // With FSR 1: how far below the picture's size on screen the game renders (it sets the internal resolution).
    fsrMode: choiceSetting(input.fsrMode, ['native', 'quality', 'balanced', 'performance', 'ultraperformance'], 'quality'),
    // Master volume in percent; 100 leaves the game's sound as it is. Music and sound effects
    // (everything else the game plays) have their own volume under it.
    volume,
    musicVolume: numberSetting(input.musicVolume, 100, 0, 100),
    sfxVolume: numberSetting(input.sfxVolume, 100, 0, 100),
    textures: input.textures !== false,
    // When HD textures load: while each level loads (stage), the whole pack over the first loading
    // screens and kept (all, for graphics cards with plenty of memory), or each when first drawn (play).
    // Everything (all), or only the HUD, menus and text (hud), the world in the game's own textures
    textureCover: choiceSetting(input.textureCover, ['all', 'hud'], 'all'),
    textureLoading: choiceSetting(input.textureLoading, ['stage', 'all', 'play'], 'stage'),
    // The game compiles each level's shaders while it loads, and the rest in the background, instead
    // of when they are first drawn; on unless turned off.
    shaderWarmup: input.shaderWarmup !== false,
    // HD cutscenes are a separate 5 GB download, off unless chosen.
    cutscenes: Boolean(input.cutscenes),
    eclipse: Boolean(input.eclipse),
    // In Eclipse, the movies it kept from Sunshine play as Sunshine has them (eclipseMovieEnvironment); on unless turned off.
    eclipseSunshineMovies: input.eclipseSunshineMovies !== false,
    renderer: choiceSetting(input.renderer, info.renderers, 'opengl'),
    autoUpdate: input.autoUpdate !== false,
    // Anonymous usage heartbeats (versions and OS only); see README Privacy.
    shareUsage: input.shareUsage !== false,
    // Show what you are playing on your Discord profile while the game runs.
    discordPresence: input.discordPresence !== false,
    // Save backups the launcher makes by itself (before and after play, before updates and cleanup); on unless turned off.
    autoBackups: input.autoBackups !== false,
    // The launcher's own look: dark dialogs instead of light ones, off unless chosen.
    darkMode: Boolean(input.darkMode),
    // Keys the player changed in Settings → Controls; the rest stay the game's defaults.
    keyBindings: bindings.normalize(input.keyBindings),
    // Controller buttons the player changed in Settings → Controls.
    padBindings: bindings.normalizePads(input.padBindings),
    // How far the soft L / R bindings press the trigger, in percent (the game caps it below the click): by
    // default as far as a trigger goes without the click.
    softTrigger: numberSetting(input.softTrigger, 95, 5, 95),
    // How far a controller's sticks move before the game sees them, in percent of their travel: by default
    // the console's own (15). Games from before the setting ignore it and keep the console's.
    stickDeadzone: numberSetting(input.stickDeadzone, 15, 0, 50),
    // The keyboard layout these bindings are changes from (savedSettings moves older ones over).
    controlsLayout: CONTROLS_LAYOUT,
    // Controller rumble in percent of the slider: 0 turns it off and 50, the default, is the console's rumble.
    // The game's own strength is twice it (rumbleGameStrength): above 100 it runs the motor more often.
    rumbleStrength: numberSetting(input.rumbleStrength, 50, 0, 100),
    // DualSense FLUDD trigger: R2's resistance at the end of its pull while Mario has FLUDD, in percent of the
    // controller's strongest, in quarters as the game's settings menu has it; 0, the default, is off.
    fluddTrigger: Math.round(numberSetting(input.fluddTrigger, 0, 0, 100) / 25) * 25,
    updateChannel: normalizeChannel(input.updateChannel)
  };
  // The graphics preset chosen (src/presets.js), while the picture settings still match it; else Custom.
  settings.graphicsPreset = presets.reconcile({ ...settings, graphicsPreset: input.graphicsPreset });
  return settings;
}

function cutscenePackDirectory(root) { return path.join(root, 'mods', 'hd-cutscenes'); }

function cutscenePackRequirements(root) {
  try {
    const catalog = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'media', 'cutscene-release.json'), 'utf8'));
    if (catalog.schema !== 1 || catalog.movies.length !== 21) return null;
    let downloadBytes = 0, installedBytes = 0, largestPatch = 0;
    for (const movie of catalog.movies) {
      if (![movie.patch_bytes, movie.target_bytes].every(size => Number.isSafeInteger(size) && size > 0)) return null;
      downloadBytes += movie.patch_bytes;
      installedBytes += movie.target_bytes;
      largestPatch = Math.max(largestPatch, movie.patch_bytes);
    }
    return { downloadBytes, freeBytes: installedBytes + largestPatch + 964 * 1024 * 1024 };
  } catch (_) { return null; }
}

function cutscenePackInstalled(root) {
  const folder = cutscenePackDirectory(root);
  try {
    const release = fs.readFileSync(path.join(root, 'tools', 'media', 'cutscene-release.json'), 'utf8');
    const installed = fs.readFileSync(path.join(folder, 'installed.json'), 'utf8');
    const expected = JSON.parse(release), actual = JSON.parse(installed);
    if (expected.schema !== 1 || expected.movies.length !== 21 ||
        JSON.stringify(actual) !== JSON.stringify(expected) ||
        fs.readFileSync(path.join(folder, 'sms-hd-cutscenes-v1.complete'), 'utf8').trim() !== expected.release) return false;
    return expected.movies.every(movie => {
      const stat = fs.statSync(path.join(folder, 'files', movie.disc_path));
      return stat.isFile() && stat.size === movie.target_bytes;
    });
  } catch (_) { return false; }
}

// HD textures the UHD pack lacks, from the port's own release
// (chasem-dev/sms-hd-texture-extras). The port pins that release in
// tools/mods/texture-extras.json and records the one it installed in the
// install's .release file; a new pin means downloading only the extras again.
function textureExtrasDirectory(root) { return path.join(texturePackDirectory(root), 'sms-hd-texture-extras'); }

function textureExtrasSupported(root) {
  return fs.existsSync(path.join(root, 'tools', 'mods', 'texture-extras.json'));
}

function textureExtrasInstalled(root) {
  try {
    const pinned = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'mods', 'texture-extras.json'), 'utf8'));
    const installed = JSON.parse(fs.readFileSync(path.join(textureExtrasDirectory(root), '.release'), 'utf8'));
    return typeof pinned.md5 === 'string' && /^[0-9a-f]{32}$/.test(pinned.md5) && installed.md5 === pinned.md5;
  } catch (_) { return false; }
}

// Extras to download for these settings: HD textures on, a port that knows
// them, and not the pinned release installed.
function textureExtrasWanted(root, settings) {
  return Boolean(settings.textures) && textureExtrasSupported(root) && !textureExtrasInstalled(root);
}

// The radar's maps of Super Mario Eclipse's stages, made from Eclipse's disc
// and published with the texture extras. The port pins their release in
// tools/mods/eclipse-maps.json, installs them with Eclipse (get.py eclipse)
// and records the one it installed in mods/maps/eclipse/.release, as for the
// extras; an Eclipse install from before them, or a new pin, downloads only
// the maps.
function eclipseMapsDirectory(root) { return path.join(root, 'mods', 'maps', 'eclipse'); }

function eclipseMapsSupported(root) {
  return fs.existsSync(path.join(root, 'tools', 'mods', 'eclipse-maps.json'));
}

// The release a game version pins in tools/mods/<file>, or null.
function pinnedRelease(root, file) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'tools', 'mods', file), 'utf8')); }
  catch (_) { return null; }
}

// Whether `directory` holds the `pinned` release, by the MD5 its .release records.
function holdsRelease(directory, pinned) {
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(directory, '.release'), 'utf8'));
    return typeof pinned?.md5 === 'string' && /^[0-9a-f]{32}$/.test(pinned.md5) && installed.md5 === pinned.md5;
  } catch (_) { return false; }
}

function eclipseMapsInstalled(root) {
  return holdsRelease(eclipseMapsDirectory(root), pinnedRelease(root, 'eclipse-maps.json'));
}

// Maps to download for these settings: Eclipse with the radar on, a port that
// knows them, and not the pinned release installed.
function eclipseMapsWanted(root, settings) {
  return Boolean(settings.eclipse && settings.radar) && eclipseMapsSupported(root) && !eclipseMapsInstalled(root);
}

// Super Mario Eclipse's own HD textures (iZePlayzYT's pack, 16 GB of textures
// for Eclipse's disc), when Eclipse is played with HD textures. The port pins
// the release in tools/mods/eclipse-textures.json, installs it with get.py
// eclipse-textures into mods/eclipse-textures, outside mods/textures so
// Sunshine never loads it, and records it in .release as for the maps. Every
// game version shares one copy (game.carryUserFiles), so it is downloaded once.
function eclipseTexturesDirectory(root) { return path.join(root, 'mods', 'eclipse-textures'); }

function eclipseTexturesSupported(root) {
  return fs.existsSync(path.join(root, 'tools', 'mods', 'eclipse-textures.json'));
}

function eclipseTexturesInstalled(root) {
  return holdsRelease(eclipseTexturesDirectory(root), pinnedRelease(root, 'eclipse-textures.json'));
}

// The pack to download for these settings: Eclipse with HD textures, a port that
// knows it, and not the pinned release installed.
function eclipseTexturesWanted(root, settings) {
  return Boolean(settings.eclipse && settings.textures) && eclipseTexturesSupported(root) && !eclipseTexturesInstalled(root);
}

// Languages other than the disc's English come from language packs (the
// European release's four and community translations, published with the
// texture extras). The launcher's own catalog, language-packs.json, says
// which packs exist and which release of each to install, so a new language
// needs a new release and a launcher update, not a game update. Installed
// packs record their release in mods/languages/<code>/.release.
const LANGUAGE_PACKS = require('./language-packs.json').languages;
// what builds a translation from the disc (Allebale/sms-languages' builder zip)
const LANGUAGE_BUILDER = require('./language-packs.json').builder;
const LANGUAGES = ['en', ...Object.keys(LANGUAGE_PACKS)];

// Translations the player installed (custom-languages.js): code -> { name, sunshine, eclipse }. Codes the
// launcher has a pack of its own for are left to that pack.
let CUSTOM_LANGUAGES = {};
function setCustomLanguages(map) {
  CUSTOM_LANGUAGES = {};
  for (const [code, entry] of Object.entries(map || {})) if (!LANGUAGE_PACKS[code] && code !== 'en') CUSTOM_LANGUAGES[code] = entry;
}
function customLanguage(code) { return CUSTOM_LANGUAGES[code] || null; }
// An installed translation that is a source (custom-languages.js): built from the player's disc like the launcher's
// own ones, from its folder. null for a finished one, which is copied.
function customLanguageSource(code) {
  const forEclipse = /-eclipse$/.test(code || ''), custom = customLanguage((code || '').replace(/-eclipse$/, ''));
  const source = custom?.sources?.[forEclipse ? 'eclipse' : 'sunshine'];
  return source ? { build: code, buildUrl: source.dir, md5: source.md5, name: custom.name, english: custom.name, forEclipse } : null;
}
// Every language the Language setting offers: English, the launcher's packs, then the installed ones.
function languageCodes() { return [...LANGUAGES, ...Object.keys(CUSTOM_LANGUAGES)]; }

// Whether the game in `root` has the current copy of an installed translation (set by main.js, which knows
// where they are kept).
let customLanguageCopied = () => false;
function setCustomLanguageCheck(fn) { customLanguageCopied = typeof fn === 'function' ? fn : () => false; }
function languagePackDirectory(root, code) { return path.join(root, 'mods', 'languages', code); }

// The game's own list (tools/mods/language-packs.json): present when it plays
// language packs at all; "any_language" when it plays any installed pack,
// not only the ones it lists.
function gameLanguagePacks(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'tools', 'mods', 'language-packs.json'), 'utf8')); }
  catch (_) { return null; }
}

function languagePacksSupported(root) { return Boolean(gameLanguagePacks(root)); }

// The catalog's pack for `code`: a language, or "<language>-eclipse", the pack a
// language has of its own for Super Mario Eclipse (its entry's "eclipse": a
// translation of Eclipse's text, built from the player's Eclipse disc). A language
// whose Sunshine pack is a download lends the Eclipse build that pack (sunshineUrl,
// sunshineMd5) for the lines and pictures the two games share.
function languagePack(code) {
  const own = customLanguageSource(code);
  if (own) return own;
  if (LANGUAGE_PACKS[code]) return LANGUAGE_PACKS[code];
  const base = /^(.+)-eclipse$/.exec(code || '');
  const lang = base && LANGUAGE_PACKS[base[1]];
  if (!lang?.eclipse) return null;
  return { ...lang.eclipse, name: lang.name, english: lang.english, forEclipse: true,
    ...(lang.url ? { sunshineUrl: lang.url, sunshineMd5: lang.md5 } : {}) };
}

// Whether the game in `root` can play `code`'s pack.
function languageAvailable(root, code) {
  if (code === 'en') return true;
  const game = gameLanguagePacks(root);
  const custom = customLanguage(code.replace(/-eclipse$/, ''));
  if (custom && (code.endsWith('-eclipse') ? custom.eclipse : custom.sunshine)) return Boolean(game?.any_language);
  const pack = languagePack(code);
  return Boolean(pack && game && (game.any_language || (!pack.forEclipse && game.languages?.[code])));
}

function languagePackInstalled(root, code) {
  if (customLanguage(code.replace(/-eclipse$/, '')) && !customLanguageSource(code)) return customLanguageCopied(root, code);
  return holdsRelease(languagePackDirectory(root, code), languagePack(code));
}

// The languages for the Settings list: code, name in its own language, and
// whether the game set up in `root` plays it.
function languageChoices(root) {
  const custom = Object.entries(CUSTOM_LANGUAGES).map(([code, c]) => ({ code, name: c.name, community: true, custom: true,
    note: `${c.name} is a translation you installed${c.sunshine && c.eclipse ? '' : c.eclipse ? ', for Super Mario Eclipse only' : ', for Super Mario Sunshine only'}.`,
    eclipse: Boolean(c.eclipse), sunshine: Boolean(c.sunshine),
    available: !root || languageAvailable(root, c.sunshine ? code : `${code}-eclipse`) }));
  return LANGUAGES.map(code => code === 'en' ? { code, name: 'English', available: true }
    : { code, name: LANGUAGE_PACKS[code].name, english: LANGUAGE_PACKS[code].english,
      community: Boolean(LANGUAGE_PACKS[code].community), note: LANGUAGE_PACKS[code].note || '',
      eclipse: Boolean(LANGUAGE_PACKS[code].eclipse),
      available: !root || languageAvailable(root, code) }).concat(custom);
}

// The language the game plays in. Eclipse's text is its own, so it plays a
// language only when that language has a pack for Eclipse ("<code>-eclipse"),
// else English; the chosen language is kept for Super Mario Sunshine.
function gameLanguage(settings) {
  const custom = customLanguage(settings.language);
  if (custom) return settings.eclipse ? (custom.eclipse ? `${settings.language}-eclipse` : 'en') : (custom.sunshine ? settings.language : 'en');
  if (!LANGUAGES.includes(settings.language)) return 'en';
  if (!settings.eclipse) return settings.language;
  return LANGUAGE_PACKS[settings.language]?.eclipse ? `${settings.language}-eclipse` : 'en';
}

// The pack to download for these settings: a language other than English
// that the game plays, and not the catalog's release installed.
function languagePackWanted(root, settings) {
  const code = gameLanguage(settings);
  return code !== 'en' && languageAvailable(root, code) && !languagePackInstalled(root, code);
}

// The pinned downloads each game version keeps in its own folder: Eclipse's
// radar maps and the language packs (the achievement icons are the launcher's,
// for every version: achievement-icons.js). A new version that pins
// the same release as the last one can take that one's copy (game.carryUserFiles) instead of downloading it again.
function pinnedDownloads(root) {
  return [
    { directory: eclipseMapsDirectory(root), pinned: pinnedRelease(root, 'eclipse-maps.json') },
    ...Object.keys(LANGUAGE_PACKS).map(code => ({ directory: languagePackDirectory(root, code), pinned: LANGUAGE_PACKS[code] })),
    ...Object.keys(LANGUAGE_PACKS).filter(code => LANGUAGE_PACKS[code].eclipse)
      .map(code => ({ directory: languagePackDirectory(root, `${code}-eclipse`), pinned: languagePack(`${code}-eclipse`) })),
  ];
}

function cutscenePackSupported(root) {
  return ['install_cutscenes.py', 'cutscene-release.json'].some(file =>
    fs.existsSync(path.join(root, 'tools', 'media', file)));
}

// Settings from preferences.json. Before HD cutscenes had their own setting, HD
// textures brought them: players who already have the movie pack keep it.
// Settings saved before the keyboard and mouse layout (controlsLayout 2) kept the keys a player changed as
// changes from the classic keyboard layout. A player who changed some keeps that whole layout. One who changed
// none gets the new one, which needs mouse look, and the deeper soft press, unless they had bound soft L / R
// themselves and so chose a depth.
function savedControls(saved) {
  if (saved.controlsLayout >= CONTROLS_LAYOUT) return saved;
  const keys = saved.keyBindings && typeof saved.keyBindings === 'object' ? saved.keyBindings : {};
  if (bindings.CONTROLS.some(({ id }) => Array.isArray(keys[id])))
    return { ...saved, keyBindings: bindings.fromClassic(keys) };
  const pads = bindings.normalizePads(saved.padBindings);
  return { ...saved, mouseCamera: true, softTrigger: pads.L_SOFT || pads.R_SOFT ? saved.softTrigger : 95 };
}

function savedSettings(saved, repo) {
  if (!saved) return { textures: true };
  saved = savedControls(saved);
  // Settings saved without an arch built the x86_64 game, before Apple Silicon was the default.
  if (!('arch' in saved)) saved = { ...saved, arch: '64' };
  if ('cutscenes' in saved) return saved;
  return { ...saved, cutscenes: Boolean(saved.textures && repo && cutscenePackInstalled(repo)) };
}

// Eclipse plays its own movies, so HD cutscenes apply to Sunshine only. They
// don't need HD textures: the game plays the pack named in SMS_HD_CUTSCENES
// with SMS_TEXTURE_PACKS=0 too (gameFeatures cutscenesWithoutTextures).
function wantsCutscenes(settings) { return Boolean(settings.cutscenes && !settings.eclipse); }

// Every HD download the settings ask for is in place. Older playable
// installations (without the movie pack's files) keep playing until updated.
// What this game version supports: the Vulkan renderer (glvk), the Apple
// Silicon build (its pass plugin), and Eclipse in that build (its mods built
// with the plugin). The launcher offers each only then, since Beta and a
// chosen game source may build an older or newer game.
function gameFeatures(root) {
  const has = file => Boolean(root) && fs.existsSync(path.join(root, file));
  const mentions = (file, text) => {
    try { return Boolean(root) && fs.readFileSync(path.join(root, file), 'utf8').includes(text); } catch { return false; }
  };
  return { vulkan: has(path.join('platform', 'gx', 'src', 'vk')), appleSilicon: has(path.join('tools', 'gameptr')),
    // keyboard and mouse default keys (bindings.js DEFAULTS); an older game has the classic ones built in
    mouseKeys: mentions('bindings.txt', 'A = MOUSE_LEFT'),
    eclipseAppleSilicon: mentions(path.join('platform', 'mods', 'eclipse', 'lib', 'CMakeLists.txt'), 'SMS_GAMEPTR_PLUGIN'),
    // Eclipse plays the movies it kept from Sunshine from the Sunshine disc or the HD cutscenes (eclipseMovieEnvironment)
    eclipseSunshineMovies: mentions(path.join('platform', 'dvd', 'dvd.cpp'), 'SMS_ECLIPSE_SUNSHINE_MOVIES'),
    // HD cutscenes with HD textures off; an older game plays them only with HD textures on
    cutscenesWithoutTextures: mentions(path.join('platform', 'thp', 'hd_movie_pack.cpp'), 'without HD textures'),
    // split-screen co-op (SMS_COOP): a second player on this computer
    coop: has(path.join('ext', 'coop', 'game', 'coop.cpp')),
    // ...in every game: a second player joins whenever they press Start on another controller, so there
    // is no Play co-op (src/port_include/port_coop.h came with it)
    coopAlways: has(path.join('src', 'port_include', 'port_coop.h')),
    // co-op's player 2 as an outfit of the Characters page (SMS_COOP_CHARACTER, SMS_COOP_LOOK)
    coopCharacter: has(path.join('ext', 'coop', 'game', 'coop_character.cpp')),
    // Eclipse's other characters keep their own textures, out of Customize Mario's look (ext/look)
    characterLook: has(path.join('ext', 'look', 'game', 'look_game.cpp')),
    // online, the others drawn as the characters they play (each game's own mods/characters)
    onlineCharacters: has(path.join('decomp-patches', 'zzzzzz-character-06-multiplayer.patch')) };
}

function hdVisualsInstalled(root, settings) {
  return (!settings.textures || texturePackInstalled(root)) &&
    (!wantsCutscenes(settings) || !cutscenePackSupported(root) || cutscenePackInstalled(root));
}

function texturePackDirectory(root) { return path.join(root, 'mods', 'textures'); }

function texturePackInstalled(root) {
  const pending = [texturePackDirectory(root)];
  while (pending.length) {
    let entries;
    const directory = pending.pop();
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const entry of entries) {
      if (entry.isFile() && /^tex1_.*\.(?:dds|png)$/i.test(entry.name)) return true;
      if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
    }
  }
  return false;
}

// Custom textures: texture packs the player adds, made for Dolphin's "Load Custom Textures" (tex1_*.png or .dds
// in any sub-folder), in a folder of the launcher's own, so a new game folder keeps them.
function customTextureDirectory(userData) { return path.join(userData, 'custom-textures'); }

// Whether a folder holds a texture the game would read. Folders linked in count, as the game follows them.
function customTexturesPresent(directory) {
  const pending = [directory], seen = new Set();
  while (pending.length) {
    const folder = pending.pop();
    let entries, real;
    try { real = fs.realpathSync(folder); entries = fs.readdirSync(folder, { withFileTypes: true }); } catch (_) { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    for (const entry of entries) {
      const file = path.join(folder, entry.name);
      let kind = entry;
      if (entry.isSymbolicLink()) try { kind = fs.statSync(file); } catch (_) { continue; }
      if (kind.isFile() && /^tex1_.*\.(?:dds|png)$/i.test(entry.name)) return true;
      if (kind.isDirectory()) pending.push(file);
    }
  }
  return false;
}

// Custom cutscenes: the player's own movies (Switch ones, say), as THP files named as on the disc
// (openingA.thp), in files/data/ of a folder of the launcher's own. The game reads the folder as a mod
// (SMS_MOD), and a mod's files win over the disc's and the HD cutscenes'.
function customCutsceneDirectory(userData) { return path.join(userData, 'custom-cutscenes'); }
function customCutsceneMovies(directory) { return path.join(directory, 'files', 'data'); }

function customCutscenesPresent(directory) {
  try {
    return fs.readdirSync(customCutsceneMovies(directory), { withFileTypes: true }).some(entry =>
      /\.thp$/i.test(entry.name) && fs.statSync(path.join(customCutsceneMovies(directory), entry.name)).isFile());
  } catch (_) { return false; }
}

// SMS_MOD: the custom cutscenes for Sunshine (Eclipse plays its own movies), when there are any. The game
// splits the list at ',' and ';', so a folder named with one can't be given.
function modList(settings, customCutscenes) {
  if (settings.eclipse || !customCutscenes || /[,;]/.test(customCutscenes) || !customCutscenesPresent(customCutscenes)) return 'none';
  return customCutscenes;
}

// The texture folders the game reads, first match wins: the player's custom textures, then, playing
// Eclipse, Eclipse's own HD textures (any release installed, until a new one replaces it), then the HD textures.
function texturePackFolders(settings, root, customTextures) {
  const folders = [];
  if (customTextures && customTexturesPresent(customTextures)) folders.push(customTextures);
  // a language pack built with HD pictures of its own (textures/, named for the textures it puts in)
  const language = gameLanguage(settings);
  const languageTextures = language !== 'en' && path.join(languagePackDirectory(root, language), 'textures');
  if (settings.textures && languageTextures && fs.existsSync(languageTextures)) folders.push(languageTextures);
  if (settings.textures && settings.eclipse && fs.existsSync(path.join(eclipseTexturesDirectory(root), '.release')))
    folders.push(eclipseTexturesDirectory(root));
  if (settings.textures) folders.push(texturePackDirectory(root));
  return folders;
}

// When HD textures load. Whole pack keeps every texture in video memory (about 4 GB for Sunshine's); Eclipse's
// own pack is 16 GB, more than graphics cards have, so with it Whole pack loads before each level instead.
function texturePreload(settings, root) {
  const eclipsePack = texturePackFolders(settings, root, null).includes(eclipseTexturesDirectory(root));
  if (settings.textureLoading === 'all' && eclipsePack) return '1';
  return { all: 'all', play: '0' }[settings.textureLoading] || '1';
}

// `customTextures` is the custom textures folder, for playing (texturePackFolders), and `customCutscenes`
// the custom cutscenes folder (modList).
function buildEnvironment(settings, disc, root, { customTextures = null, customCutscenes = null } = {}) {
  if (!root) throw new Error('The port folder is required to configure texture packs.');
  const env = {
    ...process.env,
    SMS_ARCH: settings.arch,
    SMS_ECLIPSE: settings.eclipse ? '1' : '0',
    SMS_GX_BACKEND: settings.renderer === 'vulkan' ? 'vulkan' : 'opengl',
    // Older game versions build the Vulkan backend on Linux only by default. The
    // game doesn't build it on Windows by default, where it is untested, so it is
    // built in there only for a player who picks Vulkan.
    ...(process.platform === 'darwin' || process.platform === 'win32' && settings.renderer === 'vulkan' ? { SMS_GX_VULKAN: 'ON' } : {}),
    SMS_DISC_IMAGE: disc,
    // The launcher runs sms with the disc, so skip build.sh's 1.1 GiB sms-standalone copy.
    SMS_STANDALONE: '0',
    SMS_WIDESCREEN: settings.widescreen,
    SMS_WIDESCREEN_HUD: settings.hudEdges ? 'edges' : 'centre',
    SMS_FRAME_RATE: String(normalizeSettings(settings).frameRate),
    SMS_FULLSCREEN: settings.fullscreen ? (settings.fullscreenMode === 'exclusive' ? 'exclusive' : '1') : '0',
    SMS_VSYNC: settings.vsync === 'adaptive' ? 'adaptive' : settings.vsync === 'on' ? '1' : '0',
    SMS_SKIP_MOVIES: settings.skipMovies ? '1' : '0',
    SMS_CHARACTER: settings.character || 'mario',
    SMS_SKIP_INTRO: settings.skipIntro ? '1' : '0',
    SMS_LANGUAGE: root && !languageAvailable(root, gameLanguage(settings)) ? 'en' : gameLanguage(settings),
    SMS_SOFT_TRIGGER: String(settings.softTrigger ?? 95),
    SMS_STICK_DEADZONE: String(settings.stickDeadzone ?? 15),
    SMS_RUMBLE: settings.rumbleStrength === 0 ? '0' : '1',
    SMS_RUMBLE_STRENGTH: String(rumbleGameStrength(settings.rumbleStrength)),
    // games from before the setting ignore it
    SMS_FLUDD_TRIGGER: String(settings.fluddTrigger ?? 0),
    SMS_HEAT_HAZE: settings.heatHaze === false ? '0' : '1',
    SMS_PAUSE_TRACKER: settings.pauseTracker === false ? '0' : '1',
    SMS_SPECIAL_SHINES: settings.specialShines === false ? '0' : '1',
    SMS_RADAR: settings.radar ? '1' : '0',
    SMS_AUTO_SAVE: settings.autoSave === false ? '0' : '1',
    SMS_BUTTON_PROMPTS: prompts.normalizeStyle(settings.buttonPrompts),
    SMS_BUTTON_PROMPT_PAD: prompts.normalizePad(settings.promptPad),
    SMS_HDR: settings.hdr ? '1' : '0',
    // The look also with HDR off: the game's settings menu can turn HDR on.
    SMS_HDR_PAPER_WHITE: settings.hdrCalibration === false ? String(settings.hdrPaperWhite ?? 200) : 'auto',
    SMS_HDR_PEAK: settings.hdrCalibration === false ? String(settings.hdrPeak ?? 1000) : 'auto',
    SMS_HDR_CONTRAST: String(settings.hdrContrast ?? 100),
    SMS_HDR_SATURATION: String(settings.hdrSaturation ?? 100),
    SMS_HDR_HIGHLIGHTS: String(settings.hdrHighlights ?? 40),
    SMS_OVERLAY: settings.overlay ? '1' : '0',
    SMS_CAMERA_INVERT_X: settings.invertCameraX ? '1' : '0',
    SMS_CAMERA_INVERT_Y: settings.invertCameraY ? '1' : '0',
    SMS_FLUDD_AIM_INVERT_Y: (settings.invertFluddAimY ?? settings.invertCameraY) ? '1' : '0',
    SMS_FREE_CAMERA: settings.freeCamera ? '1' : '0',
    SMS_CLOSE_CAMERA_CSTICK: settings.cstickAim ? '1' : '0',
    SMS_CSTICK_ORBIT: settings.cstickOrbit ? '1' : '0',
    SMS_NINTENDO_LAYOUT: settings.nintendoLayout ? '1' : '0',
    SMS_BACKGROUND_INPUT: settings.backgroundInput ? '1' : '0',
    SMS_COOP_SPLIT: settings.coopSplit === 'stacked' ? 'stacked' : 'sides',
    SMS_CAMERA_SPEED: String(settings.cameraSpeed ?? 100),
    SMS_MOUSE_CAMERA: settings.mouseCamera === false ? '0' : '1',
    SMS_CLOSE_CAMERA_MOUSE: settings.closeCameraMouse === false ? '0' : '1',
    SMS_MOUSE_SENSITIVITY: String(settings.mouseSensitivity ?? 100),
    SMS_MOUSE_RAW: settings.rawMouse === false ? '0' : '1',
    SMS_MSAA: String(settings.msaa ?? 0),
    SMS_FXAA: settings.fxaa ? '1' : '0',
    SMS_ANISO: String(settings.anisotropic ?? 0),
    SMS_SHARPEN: String(settings.sharpen ?? 0),
    SMS_GAMMA: ((settings.brightness ?? 100) / 100).toFixed(2),
    SMS_COLOR_SPACE: settings.colorSpace || 'off',
    SMS_GAME_GAMMA: settings.gameGamma || 'off',
    SMS_DISPLAY_GAMMA: settings.displayGamma || 'srgb',
    SMS_ASPECT: settings.aspect || 'keep',
    SMS_PRESENT_FILTER: settings.presentFilter || 'bilinear',
    // the upscaling quality, for FSR 1 or NIS (NVIDIA Image Scaling); the game uses it only with one of them, and
    // has it for when its settings menu turns one on
    SMS_FSR_MODE: settings.fsrMode || 'quality',
    SMS_VOLUME: String(settings.volume ?? 100),
    SMS_MUSIC_VOLUME: String(settings.musicVolume ?? 100),
    SMS_SFX_VOLUME: String(settings.sfxVolume ?? 100),
    SMS_GX_SCALE: String(settings.resolution),
    // The game splits the list at ';' (and at ':' outside a drive letter) on every system.
    SMS_TEXTURE_PACKS: texturePackFolders(settings, root, customTextures).join(';') || '0',
    SMS_TEXTURE_PACK_PRELOAD: texturePreload(settings, root),
    SMS_TEXTURE_PACK_HUD_ONLY: settings.textureCover === 'hud' ? '1' : '0',
    SMS_GX_SHADER_WARMUP: settings.shaderWarmup === false ? '0' : '1',
    SMS_MOD: modList(settings, customCutscenes),
    SMS_HD_CUTSCENES: wantsCutscenes(settings) ? cutscenePackDirectory(root) : '0'
  };
  // The fullscreen type and size also when the game starts in a window: F11 and the game's settings menu use them.
  env.SMS_FULLSCREEN_TYPE = settings.fullscreenMode === 'exclusive' ? 'exclusive' : 'desktop';
  if (/^\d+x\d+$/.test(settings.exclusiveResolution || '')) env.SMS_FULLSCREEN_MODE = settings.exclusiveResolution;
  if (settings.display === 'primary') env.SMS_DISPLAY = '0';
  else if (/^monitor\d+$/.test(settings.display || '')) env.SMS_DISPLAY = String(Number(settings.display.slice(7)) - 1);
  return env;
}

// Super Mario Eclipse kept ten of Sunshine's movies, re-encoded blurrier. A game that can plays
// Sunshine's own instead: from the player's disc, or the HD cutscenes' when they are on and installed.
function eclipseMovieEnvironment(root, settings, rom) {
  if (!settings.eclipse || !gameFeatures(root).eclipseSunshineMovies) return {};
  if (settings.eclipseSunshineMovies === false) return { SMS_ECLIPSE_SUNSHINE_MOVIES: '0' };
  const env = { SMS_ECLIPSE_SUNSHINE_MOVIES: rom };
  if (settings.cutscenes && cutscenePackInstalled(root)) env.SMS_HD_CUTSCENES = cutscenePackDirectory(root);
  return env;
}

function gameDisc(root, rom, eclipse) {
  if (!eclipse) return validateRom(rom);
  const modDisc = path.join(root, ECLIPSE_ISO);
  if (!fs.existsSync(modDisc)) throw new Error('Set up Eclipse using your own game disc file first.');
  return modDisc;
}

function binaryPath(root, settings, platform = process.platform) {
  const info = platformInfo(platform);
  const suffix = settings.eclipse ? '-eclipse' : '';
  return path.join(root, 'build', `${info.id}-${settings.arch}${suffix}`, platform === 'win32' ? 'sms.exe' : 'sms');
}

// MinGW's compiler can't open a path of 260 characters or more. The deepest
// file a Windows build writes is an object's dependency file, in a folder
// CMake shortens to a 32-character hash: 109 characters below the game
// folder for Sunshine (build/windows-64/CMakeFiles/sms_game.dir/<hash>/
// MarDirectorCreateObjects.cpp.obj.d), 129 for Eclipse's mods
// (…-eclipse/eclipse-build/CMakeFiles/eclipse_objs.dir/./<hash>/character_select.cpp.obj.d).
function windowsPathLimit(settings) { return settings.eclipse ? 130 : 150; }

// The compiler's own headers count too. GCC opens them through its install
// prefix as is (mingw64/bin/../lib/gcc/x86_64-w64-mingw32/16.2.0/../../../../
// include/c++/16.2.0/…) and only its errors show the shortened path, so a
// header that is there fails with "No such file or directory". The deepest
// one a build includes, …/x86_64-w64-mingw32/bits/messages_members.h, is 123
// characters below the MSYS2 folder that way; c++config.h, which every C++
// file includes, 116.
const WINDOWS_MSYS2_PATH_LIMIT = 136;
const WINDOWS_MAX_PATH = 259;

// When a Windows build would fail because a path is too long: the folder the
// player can move (the portable folder) or choose (the one holding the setup
// files), how long its path is and may be, and what to do; otherwise null.
// The limit is the tightest of the game folder's and, when they're inside
// that folder, the MSYS2 build tools'.
function longPathProblem(root, settings, { platform = process.platform, portable = false,
  folder = path.win32.dirname(root), msys = '' } = {}) {
  if (platform !== 'win32' || !root) return null;
  const inside = file => file.length > folder.length && file.startsWith(folder) && /[\\/]/.test(file[folder.length]);
  const limit = Math.min(...[[root, windowsPathLimit(settings)], [msys, WINDOWS_MSYS2_PATH_LIMIT]]
    .filter(([file]) => file && inside(file)).map(([file, most]) => most - (file.length - folder.length)));
  if (folder.length <= limit) return null;
  const name = portable ? 'The SMS-Launcher-Portable folder' : 'The folder holding the setup files';
  const fix = portable
    ? 'Move the launcher and its SMS-Launcher-Portable folder together to a short folder such as C:\\Games, and open it from there.'
    : 'Choose a shorter folder for Setup files in Settings, such as C:\\Games.';
  return { folder, length: folder.length, limit, deepest: WINDOWS_MAX_PATH - limit, portable,
    message: `${name}'s path is ${folder.length} characters long, more than the ${limit} Windows can build ` +
      `${settings.eclipse ? 'Super Mario Eclipse' : 'the game'} in, so the build would fail: Windows' compiler can't open paths of ` +
      `260 characters or more, and the build reaches ${WINDOWS_MAX_PATH - limit} characters deeper than this folder. ${fix}` };
}

function playableInstall(saved, platform = process.platform) {
  if (!saved.repo || !saved.settings) return null;
  const settings = normalizeSettings(saved.settings, platform);
  if (!fs.existsSync(binaryPath(saved.repo, settings, platform))) return null;
  return { repo: saved.repo, settings, rom: saved.rom, saveDirectory: saved.saveDirectory || null };
}

// The MSYS shell's environment: the MinGW tools ahead of the Windows path.
function msysEnvironment(msys, environment) {
  const bins = environment.SMS_WINDOWS_32_CROSS ? []
    : [path.join(msys, environment.SMS_ARCH === '32' ? 'mingw32' : 'mingw64', 'bin'), path.join(msys, 'usr', 'bin')];
  return { ...prependWindowsPath(environment, bins),
    MSYSTEM: environment.SMS_ARCH === '32' && !environment.SMS_WINDOWS_32_CROSS ? 'MINGW32' : 'MINGW64', CHERE_INVOKING: '1' };
}

// The launcher's own scripts (texture-progress.py and the rest): in its
// resources once packaged. The portable launcher runs them from its own copy
// (useLauncherScripts), since its resources sit in a temporary folder that
// opening the .exe a second time deletes while this one is still running.
let launcherScripts = null;
function useLauncherScripts(directory) { launcherScripts = directory; }

function launcherScript(name) {
  if (launcherScripts && fs.existsSync(path.join(launcherScripts, name))) return path.join(launcherScripts, name);
  return __dirname.includes('app.asar') ? path.join(process.resourcesPath, 'scripts', name) : path.resolve(__dirname, '..', 'scripts', name);
}

function commandFor(root, action, args = [], platform = process.platform, environment = process.env) {
  if (platform === 'win32' && action === 'run')
    return gameRunCommand(root, { arch: environment.SMS_ARCH || '64' }, args[0], platform, environment);
  const textureProgress = launcherScript('texture-progress.py');
  const installLanguage = launcherScript('install-language.py');
  const resumeDownloads = launcherScript('resume_downloads.py');
  // a language pack: [code, name, url, md5, size] from the catalog, or [code, name, --build, folder, md5, disc]
  // (and the Sunshine pack's url and md5 for an Eclipse pack that takes lines from it)
  const pack = action === 'language' ? languagePack(args[0]) : null;
  if (action === 'language' && !pack) throw new Error(`There is no language pack "${args[0]}".`);
  // a translation the launcher carries is built from the disc (args[1]) instead
  if (pack?.build && !args[1]) throw new Error(`The ${pack.english} language is built from your disc, and no disc is set.`);
  const packArgs = !pack ? []
    : pack.build ? [args[0], pack.name, '--build', LANGUAGE_BUILDER.url, LANGUAGE_BUILDER.md5, pack.buildUrl, pack.md5, args[1],
      ...(pack.sunshineUrl ? [pack.sunshineUrl, pack.sunshineMd5] : [])]
      : [args[0], pack.name, pack.url, pack.md5, String(pack.size)];
  if (platform !== 'win32') {
    const file = ['python', 'textures', 'texture-extras', 'eclipse-maps', 'eclipse-textures', 'language', 'cutscenes'].includes(action) ? 'python3' : path.join(root, `${action}.sh`);
    const commandArgs = action === 'python' ? [textureProgress, path.join(root, 'tools', 'mods', 'get.py'), 'eclipse', '--iso', ...args]
      : action === 'textures' ? [textureProgress, path.join(root, 'tools', 'mods', 'get.py')]
        : action === 'texture-extras' ? [textureProgress, path.join(root, 'tools', 'mods', 'get.py'), 'extras', '--if-outdated']
        : action === 'eclipse-maps' ? [textureProgress, path.join(root, 'tools', 'mods', 'get.py'), 'eclipse-maps', '--if-outdated']
        : action === 'eclipse-textures' ? [textureProgress, path.join(root, 'tools', 'mods', 'get.py'), 'eclipse-textures', '--if-outdated']
        : action === 'language' ? [textureProgress, installLanguage, ...packArgs]
        : action === 'cutscenes' ? [resumeDownloads, 'tools/media/install_cutscenes.py', '--iso', ...args] : args;
    return { command: file, args: commandArgs, cwd: root, env: environment };
  }
  const msys = environment.MSYS2_ROOT || 'C:\\msys64';
  const bash = path.join(msys, 'usr', 'bin', 'bash.exe');
  if (!fs.existsSync(bash)) throw new Error(`The Windows build tools are missing. Install it at ${msys} or set MSYS2_ROOT.`);
  // Python is a native Windows program: it gets the Windows paths as they are. A /e/... path relies on MSYS2
  // converting it on the way, which it skips for any argument holding ` ' * ? [ or ] (E:\[Games]\... reached
  // Python as /e/[Games]/..., which it opened as C:\e\[Games]\...).
  const script = action === 'python'
    ? 'cd "$(cygpath -u "$1")" && python "$2" tools/mods/get.py eclipse --iso "$3"'
    : action === 'cutscenes'
      ? 'cd "$(cygpath -u "$1")" && python "$2" tools/media/install_cutscenes.py --iso "$3"'
    : action === 'textures'
      ? 'cd "$(cygpath -u "$1")" && python "$2" tools/mods/get.py'
    : action === 'texture-extras'
      ? 'cd "$(cygpath -u "$1")" && python "$2" tools/mods/get.py extras --if-outdated'
    : action === 'eclipse-maps'
      ? 'cd "$(cygpath -u "$1")" && python "$2" tools/mods/get.py eclipse-maps --if-outdated'
    : action === 'eclipse-textures'
      ? 'cd "$(cygpath -u "$1")" && python "$2" tools/mods/get.py eclipse-textures --if-outdated'
    : action === 'language'
      ? 'cd "$(cygpath -u "$1")" && python "$2" "$3" "${@:4}"'
    : action === 'clean'
      ? 'cd "$(cygpath -u "$1")" && ./clean.sh "${@:2}"'
      : `cd "$(cygpath -u "$1")" && ./${action}.sh "$(cygpath -u "$2")"`;
  return {
    command: bash,
    args: ['-c', script, 'sms-launcher', root, ...(['textures', 'texture-extras', 'eclipse-maps', 'eclipse-textures'].includes(action) ? [textureProgress]
      : action === 'language' ? [textureProgress, installLanguage, ...packArgs]
      : action === 'python' ? [textureProgress, args[0]]
      : action === 'cutscenes' ? [resumeDownloads, args[0]] : args)], cwd: root,
    env: msysEnvironment(msys, environment)
  };
}

function eclipseBuildCommand(root, settings, platform = process.platform, environment = process.env) {
  const script = launcherScript('build-eclipse.sh');
  if (platform !== 'win32') return { command: script, args: [root, settings.arch], cwd: root, env: environment };
  const msys = environment.MSYS2_ROOT || 'C:\\msys64';
  const bash = path.join(msys, 'usr', 'bin', 'bash.exe');
  if (!fs.existsSync(bash)) throw new Error(`The Windows build tools are missing. Install it at ${msys} or set MSYS2_ROOT.`);
  return {
    command: bash,
    args: ['-c', 'exec "$(cygpath -u "$1")" "$(cygpath -u "$2")" "$3"', 'sms-launcher', script, root, settings.arch],
    cwd: root,
    env: msysEnvironment(msys, environment)
  };
}

// Spawn the Windows executable directly: MSYS bash translates many native
// exception statuses to 127, which hides the cause of a game crash.
function gameRunCommand(root, settings, disc, platform = process.platform, environment = process.env) {
  const binary = binaryPath(root, settings, platform);
  if (platform === 'linux' && settings.arch === '32' && environment.SMS_LINUX32_ROOT)
    return { command: path.join(environment.SMS_LINUX32_ROOT, 'i686-buildroot-linux-gnu', 'sysroot', 'lib', 'ld-linux.so.2'),
      args: ['--library-path', environment.SMS_LINUX32_LIBRARY_PATH, binary, disc], cwd: root,
      env: { ...environment, SMS_GAME_EXECUTABLE: binary } };
  if (platform !== 'win32') return { command: binary, args: [disc], cwd: root, env: environment };
  return {
    command: binary, args: [disc], cwd: root,
    env: prependWindowsPath(environment, gameRuntimeFolders(settings, environment))
  };
}

// Where the Windows game's DLLs come from: the runtime of the compiler that built it.
function gameRuntimeFolders(settings, environment = process.env) {
  const msys = environment.MSYS2_ROOT || 'C:\\msys64';
  const runtime = settings.arch === '32' ? 'mingw32' : 'mingw64';
  return settings.arch === '32' && environment.SMS_WINDOWS_32_CROSS
    ? [path.join(msys, 'opt', 'i686-w64-mingw32', 'bin'), path.join(msys, runtime, 'bin')]
    : [path.join(msys, runtime, 'bin')];
}

function eclipseRunCommand(...args) { return gameRunCommand(...args); }

module.exports = { PORT_URL, ECLIPSE_ISO, platformInfo, isPort, validateRom, normalizeSettings, savedSettings, gameFeatures,
  texturePackDirectory, texturePackInstalled, customTextureDirectory, customTexturesPresent, texturePackFolders,
  customCutsceneDirectory, customCutsceneMovies, customCutscenesPresent, textureExtrasDirectory, textureExtrasSupported, textureExtrasInstalled, textureExtrasWanted,
  eclipseMapsDirectory, eclipseMapsSupported, eclipseMapsInstalled, eclipseMapsWanted,
  eclipseTexturesDirectory, eclipseTexturesSupported, eclipseTexturesInstalled, eclipseTexturesWanted, pinnedRelease,
  LANGUAGES, LANGUAGE_PACKS, languageCodes, setCustomLanguages, customLanguage, customLanguageSource, setCustomLanguageCheck, languagePack, gameLanguage, languagePackDirectory, languagePacksSupported, languageAvailable, languageChoices,
  languagePackInstalled, languagePackWanted, holdsRelease, pinnedDownloads,
  cutscenePackDirectory, cutscenePackInstalled, cutscenePackSupported, cutscenePackRequirements, wantsCutscenes, hdVisualsInstalled, buildEnvironment, eclipseMovieEnvironment, gameDisc, binaryPath,
  useLauncherScripts, launcherScript, commandFor, eclipseBuildCommand, eclipseRunCommand, gameRuntimeFolders, playableInstall, windowsPathLimit, longPathProblem };
