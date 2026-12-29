'use strict';

// The world editor's side in the main process: the stages on the player's
// disc, a catalog of everything placed in any of them, stages loaded for
// editing, the models the editor draws, and exports back to the game's own
// formats (map/scene.bin, map/map.col and whole data/scene/*.szs archives).

const fs = require('node:fs');
const path = require('node:path');
const { Disc } = require('./disc');
const archive = require('./archive');
const sceneBin = require('./scene-bin');
const collisionFile = require('./collision');
const j3d = require('./j3d');
const levelModel = require('./level-model');
const stage = require('./world-stage');
const write = require('./j3d-write');
const DATA = require('./world-data.json');

const CATALOG_VERSION = 10;
const PROJECT_FORMAT = 'sms-world';

// Stage file prefixes -> the world they belong to.
const WORLDS = [
  { id: 'dolpic', name: 'Delfino Plaza', match: /^dolpic/ },
  { id: 'airport', name: 'Delfino Airport', match: /^airport/ },
  { id: 'bianco', name: 'Bianco Hills', match: /^bia/ },
  { id: 'ricco', name: 'Ricco Harbor', match: /^ric/ },
  { id: 'mamma', name: 'Gelato Beach', match: /^mam/ },
  { id: 'pinna', name: 'Pinna Park', match: /^pinna/ },
  { id: 'sirena', name: 'Sirena Beach', match: /^sirena/ },
  { id: 'delfino', name: 'Hotel Delfino', match: /^delfino/ },
  { id: 'casino', name: 'Casino Delfino', match: /^casino/ },
  { id: 'mare', name: 'Noki Bay', match: /^mare/ },
  { id: 'monte', name: 'Pianta Village', match: /^monte/ },
  { id: 'corona', name: 'Corona Mountain', match: /^coro/ },
  { id: 'option', name: 'Title and menus', match: /^option/ },
];
const OTHER_WORLD = { id: 'other', name: 'Other stages' };

const CATEGORIES = [
  { id: 'buildings', label: 'Buildings & structures' },
  { id: 'nature', label: 'Plants & animals' },
  { id: 'decorations', label: 'Decorations & signs' },
  { id: 'npcs', label: 'NPCs' },
  { id: 'enemies', label: 'Enemies' },
  { id: 'bosses', label: 'Bosses' },
  { id: 'items', label: 'Items & collectibles' },
  { id: 'interactive', label: 'Blocks, doors & switches' },
  { id: 'vehicles', label: 'Rides & vehicles' },
  { id: 'water', label: 'Water' },
  { id: 'effects', label: 'Effects' },
  { id: 'markers', label: 'Markers & triggers' },
];

// Names players know, where the game's own type or model names don't say.
const LABELS = {
  Coin: 'Coin', CoinBlue: 'Blue coin', CoinRed: 'Red coin', FlowerCoin: 'Flower coin', CoinFish: 'Coin fish',
  Shine: 'Shine Sprite', MonumentShine: 'Shine Gate Shine', Mushroom1upX: '1-Up mushroom', NozzleBox: 'Nozzle box',
  ItemNozzle: 'FLUDD nozzle', WaterRecoverObj: 'Water refill', EggYoshi: 'Yoshi egg', RedCoinSwitch: 'Red coin switch',
  Mario: 'Mario start point', NPCKinopio: 'Toad', NPCKinojii: 'Toadsworth', NPCPeach: 'Princess Peach', NPCRaccoonDog: 'Tanooki',
  NPCSunflowerL: 'Sunflower parent', NPCSunflowerS: 'Sunflower kid', NPCBoard: 'Talking sign', NPCDummy: 'Silent NPC',
  NPCMonteM: 'Pianta man', NPCMonteMA: 'Pianta man (aloha)', NPCMonteMB: 'Pianta man (B)', NPCMonteMC: 'Pianta man (C)',
  NPCMonteMD: 'Pianta man (runner)', NPCMonteME: 'Pianta man (cannon cleaner)', NPCMonteMF: 'Pianta man (F)', NPCMonteMG: 'Pianta man (G)',
  NPCMonteMH: 'Pianta man (ukulele)', NPCMonteW: 'Pianta woman', NPCMonteWA: 'Pianta woman (A)', NPCMonteWB: 'Pianta woman (B)', NPCMonteWC: 'Pianta woman (C)',
  NPCMareM: 'Noki man', NPCMareMA: 'Noki man (A)', NPCMareMB: 'Noki man (B)', NPCMareMC: 'Noki man (C)', NPCMareMD: 'Noki man (D)',
  NPCMareW: 'Noki woman', NPCMareWA: 'Noki woman (A)', NPCMareWB: 'Noki woman (B)',
  HamuKuri: "Strollin' Stu", HaneHamuKuri: "Winged Strollin' Stu", HaneHamuKuri2: "Winged Strollin' Stu (2)", FireHamuKuri: 'Fire Stu',
  Gesso: 'Blooper', SurfGesoGreen: 'Surfing Blooper (green)', SurfGesoRed: 'Surfing Blooper (red)', SurfGesoYellow: 'Surfing Blooper (yellow)',
  ElecNokonoko: 'Electrokoopa', PoiHana: 'Cataquack', PoiHanaRed: 'Red Cataquack', SleepPoiHana: 'Sleeping Cataquack',
  StayPakkun: 'Piranha plant', BossPakkun: 'Petey Piranha', KBossPakkun: 'Petey Piranha (Bowser\'s)', BossGesso: 'Gooper Blooper',
  BossEel: 'Eely-Mouth', BossManta: 'Phantamanta', BossTelesa: 'King Boo', BossWanwan: 'Chain Chomp', BossHanachan: 'Wiggler',
  SleepBossHanachan: 'Sleeping Wiggler', Koopa: 'Bowser', KoopaJr: 'Bowser Jr.', LimitKoopaJr: 'Shadow Mario chase', TinKoopa: 'Mecha-Bowser',
  BalloonKoopaJr: 'Bowser Jr. balloon', DebuTelesa: 'Big Boo', BoxTelesa: 'Boo in a box', LoopTelesa: 'Circling Boo',
  MarioModokiTelesa: 'Boo disguised as Mario', SeeTelesa: 'Peeking Boo', PictureTeresa: 'Boo painting', PosterTeresa: 'Boo poster',
  AnimalBird: 'Bird', AnimalMew: 'Seagull', FishoidA: 'Fish school (A)', FishoidB: 'Fish school (B)', FishoidC: 'Fish school (C)', FishoidD: 'Fish school (D)',
  Butterfly: 'Butterfly', ButterflyB: 'Butterfly (B)', ButterflyC: 'Butterfly (C)', BeeHive: 'Beehive',
  WoodBox: 'Wooden crate', WoodBarrel: 'Barrel', Manhole: 'Manhole', TurboNozzleDoor: 'Turbo nozzle door', SuperHipDropBlock: 'Ground-pound block',
  Billboard: 'Billboard', DolWeathercock: 'Weathervane', MapObjFlag: 'Flag', MapObjChangeStage: 'Stage exit', WarpArea: 'Warp area',
  MapObjWaterSpray: 'Water spray', MapObjSmoke: 'Smoke', EffectFire: 'Fire', EffectPinnaFunsui: 'Pinna fountain', EffectBiancoFunsui: 'Bianco fountain',
  BigWindmill: 'Big windmill', MiniWindmill: 'Small windmill', WindmillRoof: 'Windmill roof', FerrisWheel: 'Ferris wheel', Merrygoround: 'Merry-go-round',
  PinnaCoaster: 'Roller coaster', RideCloud: 'Cloud platform', LeafBoat: 'Leaf boat', LeafBoatRotten: 'Rotten leaf boat', MammaYacht: 'Yacht',
  JumpMushroom: 'Bouncy mushroom', SandCastle: 'Sand castle', SandBird: 'Sand bird', SandBlock: 'Sand block', BrickBlock: 'Brick block',
  NormalBlock: 'Block', YoshiBlock: 'Yoshi block', IceBlock: 'Ice block', WatermelonBlock: 'Watermelon block', NormalLift: 'Lift',
  Fruit: 'Fruit', ResetFruit: 'Fruit', CoverFruit: 'Fruit (covered)', RandomFruit: 'Random fruit', BananaTree: 'Banana tree', FruitTree: 'Fruit tree',
  Palm: 'Palm tree', PalmNatume: 'Date palm', PalmOugi: 'Fan palm', PalmSago: 'Sago palm', MapObjTreeScale: 'Tree',
  SamboHead: 'Pokey head', SamboFlower: 'Pokey flower', GateKeeper: 'Polluted Piranha Plant', OrangeSeal: 'Orange goop seal',
  Cannon: 'Cannon', DemoCannon: 'Cannon (cutscene)', Rocket: 'Rocket', FruitsBoat: 'Fruit boat', FruitsBoatB: 'Fruit boat (B)',
  MapStaticObj: 'Stage piece', MapObjBase: 'Stage object', MapObjGeneral: 'Stage object', MapObjFloatOnSea: 'Floating object',
  BalloonHelp: 'Hint balloon', SwitchHelp: 'Switch hint', HideObj: 'Hidden object', HipDropHideObj: 'Ground-pound spot',
  WaterHitHideObj: 'Spray-to-reveal spot', WaterHitPictureHideObj: 'Spray-to-reveal picture', HideObjPictureTwin: 'Shine picture sign',
  BiaWatermill: 'Bianco watermill', BiaWatermillVertical: 'Bianco watermill (upright)', BiaBell: 'Bianco bell', BiaTurnBridge: 'Turning bridge',
  BellWatermill: 'Watermill bell', BellDolpicPolice: 'Delfino bell (police)', BellDolpicTV: 'Delfino bell (TV)', DptMonteFence: 'Pianta fence',
  BathtubPeach: 'Peach in the bathtub', Bathtub: 'Bathtub', SandBombBase: 'Sand sculpture', SandEgg: 'Sand egg', SandLeafBase: 'Sand leaf base',
  SlotDrum: 'Slot drum', ItemSlotDrum: 'Item slot drum', TelesaSlot: 'Boo slot drum', CasinoPanelGate: 'Casino panel gate', CasinoRoulette: 'Casino roulette',
  Roulette: 'Roulette', Item: 'Item', MapObjNail: 'Nail', MapObjSwitch: 'Switch', MapObjRootPakkun: 'Piranha vines', MapObjTreeScale: 'Swaying tree',
  FenceInner: 'Inner fence', FenceRevolve: 'Revolving fence', FenceWaterH: 'Water fence (across)', FenceWaterV: 'Water fence (upright)', RailFence: 'Rail fence',
  RailBlock: 'Rail block', RailBlockB: 'Rail block (blue)', RailBlockR: 'Rail block (red)', RollBlock: 'Roll block', RollBlockB: 'Roll block (blue)', RollBlockY: 'Roll block (yellow)',
  WoodBlock: 'Wood block', BoxTelesa: 'Boo in a box', GateShell: 'Shell gate', JumpBase: 'Jump base', IceBlock: 'Ice block', PanelBreak: 'Breaking panel',
  PanelRevolve: 'Revolving panel', ChestRevolve: 'Revolving chest', ExRollCube: 'Rolling cube', EXRollCube: 'Rolling cube', Closet: 'Closet', Cogwheel: 'Cogwheel',
  MareGate: 'Noki gate', MareFall: 'Noki waterfall', MareCork: 'Cork', CraneRotY: 'Turning crane', craneUpDown: 'Crane (up and down)', CraneUpDown: 'Crane (up and down)',
  LeanMirror: 'Leaning mirror', GetaGreen: 'Geta (green)', GetaOrange: 'Geta (orange)', GoalFlag: 'Goal flag', SwingBoard: 'Swing board',
  SirenabossWall: 'Hotel boss wall', MapObjSteam: 'Steam', DoroHaneKuri: 'Goop-winged Stu', BossDangoHamuKuri: 'Giant Strollin\' Stu stack', LampTrapIron: 'Lamp trap (iron)', LampTrapSpike: 'Lamp trap (spiked)',
};
const VARIANT_LABELS = {
  coin: null, invisible_coin: 'Invisible coin', fruitcoconut: 'Coconut', fruitpapaya: 'Papaya', fruitdurian: 'Durian', fruitpine: 'Pineapple',
  fruitbanana: 'Banana', redpepper: 'Red pepper', fruitcoverpine: 'Pineapple', rocket_nozzle_item: 'Rocket', back_nozzle_item: 'Turbo',
  normal_nozzle_item: 'Hover', palmnormal: null, palmleaf: 'Leaf', flagwhite: 'White', kibako: null, mushroom1upx: null,
  monumentshine: null, eggyoshievent: 'Event', billboard_sun: 'Sun', dptweathercock: null, normallift: null, merry: null,
  coaster: null, cloud: null, jumpbase: null, mammayacht00: null, belldolpic: null, getag: null, getao: null,
  dptcannon: 'Delfino cannon', dptcoronafence: 'Corona fence', mammasurfboardstand: 'Surfboard stand', riccohericopter: 'Helicopter', riccogangway: 'Gangway',
  riccogrille: 'Grille', simihotel: 'Hotel goop stain', coral00: 'Coral', pile: 'Wooden pile', biabridge: 'Bianco bridge',
  biadoor: 'Bianco door', mapobjpachinkonail: 'Pachinko nail', bottle_large: 'Juice bottle', watergun_item: 'FLUDD', sandbombbaseshit: 'Swirl',
  sandeggrepair: 'Mended', koopajrsignm: 'Bowser Jr.\'s M', chipshine: 'Shine', star_sign: 'star', rulet00: '1', rulet01: '2', rulet02: '3', fence3x3: '3×3', bamboofence_revolve_outer: 'Bamboo', bamboorailfence: 'Bamboo',
};

// What the editor draws for objects the game doesn't show (invisible coins).
const STAND_IN = { invisible_coin: 'mapobj/coin.bmd' };

const FLOOR_NORMAL = 0.2;

// Ground the paint brush offers: a ground type (what Mario does on it) and a
// sound byte (his footsteps), as the game's collision code reads them.
const SURFACES = [
  { id: 'stone', label: 'Stone', detail: 'Ordinary ground with stone footsteps.', color: '#b9b2a4', type: 0x0000, sound: 0x00 },
  { id: 'grass', label: 'Grass', detail: 'Ordinary ground with grass footsteps.', color: '#62b85a', type: 0x0000, sound: 0x10 },
  { id: 'wood', label: 'Wood', detail: 'Ordinary ground with wooden footsteps.', color: '#b07a43', type: 0x0000, sound: 0x07 },
  { id: 'metal', label: 'Metal', detail: 'Ordinary ground with metal footsteps.', color: '#8ea1ad', type: 0x0000, sound: 0x0d },
  { id: 'sand', label: 'Sand', detail: 'Leaves footprints; Mario sinks in for a moment after a big fall.', color: '#ecd27c', type: 0x0701, sound: 0x05 },
  { id: 'snow', label: 'Snow', detail: 'Ordinary ground with soft, crunchy footsteps (sand\'s, without its footprints).', color: '#f2f6fb', type: 0x0000, sound: 0x05 },
  { id: 'snowslope', label: 'Snowy slopes', detail: 'Snow\'s soft footsteps; Mario slides down slopes steeper than 30 degrees, like a snowy hill.', color: '#e4eef8', type: 0x0002, sound: 0x05 },
  { id: 'wet', label: 'Wet ground', detail: 'Splashy footsteps and ripples, slippery on slopes.', color: '#43aecb', type: 0x0004, sound: 0x00 },
  { id: 'slippery', label: 'Slippery', detail: 'Mario always slides and can\'t grab ledges.', color: '#bfe8f7', type: 0x0001, sound: 0x02 },
  { id: 'ice', label: 'Ice', detail: 'Never slips on its own. With Christmas Additions, in a level with an object named Icy ground, Mario glides on it.', color: '#d9f3ff', type: 0x0003, sound: 0x02 },
  { id: 'slide', label: 'Slide', detail: 'Slides like the secret courses\' slides.', color: '#6aa9ff', type: 0x000c, sound: 0x02 },
  { id: 'bouncy', label: 'Bouncy', detail: 'Mario bounces up when he lands, with no fall damage.', color: '#ff86d0', type: 0x0007, sound: 0x1e },
  { id: 'soft', label: 'Soft landing', detail: 'No fall damage from any height.', color: '#b99cff', type: 0x000a, sound: 0x1e },
  { id: 'hurt', label: 'Hurts', detail: 'Hurts Mario when he touches it, like hot or electric floors.', color: '#f0573a', type: 0x000b, sound: 0x1d },
  { id: 'water', label: 'Water', detail: 'A water surface: Mario swims below it and FLUDD refills in it. Give the water a bed under it to swim down to.', color: '#2c7fd6', type: 0x0100, sound: 0x00 },
  { id: 'climb', label: 'Climbable fence', detail: 'Mario grabs it and climbs about on it, and hangs from it overhead, like the wire fences in Delfino Plaza.', color: '#7f8c96', type: 0x010A, sound: 0x0d },
  { id: 'deadly', label: 'Out of bounds', detail: 'Mario loses a life if he stays on it. The game takes the camera over it for being indoors and dims the picture round Mario in a circle: for pits under a level, use Death plane.', color: '#3b3f44', type: 0x0600, sound: 0x00 },
  { id: 'death-plane', label: 'Death plane', detail: 'Mario loses a life as he falls onto it, as at the bottom of the game\'s pits. The camera over it stays as it is.', color: '#1b1d20', type: 0x0800, sound: 0x00 },
  // walls too: the game's BG_TYPE_ONLY_MARIO_PHASES_THROUGH, a wall only Mario walks through
  { id: 'enemy-wall', label: 'Enemy wall', detail: 'Enemies, and anything else but Mario, are kept out by it, walls and all; Mario walks through it. Make it invisible round a pit to keep enemies out of it.', color: '#d6d6d6', type: 0x0400, sound: 0x00, walls: true },
];

// Every ground type the stages use, for colouring the ground by type
// (camera and shadow flag bits left out).
const GROUND_TYPES = [
  { type: 0x0000, label: 'Ground', color: '#b9b2a4' }, { type: 0x0001, label: 'Slippery', color: '#bfe8f7' },
  { type: 0x0002, label: 'Slippery slopes', color: '#bfe8f7' }, { type: 0x0003, label: 'Never slips', color: '#a79a86' },
  { type: 0x0004, label: 'Wet ground', color: '#43aecb' }, { type: 0x0005, label: 'No wall jumps', color: '#a8a39a' },
  { type: 0x0006, label: 'No ledge grabs', color: '#a8a39a' }, { type: 0x0007, label: 'Bouncy', color: '#ff86d0' },
  { type: 0x0008, label: 'Jump pad', color: '#ff86d0' }, { type: 0x0009, label: 'Jump boost', color: '#ff86d0' },
  { type: 0x000a, label: 'Soft landing', color: '#b99cff' }, { type: 0x000b, label: 'Hurts', color: '#f0573a' },
  { type: 0x000c, label: 'Slide', color: '#6aa9ff' }, { type: 0x0100, label: 'Water', color: '#2c7fd6' },
  { type: 0x0101, label: 'Hurting water', color: '#f0573a' }, { type: 0x0102, label: 'Sea', color: '#2c7fd6' },
  { type: 0x0103, label: 'Hurting water', color: '#f0573a' }, { type: 0x0104, label: 'Pool', color: '#2c7fd6' },
  { type: 0x0106, label: 'Underground', color: '#7d6a55' }, { type: 0x0107, label: 'Ground-pound through', color: '#d9a35b' },
  { type: 0x0108, label: 'Super jump', color: '#ff86d0' }, { type: 0x010a, label: 'Climbing fence', color: '#7f8f55' },
  { type: 0x010b, label: 'Underwater floor', color: '#2d5f9e' }, { type: 0x0200, label: 'Warp', color: '#9b59d0' },
  { type: 0x0202, label: 'Map change', color: '#9b59d0' }, { type: 0x0400, label: 'Mario passes through', color: '#d6d6d6' },
  { type: 0x0401, label: 'Water passes through', color: '#d6d6d6' }, { type: 0x0600, label: 'Out of bounds', color: '#3b3f44' },
  { type: 0x0700, label: 'Sea floor', color: '#3c6f8f' }, { type: 0x0701, label: 'Sand', color: '#ecd27c' },
  { type: 0x0800, label: 'Death plane', color: '#1b1d20' },
];

// Types with a variant that the camera also bumps into (bit 0x8000); painted
// ground keeps that bit where the game has the variant.
const CAMERA_TYPES = [0x0000, 0x0001, 0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x0008, 0x0009, 0x000a, 0x000b, 0x000c, 0x0400, 0x0701];

// Flags and value for ground types that carry a per-triangle value, when the
// stage's own file has none to copy: bounce power x100, damage table, camera.
const SURFACE_DEFAULTS = { 0x0007: { flags: 1, value: 8000 }, 0x8007: { flags: 1, value: 8000 }, 0x000b: { flags: 1, value: 0 }, 0x800b: { flags: 1, value: 0 }, 0x0600: { flags: 1, value: 0 } };

// --- Disc access ---------------------------------------------------------------

class Library {
  constructor(rom) {
    this.rom = rom;
    const stat = fs.statSync(rom);
    this.stamp = `${stat.size}-${Math.round(stat.mtimeMs)}`;
    const disc = new Disc(rom);
    try {
      this.gameId = disc.gameId;
      this.sceneFiles = [...disc.files.keys()].filter(file => /^data\/scene\/[^/]+\.szs$/.test(file)).sort(compareScenes);
    } finally { disc.close(); }
    this.archives = new Map();
    this.trees = new Map();
    this.models = new Map();
  }

  // A scene archive's files (lower-case paths), kept for the next few reads.
  files(scene) {
    if (this.archives.has(scene)) {
      const files = this.archives.get(scene);
      this.archives.delete(scene);
      this.archives.set(scene, files);
      return files;
    }
    const files = archive.rarc(this.unpacked(archiveFile(scene)));
    this.archives.set(scene, files);
    while (this.archives.size > 6) this.archives.delete(this.archives.keys().next().value);
    return files;
  }

  read(file) {
    const disc = new Disc(this.rom);
    try { return disc.file(file); } finally { disc.close(); }
  }

  // A file from the disc as it is unpacked (Yaz0): a level's stages unpack the same archives again and again
  // (the stages they copy things from), so the last few are kept for a minute. Not to be changed: a copy for that.
  unpacked(file) {
    this.unpackedFiles ||= new Map();
    clearTimeout(this.unpackedTimer);
    this.unpackedTimer = setTimeout(() => this.unpackedFiles.clear(), 60000);
    this.unpackedTimer.unref?.();
    if (this.unpackedFiles.has(file)) { const data = this.unpackedFiles.get(file); this.unpackedFiles.delete(file); this.unpackedFiles.set(file, data); return data; }
    const data = archive.yaz0(this.read(file));
    this.unpackedFiles.set(file, data);
    while (this.unpackedFiles.size > 16) this.unpackedFiles.delete(this.unpackedFiles.keys().next().value);
    return data;
  }

  scenes() { return this.sceneFiles.map(file => file.slice('data/scene/'.length, -'.szs'.length)); }

  sceneTree(scene) {
    if (!this.trees.has(scene)) {
      const data = this.files(scene).get('map/scene.bin');
      if (!data) throw new Error(`${scene} has no scene file.`);
      this.trees.set(scene, sceneBin.parse(data));
      while (this.trees.size > 12) this.trees.delete(this.trees.keys().next().value);
    }
    return this.trees.get(scene);
  }

  // Character name -> model folder, from the game's shared scene file: each
  // manager names a character, whose ObjChara holds a folder like /scene/kinopio.
  charaFolders() {
    if (this.charas) return this.charas;
    this.charas = new Map();
    try {
      sceneBin.walk(sceneBin.parse(this.read('data/scenecmn.bin')), node => {
        if (node.children || (node.type !== 'ObjChara' && node.type !== 'SmplChara') || node.data.length < 2) return;
        const length = node.data.readUInt16BE(0);
        const folder = sceneBin.decodeName(node.data.subarray(2, 2 + length)).toLowerCase();
        if (folder.startsWith('/scene/')) this.charas.set(sceneBin.decodeName(node.nameBytes), folder.slice('/scene/'.length));
      });
    } catch (_) { /* a disc without it: characters fall back to folder names */ }
    return this.charas;
  }

  // What modelPath needs to know about a stage.
  context(scene) { return { files: this.files(scene), tree: this.sceneTree(scene), charas: this.charaFolders() }; }

  // A model as the editor draws it; refs are "scene|path inside its archive".
  archiveFiles(scene) {
    return scene === 'mario' ? archive.rarc(this.read('data/mario.szs')) : scene === 'common' ? archive.rarc(this.read('data/common.szs')) : this.files(scene);
  }

  // A file from the given stage, or the first stage that has it (shared
  // textures like the goop one, NPC parts from another stage's folder).
  findFile(file, scene) {
    const own = this.archiveFiles(scene).get(file);
    if (own) return own;
    // Which stage has each file, read once (a couple of seconds) the first time it's needed.
    if (!this.fileIndex) {
      this.fileIndex = new Map();
      for (const other of this.scenes()) {
        let files;
        try { files = this.archives.get(other) || archive.rarc(this.read(archiveFile(other))); } catch (_) { continue; }
        for (const path of files.keys()) if (!this.fileIndex.has(path)) this.fileIndex.set(path, other);
      }
    }
    const where = this.fileIndex.get(file);
    return where ? this.files(where).get(file) : null;
  }

  // A model file read once and kept while its stage is.
  parsed(scene, file) {
    const key = `${scene}|${file}`;
    this.parsedModels ||= new Map();
    if (!this.parsedModels.has(key)) {
      const data = this.files(scene).get(file);
      if (!data) throw new Error(`The disc has no ${file} in ${scene}.`);
      this.parsedModels.set(key, j3d.parseBmd(data));
      while (this.parsedModels.size > 8) this.parsedModels.delete(this.parsedModels.keys().next().value);
    }
    return this.parsedModels.get(key);
  }

  // A baked model made some other way (palette textures, copied pieces), kept like the rest.
  cached(ref, make) {
    if (this.models.has(ref)) return this.models.get(ref);
    const baked = make();
    baked.bytes = bakedBytes(baked);
    this.remember(ref, baked);
    return baked;
  }
  remember(ref, baked) {
    this.models.set(ref, baked);
    // Stage models run to tens of megabytes: keep the latest ones, up to a budget.
    let total = 0;
    for (const entry of this.models.values()) total += entry.bytes;
    for (const [key, entry] of this.models) {
      if (total <= MODEL_BUDGET || key === ref) break;
      this.models.delete(key);
      total -= entry.bytes;
    }
  }

  model(ref) {
    const made = stage.stageModel(this, ref);
    if (made) return made;
    if (this.models.has(ref)) return this.models.get(ref);
    const [scene, file, extra] = splitRef(ref);
    const files = this.archiveFiles(scene);
    const data = files.get(file);
    if (!data) throw new Error(`The disc has no ${file} in ${scene}.`);
    const model = j3d.parseBmd(data);
    tagTextures(model, scene, file);
    swapTextures(this, model, scene, file.split('/')[0]);
    materialTableFor(this, model, scene, file);
    // Mario's goop shows where a mask beats konst colour 0's alpha, like NPCs'; his is clean too (TMario's draw).
    if (ref === marioRef()) cleanNpc(model);
    // Spray-to-reveal pictures take their colour from their scene entry (TWaterHitPictureHideObj::load).
    if (extra?.startsWith('tint:')) {
      const rgb = extra.slice(5).split(',').map(Number);
      for (const material of model.materials) material.tevColors[0] = [...rgb, 255];
    }
    RUNTIME_LOOKS[file]?.(this, model);
    const npc = extra?.startsWith('npc:') ? parseNpcLook(extra) : null;
    if (npc) {
      paintNpc(model, DATA.npcs[npc.index]?.colors || [], [npc.body[0], npc.body[1]]);
      cleanNpc(model);
    }
    // Mario stands as he idles, without the Shine shirt he only gets later;
    // other characters as they wait in the game, not in their modelling pose.
    const options = ref === marioRef() && files.has(MARIO_IDLE) ? { pose: firstFrame(j3d.parseBck(files.get(MARIO_IDLE)), model), skipShapes: new Set([MARIO_ALOHA_SHAPE]) }
      : { pose: waitPose(this, model, scene, file) };
    const baked = JOINT_OBJECTS[file] ? jointObjects(this, model, scene, file) : levelModel.bake(model, options);
    if (npc) addNpcParts(this, baked, model, scene, file, npc, options.pose);
    RUNTIME_SHAPES[file]?.(baked);
    // Gelato's leaning mirrors reflect the scene through their top (TLeanMirror::load's
    // "<name>Top.bmd", a TMirrorModelObj): its surface, for the editor to draw as a mirror.
    const top = /^mapobj\/mirror[lms]\.bmd$/.test(file) && files.get(file.replace('.bmd', 'top.bmd'));
    // It lies just under the mirror's tiled top; drawn a little above it here, so it shows.
    if (top) {
      const highest = baked.meshes.reduce((y, mesh) => { for (let i = 1; i < mesh.position.length; i += 3) y = Math.max(y, mesh.position[i]); return y; }, -Infinity);
      baked.mirrors = levelModel.bake(j3d.parseBmd(top)).meshes.map(mesh => {
        const position = Float32Array.from(mesh.position);
        let lowest = Infinity;
        for (let i = 1; i < position.length; i += 3) lowest = Math.min(lowest, position[i]);
        for (let i = 1; i < position.length; i += 3) position[i] += highest + 2 - lowest;
        return { position, index: mesh.index };
      });
    }
    baked.bytes = bakedBytes(baked);
    this.remember(ref, baked);
    return baked;
  }

  // Lets go of everything cached; the editor reads it again when it reopens.
  release() { this.archives.clear(); this.trees.clear(); this.models.clear(); this.parsedModels?.clear(); this.fileIndex = null; this.paletteCache = null; }

  // A short fingerprint of a stage as this disc has it, so a level made on
  // another disc (or another version of the game) isn't applied to this one.
  stageStamp(scene) {
    const files = this.files(scene);
    const hash = require('node:crypto').createHash('sha1');
    for (const file of ['map/scene.bin', 'map/map.col']) hash.update(files.get(file) || Buffer.alloc(0));
    return hash.digest('hex').slice(0, 16);
  }
}

const MODEL_BUDGET = 192 << 20;
function bakedBytes(baked) {
  let bytes = 0;
  for (const mesh of baked.meshes) for (const array of [mesh.position, mesh.normal, mesh.uv, mesh.color, mesh.index]) bytes += array?.byteLength || 0;
  for (const texture of baked.textures) bytes += texture?.rgba.byteLength || 0;
  return bytes;
}

const archiveFile = scene => `data/scene/${scene}.szs`;
// Model refs: "scene|path in its archive", with "|npc:…" for an NPC's own look.
const splitRef = ref => String(ref).split('|');
const makeRef = (scene, file, extra = '') => extra ? `${scene}|${file}|${extra}` : `${scene}|${file}`;

// --- How the game dresses models at runtime ------------------------------------

// Placeholder textures the game swaps for real ones as it loads models: the
// goop texture on characters that can be gooped, Piantas' straw skirts and the
// jellyfish. A placeholder named "…_dummy" otherwise takes the model's texture
// of the same name without it (Peach's parts, FLUDD).
// Some only for the models whose code swaps them (the goop generators, the
// goop piranha plant, the goop slugs and Kukku), by their folder.
const GOOP = 'map/pollution/h_ma_rak.bti';
const TEXTURE_SWAPS = {
  h_ma_rak_dummy: { file: GOOP }, q_kepper_dummy_128ia4: { file: GOOP, folders: ['gatekeeper'] },
  q_gene_dummy_i4: { file: GOOP, folders: ['clauncher', 'hamukuril'] }, k_name_dummy: { file: GOOP, folders: ['namekuri', 'tori'] },
  i_mom_mino_dummyi4: { file: 'montemcommon/i_mom_mino_rgba.bti' }, i_mow_mino_dummyi4: { file: 'montewcommon/i_mow_mino_rgba.bti' },
  j_jellyfish_dummy: { file: 'marejellyfish/j_kurage.bti' },
};
// The model file each of a stage's own textures is in, so players can give
// the stage's copy another picture (retextures, applied when the stage is
// exported). Textures the game swaps in, or a material table brings, aren't
// tagged: they aren't the file's own. Nor are the shared ones (mario, common).
function tagTextures(model, scene, file) {
  if (!file || scene === 'mario' || scene === 'common') return;
  for (const texture of model.textures) if (texture && !/_dummy/i.test(texture.name)) texture.file = file;
}

// The textures a placed thing shows that players can retexture: { key: "file|name", file, name, width, height, image }.
function retexturable(library, ref) {
  const baked = library.model(ref), seen = new Set(), out = [];
  for (const texture of baked.textures || []) {
    if (!texture?.file) continue;
    const key = `${texture.file}|${texture.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, file: texture.file, name: texture.name, width: texture.width, height: texture.height, rgba: texture.rgba });
  }
  return out;
}

// Retextures into a stage archive's model files: each file once, every slot with that texture's name.
function applyRetextures(tree, retextures) {
  const byFile = new Map();
  for (const [key, texture] of Object.entries(retextures || {})) {
    const [file, name] = key.split('|');
    if (!byFile.has(file)) byFile.set(file, {});
    const image = stage.retextureImage(texture);
    // Smooth see-through edges keep their alpha (RGBA8); others pack small (CMPR, which keeps cut-outs).
    const soft = image.rgba.some((v, i) => i % 4 === 3 && v > 16 && v < 239);
    byFile.get(file)[name] = { format: soft ? 6 : 14, ...image };
  }
  let changed = 0;
  for (const [file, replacements] of byFile) {
    const found = archive.treeFile(tree, file);
    if (!found) continue;
    const data = Buffer.from(found.file.data);
    if (data.toString('ascii', 0, 4) !== 'J3D2') continue;
    archive.treePut(tree, originalPath(tree, file.toLowerCase()), write.assemble(data, { TEX1: write.tex1(write.sectionOf(data, 'TEX1'), replacements) }));
    changed++;
  }
  return changed;
}

function swapTextures(library, model, scene, folder, donor = null) {
  model.textures.forEach((texture, i) => {
    const name = texture.name.toLowerCase(), swap = TEXTURE_SWAPS[name];
    const file = swap && (!swap.folders || swap.folders.some(f => folder.startsWith(f))) ? swap.file : null;
    if (swap) {
      if (!file) return;
      const data = library.findFile(file, scene);
      if (data) model.textures[i] = { ...j3d.decodeBti(data, 0), name: texture.name };
      return;
    }
    if (!name.endsWith('_dummy')) return;
    const real = [...model.textures, ...(donor?.textures || [])].find(t => t.name.toLowerCase() === name.slice(0, -'_dummy'.length));
    if (real) model.textures[i] = { ...real, name: texture.name };
  });
}

// A character's waiting pose: the first frame of its own "wait" animation
// (the plain one, not its start, end, fall or gooped variants), from its
// folder or its family's shared one, where it fits the model's joints.
const WAIT_SKIP = /fall|yogore|anger|fear|start|end|turn|towait|close|arrow|osen|ororo|nwait|_[bc]\.bck$/;
const FAMILY_WAITS = { montem: 'montemcommon/mom_wait.bck', montew: 'montewcommon/mow_wait.bck' };
function waitPose(library, model, scene, file) {
  const folder = file.split('/')[0];
  if (folder === 'mapobj' || folder === 'map' || !model.joints.length) return null;
  const files = library.archiveFiles(scene);
  const own = [...files.keys()].filter(k => k.startsWith(`${folder}/`) && k.endsWith('.bck') && /wait/.test(k.split('/').pop()) && !WAIT_SKIP.test(k.split('/').pop()))
    .sort((a, b) => a.length - b.length);
  const family = Object.entries(FAMILY_WAITS).find(([prefix]) => folder.startsWith(prefix))?.[1];
  for (const name of [...own, ...(family ? [family] : [])]) {
    const data = files.get(name) || library.findFile(name, scene);
    if (!data) continue;
    try {
      const animation = j3d.parseBck(data);
      // The root stays where the model has it: some animations turn or move
      // the whole character, which the game's own placement undoes.
      if (animation.joints.length === model.joints.length) return firstFrame(animation, model).map((joint, j) => j === 0 ? null : joint);
    } catch (_) { /* not one this reader understands */ }
  }
  return null;
}

// Models that are only a skeleton: the game puts an object on each joint by
// its name (TJointCoin, TSandBird) and doesn't draw the model itself.
const COIN_JOINTS = [['redcoin', 'mapobj/coin_red.bmd'], ['bluecoin', 'mapobj/coin_blue.bmd'], ['coin', 'mapobj/coin.bmd'], ['dust', null]];
const JOINT_OBJECTS = {
  'mapobj/coinfish.bmd': COIN_JOINTS,
  'mapobj/sandbird.bmd': [...COIN_JOINTS, ['none', null], ['', 'mapobj/sandbirdblock.bmd']],
};
function jointObjects(library, model, scene, file) {
  const animation = library.archiveFiles(scene).get(file.replace(/\.bmd$/, '.bck'));
  const world = levelModel.jointWorld(model, animation ? firstFrame(j3d.parseBck(animation), model) : null);
  const baked = { meshes: [], textures: [], bounds: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] } };
  // The last joint is the root's end; TJointCoin::loadAfter stops before it.
  for (let j = 0; j < model.joints.length - 1; j++) {
    const name = model.joints[j].name.toLowerCase();
    const rule = JOINT_OBJECTS[file].find(([part]) => name.includes(part));
    if (!rule?.[1]) continue;
    levelModel.merge(baked, copyBaked(library.model(makeRef(scene, rule[1]))), world[j]);
  }
  if (!baked.meshes.length) baked.bounds = { min: [0, 0, 0], max: [0, 0, 0] };
  return baked;
}
// A baked model's own copy, to move into another (merge changes what it's given).
function copyBaked(baked) {
  return {
    textures: [...baked.textures], bounds: { min: [...baked.bounds.min], max: [...baked.bounds.max] },
    meshes: baked.meshes.map(mesh => ({
      ...mesh, position: Float32Array.from(mesh.position), normal: Float32Array.from(mesh.normal),
      tev: mesh.tev && { ...mesh.tev, stages: mesh.tev.stages.map(stage => ({ ...stage })) },
    })),
  };
}

// Models the game draws its own way rather than with their materials.
// Phantamanta (TBossMantaManager::drawMantaShadow): its shape is drawn into
// the alpha buffer, then filled with one colour from its parameters, added
// over half of what's behind it.
const RUNTIME_LOOKS = {
  'manta/manta.bmd': (library, model) => {
    const color = mantaColor(library);
    model.materials = model.materials.map(material => ({
      ...material, cull: 0, blend: { type: 1, src: 1, dst: 5 }, kColors: [color, ...material.kColors.slice(1)],
      alphaTest: { comp0: 7, ref0: 0, op: 0, comp1: 7, ref1: 0 }, textures: material.textures.map(() => -1),
      stages: [{ colorIn: [15, 15, 15, 14], colorOp: 0, colorBias: 0, colorScale: 0, colorClamp: true, colorReg: 0, alphaIn: [7, 7, 7, 6], alphaOp: 0, alphaBias: 0,
        alphaScale: 0, alphaClamp: true, alphaReg: 0, texCoord: 0xff, texMap: 0xff, channel: 0xff, kColorSel: 0x0c, kAlphaSel: 0x1c }],
    }));
  },
};
// And drawn as something else than their model's shape. Phantamanta's model
// is a shadow volume, an upright prism of its outline: the game colours where
// it cuts through the ground and water, so it shows as a flat silhouette
// there. Here, the prism's top, laid on the ground.
const RUNTIME_SHAPES = {
  'manta/manta.bmd': baked => {
    for (const mesh of baked.meshes) {
      const kept = [];
      for (let f = 0; f < mesh.index.length; f += 3) {
        const [a, b, c] = [mesh.index[f], mesh.index[f + 1], mesh.index[f + 2]].map(v => [0, 1, 2].map(k => mesh.position[v * 3 + k]));
        const e1 = [0, 1, 2].map(k => b[k] - a[k]), e2 = [0, 1, 2].map(k => c[k] - a[k]);
        const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        if (n[1] > 0.5 * Math.hypot(...n)) kept.push(mesh.index[f], mesh.index[f + 1], mesh.index[f + 2]);
      }
      mesh.index = Uint32Array.from(kept);
      for (let i = 1; i < mesh.position.length; i += 3) mesh.position[i] = 5;
      for (let i = 0; i < mesh.normal.length; i += 3) { mesh.normal[i] = 0; mesh.normal[i + 1] = 1; mesh.normal[i + 2] = 0; }
    }
    baked.bounds.min[1] = baked.bounds.max[1] = 5;
  },
};

// Phantamanta's colour from the game's parameters (params.szs, enemy/bossmanta.prm).
function mantaColor(library) {
  const color = [196, 128, 95, 128];
  try {
    const file = archive.rarc(library.read('data/params.szs')).get('enemy/bossmanta.prm');
    for (let at = 4, n = file.readUInt32BE(0), i = 0; i < n; i++) {
      const length = file.readUInt16BE(at + 2), name = file.toString('latin1', at + 4, at + 4 + length), size = file.readUInt32BE(at + 4 + length);
      const slot = ['mSLMantaRed', 'mSLMantaGreen', 'mSLMantaBlue', 'mSLMantaAlpha'].indexOf(name);
      if (slot >= 0 && size === 4) color[slot] = file.readInt32BE(at + 8 + length) & 0xff;
      at += 8 + length + size;
    }
  } catch (_) { /* the game's defaults then */ }
  return color;
}

// NPCs, by the game's NPC init index (SMSGetNpcInitData).
const NPC_TYPES = ['NPCMonteM', 'NPCMonteMA', 'NPCMonteMB', 'NPCMonteMC', 'NPCMonteMD', 'NPCMonteME', 'NPCMonteMF', 'NPCMonteMG', 'NPCMonteMH',
  'NPCMonteW', 'NPCMonteWA', 'NPCMonteWB', 'NPCMonteWC', 'NPCMareM', 'NPCMareMA', 'NPCMareMB', 'NPCMareMC', 'NPCMareMD',
  'NPCMareW', 'NPCMareWA', 'NPCMareWB', 'NPCKinopio', 'NPCKinojii', 'NPCPeach', 'NPCRaccoonDog', 'NPCSunflowerL', 'NPCSunflowerS', 'NPCDummy', 'NPCBoard'];
// Where a family's shared parts live (TMonteMBase… keepers), before the NPC's own folder.
const NPC_PART_FOLDERS = { NPCMonteM: 'montemcommon', NPCMonteW: 'montewcommon', NPCMareM: 'marem', NPCMareW: 'marew' };

// An NPC's look from its scene entry (TBaseNPC::load): after the manager and
// path names, colour indexes for body and clothes, for parts, and which parts it wears.
function npcLook(node, described) {
  const index = NPC_TYPES.indexOf(node.type);
  if (index < 0 || node.type === 'NPCDummy' || node.type === 'NPCBoard') return null;
  const at = actorNamesEnd(node.data, 3);
  if (at < 0 || at + 28 > node.data.length) return null;
  const int = k => node.data.readInt32BE(at + k * 4);
  let mask = Math.max(0, int(6));
  if (node.type === 'NPCPeach') mask |= 6 | (mask & 0x10 ? 0x60 : 0);
  return `npc:${index}:${int(0)},${int(1)}:${int(3)},${int(4)},${int(5)}:${mask}`;
}
function parseNpcLook(extra) {
  const [, index, body, parts, mask] = extra.split(':');
  return { index: Number(index), body: body.split(',').map(Number), parts: parts.split(',').map(Number), mask: Number(mask) };
}

// What a placed object's scene entry changes about its look: an NPC's
// colours and parts, a spray-to-reveal picture's colour (its last three numbers).
const TINTED = new Set(['WaterHitPictureHideObj', 'HideObjPictureTwin']);
function lookOf(node, described) {
  if (TINTED.has(node.type) && node.data.length >= 12) {
    const n = node.data.length, rgb = [12, 8, 4].map(k => node.data.readInt32BE(n - k) & 0xff);
    return `tint:${rgb.join(',')}`;
  }
  return npcLook(node, described);
}

// The game's colour changes (SMS_InitChangeNpcColor): mode 0 sets material
// colour 0, mode 1 TEV register 0, mode 2 registers 1 and 2; each picks the
// entry its colour index says.
function paintNpc(model, changes, indexes) {
  changes.forEach((list, slot) => {
    const at = indexes[slot];
    for (const change of list || []) {
      const material = model.materials.find(m => m.name === change.material);
      if (!material || !(at >= 0)) continue;
      const pick = buffer => buffer && buffer[Math.min(at, buffer.length - 1)];
      if (change.mode === 0 && pick(change.buf0)) material.matColor[0] = [...pick(change.buf0).slice(0, 3), 255];
      if (change.mode === 1 && pick(change.buf0)) material.tevColors[0] = [...pick(change.buf0)];
      if (change.mode === 2) {
        if (pick(change.buf0)) material.tevColors[1] = [...pick(change.buf0)];
        if (pick(change.buf1)) material.tevColors[2] = [...pick(change.buf1)];
      }
    }
  });
}

// The parts an NPC wears (hats, shells, glasses, Peach's hair), each painted
// and put on its joint (TNpcParts).
function addNpcParts(library, baked, body, scene, bodyFile, npc, pose = null) {
  const info = DATA.npcs[npc.index];
  if (!info) return;
  const type = NPC_TYPES[npc.index];
  const common = Object.entries(NPC_PART_FOLDERS).find(([prefix]) => type.startsWith(prefix))?.[1];
  const folders = [common, bodyFile.split('/')[0]].filter(Boolean);
  const joints = levelModel.jointWorld(body, pose);
  let bmt;
  info.parts.forEach((part, bit) => {
    if (!part || !part.bmd || !(npc.mask & (1 << bit))) return;
    const data = folders.map(folder => library.findFile(`${folder}/${part.bmd.toLowerCase()}`, scene)).find(Boolean);
    if (!data) return;
    const model = j3d.parseBmd(data);
    tagTextures(model, scene, folders.map(folder => `${folder}/${part.bmd.toLowerCase()}`).find(f => library.findFile(f, scene) === data));
    if (part.bmt) {
      bmt ??= (() => { const table = library.findFile('marecommon/mare.bmt', scene); return table ? j3d.parseBmt(table) : null; })();
      if (bmt) useMaterialTable(model, bmt);
    }
    swapTextures(library, model, scene, folders[0], body);
    paintNpc(model, [part.colors], [npc.parts[part.slot]]);
    cleanNpc(model);
    const joint = part.joint === '__ROOT_JOINT__' ? -1 : body.joints.findIndex(j => j.name === part.joint);
    const matrix = joint >= 0 ? joints[joint] : levelModel.compose([1, 1, 1], [0, 0, 0], [0, 0, 0]);
    levelModel.merge(baked, levelModel.bake(model), matrix);
  });
}

// NPCs that aren't gooped: konst colour 0 white with alpha 0 on every
// material but the eyes, as TBaseNPC sets it for a clean NPC (NpcInitPrg.cpp).
function cleanNpc(model) {
  for (const material of model.materials) if (!/eye/i.test(material.name)) material.kColors[0] = [255, 255, 255, 0];
}

// A material table over a model (J3DModelData::setMaterialTable): its
// texture list replaces the model's, slot for slot, and unless only textures
// are wanted, its materials replace the model's ones of the same name.
// `unify` then gives every material the first one's texture (SMS_UnifyMaterial).
function useMaterialTable(model, table, { textures = false, unify = false } = {}) {
  if (table.textures.length) {
    const list = [...model.textures];
    table.textures.forEach((texture, i) => { list[i] = texture; });
    model.textures = list;
  }
  if (!textures) model.materials = model.materials.map(material => table.materials.find(m => m.name === material.name) || material);
  // SMS_UnifyMaterial: every material takes the first one's texture in slot
  // 0, keeping its own colour combiner. (Where the first has none, the game
  // draws with whatever texture was loaded last; the material's own stays here.)
  const shared = model.materials[0]?.textures[0];
  if (unify && shared >= 0) model.materials = model.materials.map(material => ({ ...material, textures: [shared, ...material.textures.slice(1)] }));
}

// Map objects the game dresses from a shared material table, by their type
// (TMapObjBase::initModelData): wooden crates, barrels, Bianco Hills' and the
// sand sculptures' pieces, mirrors, nozzle items and more.
const MATERIAL_TABLES = {
  0x40000048: ['flower', 'unify'], 0x4000001c: ['kibako', 'unify'], 0x4000005a: ['barrel', 'unify'], 0x400000ba: ['riccoship', 'unify'],
  0x400000a8: ['bianco', 'unify'], 0x40000096: ['bianco', 'unify'], 0x4000009a: ['bianco', 'unify'], 0x4000009b: ['bianco', 'unify'],
  0x4000009e: ['bianco', 'unify'], 0x4000009f: ['bianco', 'unify'], 0x400000a1: ['bianco', 'unify'], 0x400000a2: ['bianco', 'unify'],
  0x400000a3: ['bianco', 'unify'], 0x400000a0: ['bianco'], 0x4000009c: ['leafboat', 'unify'], 0x400000a5: ['leafboat'],
  0x400000cb: ['sandbombbase', 'unify'], 0x400000cd: ['sandbombbase', 'unify'], 0x400000ce: ['sandbombbase', 'unify'], 0x400000d3: ['sandbombbase', 'textures'],
  0x400000cf: ['mirror', 'unify'], 0x20000026: ['nozzleitem', 'unify'], 0x2000002a: ['nozzleitem', 'unify'], 0x2000001f: ['nozzleitem', 'unify'],
  0x20000022: ['nozzleitem', 'unify'], 0x20000068: ['nozzlebox', 'textures'], 0x400002c2: ['brickblock'], 0x400002c3: ['watermelonblock'],
  0x4000001b: ['arrowboard', 'unify'],
};
// And characters whose own code loads one (TElecNokonokoManager, THanaSamboManager).
const MODEL_TABLES = { 'dennoko/dennoko_model1.bmd': 'dennoko/dennoko_model1.bmt', 'samboflower/flower.bmd': 'samboflower/flower_orange.bmt' };
let modelTypes = null;
function materialTableFor(library, model, scene, file) {
  if (MODEL_TABLES[file]) {
    const data = library.findFile(MODEL_TABLES[file], scene);
    if (data) useMaterialTable(model, j3d.parseBmt(data));
    return;
  }
  if (!modelTypes) {
    modelTypes = new Map();
    for (const entry of Object.values(DATA.mapobj)) for (const m of entry.m || []) if (entry.t && !modelTypes.has(m)) modelTypes.set(m, entry.t);
  }
  const rule = MATERIAL_TABLES[modelTypes.get(file)];
  if (!rule) return;
  const data = library.findFile(`mapobj/${rule[0]}.bmt`, scene);
  if (data) useMaterialTable(model, j3d.parseBmt(data), { unify: rule[1] === 'unify', textures: rule[1] === 'textures' });
}

// Stages in a sensible order: by world, then numbered stages in number order.
function compareScenes(a, b) {
  const key = file => file.replace(/(\d+)/g, digits => digits.padStart(4, '0'));
  return key(a).localeCompare(key(b));
}

function worldOf(scene) { return WORLDS.find(world => world.match.test(scene)) || OTHER_WORLD; }

function sceneLabel(scene) {
  const world = worldOf(scene);
  if (world === OTHER_WORLD) return scene;
  const boss = /boss/.test(scene), extra = scene.match(/_ex(\d+)$/), number = scene.match(/(\d+)$/);
  if (boss) return `${world.name} · Boss${number ? ` ${Number(number[1]) + 1}` : ''}`;
  if (extra) return `${world.name} · Secret ${Number(extra[1]) + 1}`;
  if (/undersea/.test(scene)) return `${world.name} · Undersea`;
  if (/beach/.test(scene)) return `${world.name} · Beach${number ? ` ${Number(number[1]) + 1}` : ''}`;
  return number ? `${world.name} · ${Number(number[1]) + 1}` : world.name;
}

// --- Objects -------------------------------------------------------------------

function classOf(type) {
  const entry = DATA.classes[type];
  return entry ? { category: entry[0], kind: entry[1], family: entry[2] } : { category: '', kind: '', family: '' };
}

function readTransform(data) {
  if (data.length < 36) return null;
  const f = i => data.readFloatBE(i * 4);
  const values = Array.from({ length: 9 }, (_, i) => f(i));
  if (!values.every(Number.isFinite)) return null;
  return { position: values.slice(0, 3), rotation: values.slice(3, 6), scale: values.slice(6, 9) };
}

function writeTransform(data, transform) {
  const values = [...transform.position, ...transform.rotation, ...transform.scale];
  values.forEach((value, i) => data.writeFloatBE(value, i * 4));
}

// An actor's strings after its transform: TActor's character name and light
// map (s32 count, then u32 + string each), then the class's own strings.
function actorNames(data) {
  const read = at => {
    if (at + 2 > data.length) return null;
    const length = data.readUInt16BE(at);
    return at + 2 + length <= data.length ? { text: sceneBin.decodeName(data.subarray(at + 2, at + 2 + length)), next: at + 2 + length } : null;
  };
  const character = read(36);
  if (!character) return [];
  let at = character.next;
  if (at + 4 > data.length) return [character.text];
  const lights = data.readInt32BE(at);
  at += 4;
  for (let i = 0; i < lights && i < 64; i++) { const light = read(at + 4); if (!light) return [character.text]; at = light.next; }
  const names = [character.text];
  // Then the class's strings, as long as they keep coming.
  for (let next = read(at); next && next.text && names.length < 6 && !/[\x00-\x1f]/.test(next.text); next = read(at)) {
    names.push(next.text);
    at = next.next;
  }
  return names;
}

// Where an actor's data continues after its character name, light map and
// `strings` more strings; -1 if it doesn't hold that much.
function actorNamesEnd(data, strings) {
  let at = 36;
  const skip = () => { if (at + 2 > data.length) return false; at += 2 + data.readUInt16BE(at); return at <= data.length; };
  if (!skip() || at + 4 > data.length) return -1;
  const lights = data.readInt32BE(at);
  at += 4;
  for (let i = 0; i < lights; i++) { at += 4; if (!skip()) return -1; }
  for (let i = 1; i < strings; i++) if (!skip()) return -1;
  return at;
}

// What an object is: its model key (map objects), manager (NPCs, enemies) or nothing.
function describe(node) {
  const info = classOf(node.type);
  const names = info.kind === 'actor' ? actorNames(node.data) : [];
  let variant = '';
  if ((info.family === 'mapobj' || info.family === 'static') && names[1]) variant = names[1];
  if (node.type === 'NozzleBox' && names[2]) variant = names[2];
  return { type: node.type, info, variant, names };
}

// The manager an actor belongs to: map objects name it in the game's table,
// characters store it as their first string.
function managerOf(described) {
  if (described.info.family === 'mapobj') return DATA.mapobj[described.variant.toLowerCase()]?.g || null;
  if (described.info.family === 'spine' || described.info.family === 'live') return described.names[1] || null;
  return null;
}

// Each manager's capacity sizes a fixed array in the game, so a stage with
// more actors than that would overrun it: raise any that are now too small.
function fitManagers(tree) {
  const counts = new Map();
  sceneBin.walk(tree, node => {
    if (node.children) return;
    const manager = managerOf(describe(node));
    if (manager) counts.set(manager, (counts.get(manager) || 0) + 1);
  });
  const raised = [];
  sceneBin.walk(tree, node => {
    if (node.children || classOf(node.type).family !== 'manager' || node.data.length < 2) return;
    const at = 2 + node.data.readUInt16BE(0);
    if (at + 4 > node.data.length) return;
    const name = sceneBin.decodeName(node.nameBytes), capacity = node.data.readInt32BE(at), needed = counts.get(name) || 0;
    if (needed > capacity) { node.data.writeInt32BE(needed, at); raised.push({ name, from: capacity, to: needed }); }
  });
  return raised;
}

// Stage pieces that only draw reflections and heat haze: nothing to place.
const HELPERS = /^(reflect|seaindirect|indirect)/i;
// Things not to offer: a stage's own water and goop sheets (drawn over its
// whole sea or river), heat shimmer, and the developers' test stage.
const STAGE_SHEETS = /pollution|river/i;
const UNLISTED_TYPES = new Set(['Shimmer']);
const UNLISTED_SCENES = new Set(['test11']);
const MARKER_WHEN_EMPTY = new Set(['buildings', 'bosses', 'npcs', 'enemies', 'interactive', 'decorations', 'nature', 'vehicles']);

function categoryOf(type, variant, info) {
  const text = `${type} ${variant}`;
  if (type === 'MapStaticObj' && (HELPERS.test(variant) || STAGE_SHEETS.test(variant))) return null;
  if (UNLISTED_TYPES.has(type)) return null;
  switch (info.category) {
    case 'npcs': return 'npcs';
    case 'bosses': return 'bosses';
    case 'enemies': return /^(Animal|Fishoid|Butterfly)/.test(type) ? 'nature' : 'enemies';
    case 'items/collectibles': return 'items';
    case 'triggers/areas/rails': return 'markers';
    case 'effects/water/goop': return /water|pool|wave|sea|spray|funsui|fountain|bath/i.test(text) ? 'water' : 'effects';
    case 'cameras/lights/system': return type === 'Mario' ? 'markers' : null;
    case 'map & geometry': return type === 'MapStaticObj' || type === 'MareEventBumpyWall' ? 'buildings' : null;
    case 'map objects': break;
    default: return null;
  }
  if (/^(Animal|Fishoid|Butterfly)/.test(type)) return 'nature';
  if (/boat|yacht|ship|ice_?car|coaster|ferris|merry|viking|cloud|rocket|cannon|lift|swing|crane|football|cork|buoy|ukisima|surfgeso/i.test(text)) return 'vehicles';
  if (/palm|tree|flower|grass|bush|banana|rootpak|leaf(?!boat)/i.test(text)) return 'nature';
  if (/sign|billboard|flag|weathercock|arrow|lamp(?!trap)|chair|bottle|container|smoke|bell|poster|picture|mirror|kamaboko|uirou|umaibou|shellcup|geta/i.test(text)) return 'decorations';
  if (/block|box|barrel|switch|door|gate|jump|hook|panel|manhole|nail|fence|roulette|rulet|slot|srot|closet|chest|cube|puncher|hideobj|log|egg|bomb|trap|melon|basket|cogwheel|turnbridge|donchou/i.test(text)) return 'interactive';
  return 'buildings';
}

// Types whose variant is the thing itself (a fruit, a nozzle), named from it.
const VARIANT_NAMED = {
  Fruit: v => v, ResetFruit: v => `${v} (comes back)`, CoverFruit: v => `${v} (covered)`,
  ItemNozzle: v => `${v} nozzle`, NozzleBox: v => `${v} nozzle box`,
  MapObjBase: v => v, MapObjGeneral: v => v, MapStaticObj: v => v, MapObjFloatOnSea: v => v, Item: v => v,
};

function labelOf(type, variant) {
  const base = LABELS[type] || humanize(type);
  if (!variant) return base;
  const known = VARIANT_LABELS[variant.toLowerCase()];
  if (known === null) return base;
  const nice = known || humanize(variant);
  if (VARIANT_NAMED[type]) return VARIANT_NAMED[type](nice);
  if (known) return `${base} (${known})`;
  // A variant that only repeats the type's name ("Blue coin", coin_blue) adds
  // nothing; one that does says only what's new ("Wood block cube": cube).
  const words = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ');
  const squash = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const baseWords = new Set([...words(base), ...words(humanize(type))]);
  const rest = words(nice).filter(word => !baseWords.has(word));
  if (!rest.length || rest.every(word => /^\d+$/.test(word)) && words(nice).length > rest.length && Number(rest.join('')) <= 1 || squash(nice) === squash(base)) return base;
  const plain = { l: 'large', m: 'medium', s: 'small', normalvariant: 'style', railvariant: 'style', rollvariant: 'style' };
  return `${base} (${rest.map(word => plain[word] || word).join(' ')})`;
}

function humanize(name) {
  const words = String(name).replace(/^NPC/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').trim().split(/\s+/);
  const text = words.map((word, i) => i === 0 ? word : word.toLowerCase()).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The model file in a scene's archive that draws an object, or null.
function modelPath(context, node, described) {
  const { files } = context;
  const { info, variant, names } = described;
  if (info.family === 'mapobj' || info.family === 'static') {
    const entry = (info.family === 'mapobj' ? DATA.mapobj : DATA.static)[variant.toLowerCase()];
    const models = entry ? [].concat(entry.m || []) : [];
    for (const model of models) if (files.has(model)) return model;
    for (const guess of [`mapobj/${variant.toLowerCase()}.bmd`, `map/map/${variant.toLowerCase()}.bmd`, STAND_IN[variant.toLowerCase()]])
      if (guess && files.has(guess)) return guess;
    return null;
  }
  if (info.family === 'spine' || info.family === 'live') return characterModel(context, node.type, names[1] || '');
  // Others that name a model the way map objects do (flags, for one).
  const named = names[1] && `mapobj/${names[1].toLowerCase()}.bmd`;
  return named && files.has(named) ? named : null;
}

// A character's manager (found by name in its stage) names its folder and
// body model: the game's model table for that manager, else the folder's default.bmd.
function managerNode(tree, name) {
  let found = null;
  sceneBin.walk(tree, node => { if (!found && !node.children && classOf(node.type).family === 'manager' && sceneBin.decodeName(node.nameBytes) === name) found = node; });
  return found;
}

// NPCs and enemies keep their models in a folder named after them (kinopio/,
// gesso/, …); the body model is the one called body, model or mdl, or the largest.
const CHARACTER_FOLDERS = {
  NPCKinopio: ['kinopio'], NPCKinojii: ['kinojii'], NPCPeach: ['peach'], NPCRaccoonDog: ['raccoondog'],
  NPCSunflowerL: ['sunflower'], NPCSunflowerS: ['sunflower'], NPCBoard: ['boardnpc'],
  HamuKuri: ['hamukuri'], HaneHamuKuri: ['hamukuri'], FireHamuKuri: ['hamukuri'], Gesso: ['gesso'], ElecNokonoko: ['elecnokonoko', 'nokonoko'],
  PoiHana: ['poihana'], PoiHanaRed: ['poihana'], SleepPoiHana: ['poihana'], StayPakkun: ['pakkun'], AnimalBird: ['bird'], AnimalMew: ['mew'],
  FishoidA: ['fish'], FishoidB: ['fish'], FishoidC: ['fish'], FishoidD: ['fish'], GateKeeper: ['gatekeeper'], OrangeSeal: ['seal'],
  FruitsBoat: ['fruitsboat'], FruitsBoatB: ['fruitsboatb'],
};
function characterModel(context, type, managerName) {
  const { files, tree, charas } = context;
  const manager = managerName && managerNode(tree, managerName);
  if (manager) {
    const known = DATA.managers[manager.type] || {};
    const chara = manager.data.length >= 2 ? sceneBin.decodeName(manager.data.subarray(2, 2 + manager.data.readUInt16BE(0))) : '';
    for (const folder of [known.f, charas.get(chara)].filter(Boolean))
      for (const file of [known.m && `${folder}/${known.m}`, `${folder}/default.bmd`].filter(Boolean))
        if (files.has(file)) return file;
  }
  const folders = CHARACTER_FOLDERS[type] || [type.replace(/^NPC/, '').toLowerCase()];
  for (const folder of folders) {
    const models = [...files.keys()].filter(file => file.startsWith(`${folder}/`) && file.endsWith('.bmd') && file.split('/').length === 2);
    if (!models.length) continue;
    const named = models.find(file => /body|model|mdl/.test(file));
    if (named) return named;
    return models.sort((a, b) => files.get(b).length - files.get(a).length)[0];
  }
  return null;
}

const COMMON_FOLDERS = { NPCMonteM: ['montemcommon'], NPCMonteW: ['montewcommon'], NPCMareM: ['marecommon', 'marem'], NPCMareW: ['marecommon', 'marew'],
  // Strollin' Stus and the Dango read their animations from /scene/hamukurianm (THamuKuriManager::createAnmData)
  HamuKuri: ['hamukurianm'], BossDangoHamuKuri: ['hamukurianm'] };

// Files a map object loads by a name of their own, not its model's: the Yoshi egg's balloon showing
// the fruit it wants (TEggYoshi::initMapObj, "eggYoshi_fukidashi" with its animations).
const MAPOBJ_EXTRA = { eggyoshi: ['mapobj/eggyoshi_fukidashi'], eggyoshievent: ['mapobj/eggyoshi_fukidashi'] };
// And by their type: a nozzle box (named for the nozzle in it) loads its box by name, "nozzlebox" with its
// see-through and broken models, its animation and its material table (TNozzleBox, TMapObjBase::initMActor);
// without them the stage stops as it loads.
// The surfing Bloopers share one model the manager loads by name, "surfgeso" with its animations (TMapObjManager,
// TSurfGesoObj::initMapObj); their table names no model of their own, so without these the stage stops as it loads.
const TYPE_EXTRA = { NozzleBox: ['mapobj/nozzlebox'], SurfGesoRed: ['mapobj/surfgeso'], SurfGesoYellow: ['mapobj/surfgeso'], SurfGesoGreen: ['mapobj/surfgeso'] };

// Files a placed object needs from the stage it came from: its model and
// everything named like it (animations, collision), or its whole folder.
function resourcesFor(files, modelFile, described) {
  const { info, variant } = described;
  if (!modelFile && !TYPE_EXTRA[described.type]) return [];
  const out = new Set();
  if (info.family === 'mapobj' || info.family === 'static') {
    const entry = (info.family === 'mapobj' ? DATA.mapobj : DATA.static)[variant.toLowerCase()] || {};
    for (const file of [].concat(entry.m || [], entry.c || [], entry.a || [], modelFile || [])) if (files.has(file)) out.add(file);
    // Files named after its model too: its animations, and parts' collision
    // the object loads by name (a tree's leaves, "palmnormalleaf01.col").
    const stems = [...out].map(file => file.replace(/\.[^./]+$/, '')).concat(MAPOBJ_EXTRA[variant.toLowerCase()] || [], TYPE_EXTRA[described.type] || []);
    for (const file of files.keys()) if (stems.some(stem => file.startsWith(stem))) out.add(file);
    // The material table its manager loads for its kind (MapObjManager's
    // loadMatTable): without it the game has none to put on it and stops.
    const table = MATERIAL_TABLES[entry.t];
    if (table && files.has(`mapobj/${table[0]}.bmt`)) out.add(`mapobj/${table[0]}.bmt`);
  } else {
    // Characters: their model folder, their family's shared parts (Piantas and
    // Nokis), and the parameter files characters read from map/params.
    const folders = [modelFile.split('/')[0], ...(Object.entries(COMMON_FOLDERS).find(([prefix]) => described.type?.startsWith(prefix))?.[1] || [])];
    for (const file of files.keys()) if (folders.some(folder => file.startsWith(`${folder}/`)) || file.startsWith('map/params/')) out.add(file);
  }
  return [...out].sort();
}

// --- Catalog -------------------------------------------------------------------

// Reads a stage at a time, letting the launcher get on with other work in between.
async function buildCatalog(library) {
  const items = new Map();
  for (const scene of library.scenes()) {
    await new Promise(resolve => setImmediate(resolve));
    if (UNLISTED_SCENES.has(scene)) continue;
    let tree, context;
    try { context = library.context(scene); tree = context.tree; }
    catch (_) { continue; }  // a stage without a scene file (Eclipse keeps some elsewhere)
    const world = worldOf(scene).id;
    sceneBin.walk(tree, (node, id) => {
      if (node.children) return;
      const described = describe(node);
      // A stage has one Mario: his start point can be moved, not placed again.
      if (described.info.kind !== 'actor' || node.type === 'Mario') return;
      const category = categoryOf(node.type, described.variant, described.info);
      if (!category) return;
      const transform = readTransform(node.data);
      if (!transform) return;
      const key = described.variant ? `${node.type}:${described.variant.toLowerCase()}` : node.type;
      let item = items.get(key);
      if (!item) {
        items.set(key, item = {
          key, type: node.type, variant: described.variant, label: labelOf(node.type, described.variant), category,
          worlds: new Set(), scenes: new Set(), count: 0, model: null, source: { scene, id }, scale: transform.scale.map(v => round(v, 3)),
        });
      }
      item.count++;
      item.worlds.add(world);
      item.scenes.add(scene);
      if (!item.model) {
        const file = modelPath(context, node, described);
        if (file) { item.model = makeRef(scene, file, lookOf(node, described)); item.source = { scene, id }; item.scale = transform.scale.map(v => round(v, 3)); }
      }
    });
  }
  // A type with a name players know and only one kind needs no variant in its
  // label ("Date palm", not "Date palm (Palm natume)"). Things without a model
  // of their own show as markers, so they're listed with them.
  const kinds = new Map();
  for (const item of items.values()) kinds.set(item.type, (kinds.get(item.type) || 0) + 1);
  for (const item of items.values()) {
    if (kinds.get(item.type) === 1 && LABELS[item.type] && item.variant && VARIANT_LABELS[item.variant.toLowerCase()] === undefined) item.label = LABELS[item.type];
    if (!item.model && MARKER_WHEN_EMPTY.has(item.category)) item.category = 'markers';
  }
  const worldNames = Object.fromEntries([...WORLDS, OTHER_WORLD].map(world => [world.id, world.name]));
  const categoryLabels = Object.fromEntries(CATEGORIES.map(c => [c.id, c.label]));
  const list = [...items.values()].map(item => {
    const worlds = [...item.worlds].sort((a, b) => worldOrder(a) - worldOrder(b));
    return {
      ...item, worlds, scenes: [...item.scenes].slice(0, 40),
      note: noteFor(item),
      search: [item.label, item.type, item.variant, categoryLabels[item.category], ...worlds.map(w => worldNames[w])].join(' ').toLowerCase(),
    };
  }).sort((a, b) => a.label.localeCompare(b.label));
  return { version: CATALOG_VERSION, categories: CATEGORIES, items: list };
}

const worldOrder = id => { const i = WORLDS.findIndex(w => w.id === id); return i < 0 ? WORLDS.length : i; };
const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

// Material tables the game loads in one world only (MapObjManager: bianco.bmt
// when the map is Bianco Hills), so their objects work only there.
const WORLD_TABLES = { bianco: { world: 'bianco', name: 'Bianco Hills' } };
function worldBound(item) {
  if (item.type !== 'MapObjBase' && item.type !== 'MapObjGeneral' && !item.variant) return null;
  const entry = DATA.mapobj[String(item.variant || '').toLowerCase()];
  const table = entry && MATERIAL_TABLES[entry.t];
  return table && WORLD_TABLES[table[0]] || null;
}

// Things that find another object of their stage by its name (or the one
// object of a type) as the stage loads, or when beaten, and crash the game
// when it isn't there: TKoopa::init reads the bathtub's position, and a boss
// hands out its stage's "シャイン（ボス用）" (TItemManager). Copying what's
// needed along, under the same name, does too. `stage` ones work only in
// their own map, whose pieces they move by number; `only` limits a need to
// stages it applies in (a cannon looks for Pinna Beach's sea gate there, and
// Gooper Blooper hands out a Shine only in Ricco Harbor).
const BOSS_SHINE = { what: 'the Shine a boss leaves when beaten', where: 'boss stages such as Bianco Hills · 5', names: ['シャイン（ボス用）'] };
const BOWSER = { what: 'Bowser and his bathtub', where: 'Corona Mountain', names: ['クッパマネージャー', 'バスタブ'] };
const count = (prefix, n) => [...Array(n).keys()].map(i => `${prefix} ${i}`);
const NEEDS = {
  Koopa: [{ what: 'the bathtub', where: 'Corona Mountain', names: ['バスタブ'] }],
  Bathtub: [{ what: 'Bowser', where: 'Corona Mountain', names: ['クッパ'] }],
  BathtubPeach: [{ what: 'the bathtub', where: 'Corona Mountain', names: ['バスタブ'] }],
  KoopaJr: [BOWSER, { what: 'the bathtub\'s Bullet Bills and submarine', where: 'Corona Mountain', names: ['バスタブキラーマネージャー', 'クッパジュニアサブマリンマネージャー'] }],
  KoopaJrSubmarine: [{ what: 'Bowser Jr.', where: 'Corona Mountain', types: ['KoopaJr'] }],
  LimitKoopaJr: [BOWSER],
  TinKoopa: [{ what: 'the roller coaster\'s Bullet Bills', where: 'Pinna Park', names: ['コースターキラーマネージャー'] }],
  BossTelesa: [{ what: 'the ten chili peppers and coins of its room', where: 'Delfino Hotel\'s boss stage', names: [...count('唐辛子', 10), ...count('コイン', 10)] }, BOSS_SHINE],
  BossMantaManager: [{ who: 'Phantamanta', what: 'Sirena Beach\'s fan palms', where: 'Sirena Beach', names: count('palmOugi', 7) }],
  MareCork: [{ what: 'its cannon', where: 'Noki Bay · 1', names: ['砲台'] }],
  Cannon: [{ what: 'the sea gate it opens', where: 'Pinna Park · Beach 2 to 5', names: ['efMareGate'], only: /^pinnabeach/, in: 'Pinna Beach' }],
  SandCastle: [{ what: 'the sand bomb and stage door', where: 'Gelato Beach · 1', names: ['砂の城爆発の芽', 'ステージ切替（砂の城）'] }],
  LeanMirror: [{ what: 'the sun stone', where: 'Gelato Beach', names: ['ShiningStone'] }],
  MirrorMapOperator: [{ what: 'Gelato Beach\'s mirrors', where: 'Gelato Beach', names: ['mirrorS', 'mirrorM', 'mirrorL', '鏡内地形'] }],
  WaterMelon: [{ what: 'the watermelon contest\'s Shine', where: 'Gelato Beach · 8', names: ['シャイン（お化けスイカ用）'] }],
  GoalWatermelon: [{ what: 'the watermelon contest\'s Shine', where: 'Gelato Beach · 8', names: ['シャイン（お化けスイカ用）'] }],
  riccoWatermill: [{ what: 'the submarine and its blue coin', where: 'Ricco Harbor · 1 and 9', names: ['submarine', '青コイン（潜水艦用）'] }],
  RiccoSwitchShine: [{ what: 'its two tank switches', where: 'Ricco Harbor', names: ['タンクスイッチＡ', 'タンクスイッチＢ'] }],
  BiaWatermillVertical: [{ what: 'the turning bridges', where: 'Bianco Hills', names: ['BiaTurnBridge 0', 'BiaTurnBridge 1'] }],
  HideObjInfo: [{ what: 'an object switch', where: 'Gelato Beach, Noki Bay and Pinna Park', types: ['MapObjSwitch'] }],
  MareEventBumpyWall: [{ where: 'Noki Bay', stage: /^mare\d$/ }],
  MareEventPoint: [{ where: 'Noki Bay', stage: /^mare\d$/ }],
  BossPakkun: [BOSS_SHINE], BossGesso: [{ ...BOSS_SHINE, only: /^ricco/, in: 'Ricco Harbor' }], BossEel: [BOSS_SHINE], BossWanwan: [BOSS_SHINE],
  FireWanwan: [BOSS_SHINE], Hanachan: [BOSS_SHINE], SleepBossHanachan: [BOSS_SHINE],
  AmiKing: [{ what: 'the Ferris wheel and its Shine', where: 'Pinna Park · 3', names: ['FerrisWheel', 'シャイン（観覧車シャイン用）'] }],
};

const needPhrase = need => `${need.only ? `in ${need.in}, ` : ''}it needs ${need.what}, found in ${need.where}`;
function needsNote(type) {
  // A character's manager comes along with it, needs and all.
  const needs = NEEDS[type] || NEEDS[`${type}Manager`];
  if (!needs) return '';
  const own = needs.find(need => need.stage);
  if (own) return `Only works in ${own.where}: it moves parts of that stage, and the game crashes anywhere else.`;
  return `${needs.map(needPhrase).join('; ').replace(/^./, c => c.toUpperCase())}. The game crashes without ${needs.length > 1 || needs[0].names?.length > 1 ? 'them' : 'it'}.`;
}

// The first thing in a level that would crash the game for want of another
// object, with what it needs, or null.
function missingNeed(tree, scene) {
  const names = new Set(), types = new Set(), needing = [];
  sceneBin.walk(tree, node => {
    names.add(sceneBin.decodeName(node.nameBytes));
    types.add(node.type);
    if (!node.children && NEEDS[node.type]) needing.push(node);
  });
  for (const node of needing) {
    const need = NEEDS[node.type].find(need => need.stage ? !need.stage.test(scene)
      : (!need.only || need.only.test(scene)) && ((need.names || []).some(name => !names.has(name)) || (need.types || []).some(type => !types.has(type))));
    if (need) return { node, need };
  }
  return null;
}

function noteFor(item) {
  const bound = worldBound(item);
  if (bound) return `Only works in ${bound.name} stages: the game loads its materials there only.`;
  const needs = needsNote(item.type);
  if (needs) return needs;
  if (item.category === 'npcs' || item.category === 'enemies' || item.category === 'bosses')
    return 'Characters bring their manager and model folder along when you export. Some also need events or paths only their own stage has.';
  if (item.category === 'markers') return 'Shown as a marker here; the game uses it for where things happen.';
  return '';
}

// --- Stages ----------------------------------------------------------------------

function loadLevel(library, scene) {
  if (!library.scenes().includes(scene)) throw new Error('That stage isn\'t on your disc.');
  const context = library.context(scene), { files, tree } = context;
  const objects = [];
  let start = null;
  sceneBin.walk(tree, (node, id) => {
    if (node.children) return;
    const described = describe(node);
    if (described.info.kind !== 'actor') return;
    const transform = readTransform(node.data);
    if (!transform) return;
    const category = categoryOf(node.type, described.variant, described.info);
    if (node.type === 'Mario') start = { position: transform.position, rotation: transform.rotation };
    if (!category) return;
    const file = modelPath(context, node, described);
    objects.push({
      id, type: node.type, variant: described.variant, name: sceneBin.decodeName(node.nameBytes),
      label: labelOf(node.type, described.variant), category,
      key: described.variant ? `${node.type}:${described.variant.toLowerCase()}` : node.type,
      transform, model: node.type === 'Mario' ? marioRef() : file ? makeRef(scene, file, lookOf(node, described)) : null,
    });
  });
  const stageModels = ['map/map/sky.bmd', 'map/map/map.bmd', 'map/map/sea.bmd'].filter(file => files.has(file)).map(file => makeRef(scene, file));
  const col = files.get('map/map.col');
  const collision = col ? collisionFile.parse(col) : { position: new Float32Array(0), codes: new Uint32Array(0) };
  let ground = Infinity;
  for (let i = 1; i < collision.position.length; i += 3) ground = Math.min(ground, collision.position[i]);
  return {
    scene, label: sceneLabel(scene), objects, stageModels, mario: marioRef(),
    start: start || { position: [0, 0, 0], rotation: [0, 0, 0] },
    collision: { position: collision.position, codes: collision.codes, ground: Number.isFinite(ground) ? ground : 0 },
  };
}

const marioRef = () => 'mario|bmd/ma_mdl1.bmd';
const MARIO_IDLE = 'bck/ma_wait.bck', MARIO_ALOHA_SHAPE = 10;

// An animation's first frame as joint transforms.
function firstFrame(animation, model) {
  return model.joints.map((_, j) => {
    const track = animation.joints[j];
    if (!track) return null;
    const at = keys => keys.map(k => j3d.sampleTrack(k, 0));
    return { scale: at(track.scale), rotation: at(track.rotation), translation: at(track.translation) };
  });
}

// --- Projects --------------------------------------------------------------------

const ID = /^\d+(\/\d+){0,12}$/;
const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7);
function cleanTransform(t) {
  if (!t || !finite3(t.position) || !finite3(t.rotation) || !finite3(t.scale)) throw new Error('This level file is damaged.');
  return { position: [...t.position], rotation: [...t.rotation], scale: [...t.scale] };
}

// A project as the renderer or a file gave it, checked and trimmed to what it may hold.
function cleanProject(input, scenes, nested = false) {
  if (!input || typeof input !== 'object') throw new Error('This isn\'t a level file.');
  if (input.format !== PROJECT_FORMAT) throw new Error('This isn\'t a level file from the world editor.');
  if (!scenes.includes(input.base)) throw new Error(`This level is built on ${input.base || 'a stage'}, which isn't on your disc.`);
  // the objects of the stage: what's moved or removed of the disc's, and what's added
  // (and the episode's fly-in points: Point A, where its opening camera starts, and Point B, where it ends)
  const cleanFlyIn = f => { const out = {}; for (const k of ['a', 'b']) if (finite3(f?.[k])) out[k] = [...f[k]]; return Object.keys(out).length ? { flyIn: out } : {}; };
  const objectsOf = from => ({ edits: cleanEdits(from.edits), added: cleanAdded(from.added), ...cleanFlyIn(from.flyIn) });
  const cleanEdits = list => {
  const edits = {};
  for (const [id, edit] of Object.entries(list || {})) {
    if (!ID.test(id)) continue;
    if (edit?.removed) edits[id] = { removed: true };
    else if (edit?.transform) edits[id] = { transform: cleanTransform(edit.transform) };
  }
  return edits;
  };
  const cleanAdded = list => (Array.isArray(list) ? list : []).slice(0, 5000).map(entry => {
    if (!entry?.source || !scenes.includes(entry.source.scene) || !ID.test(String(entry.source.id))) throw new Error('This level file is damaged.');
    const text = (value, max = 200) => String(value ?? '').slice(0, max);
    return {
      uid: text(entry.uid, 80), key: text(entry.key), source: { scene: entry.source.scene, id: String(entry.source.id) },
      type: text(entry.type, 80), variant: text(entry.variant, 80), label: text(entry.label), category: text(entry.category, 40),
      model: entry.model ? text(entry.model, 300) : null, note: text(entry.note, 400), transform: cleanTransform(entry.transform),
      // a Shine's number in a custom level (0..119: the World editor gives each its own, kept, so its
      // progress stays with it however the level changes)
      ...text(entry.type, 80) === 'Shine' && Number.isInteger(entry.shine) && entry.shine >= 0 && entry.shine < 120 ? { shine: entry.shine } : {},
      // and how it comes out: always there (the default), or once Mario has 100 coins
      ...text(entry.type, 80) === 'Shine' && ['coins100', 'redcoins'].includes(entry.appear) ? { appear: entry.appear } : {},
      // a name of its own in the stage (letters, digits, spaces and . , - ( ) '): for a mod to find it by
      ...typeof entry.name === 'string' && /^[A-Za-z0-9 .,()'-]{1,40}$/.test(entry.name) ? { name: entry.name } : {},
      // a stage exit: the level (a stage of the disc) it leads to
      // (arrive false: Mario coming the other way starts at the stage's start, not beside it, as where a
      // level is entered from another isn't always its way out)
      ...EXITS.has(text(entry.type, 80)) && entry.exit && scenes.includes(entry.exit.scene) ? { exit: { scene: entry.exit.scene, ...entry.exit.arrive === false ? { arrive: false } : {} } } : {},
    };
  });
  const { edits, added, flyIn } = objectsOf(input);
  // Its episodes (a custom level's): one map, each with a name and objects of its own. The first is
  // the level's own objects above; each after it keeps its own edits and added objects.
  const episodeName = (value, n) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || `Episode ${n}`;
  // A sublevel's episodes too (the level's, by number: what it has in each of them); one with no objects of its
  // own has the first one's
  const episodes = !Array.isArray(input.episodes) ? [] : input.episodes.slice(0, EPISODES_MAX).map((episode, i) =>
    ({ name: episodeName(episode?.name, i + 1), ...i === 0 || (nested && !episode?.added && !episode?.edits) ? {} : objectsOf(episode || {}),
      // the Shine that is its own (its number), which the episode select shows as got or not
      ...Number.isInteger(episode?.shine) && episode.shine >= 0 && episode.shine < 120 ? { shine: episode.shine } : {},
      // Mario without FLUDD in it (level.ini's no_fludd)
      ...episode?.noFludd === true && !nested ? { noFludd: true } : {},
      // its name in other languages (level.ini's episode0.sv = ...)
      ...!nested && translations(episode?.names, 40) ? { names: translations(episode.names, 40) } : {},
      // the same in languages whose letters only their packs' fonts have (level-folder.js), apart from names: a launcher
      // too old to know them leaves them out, where names would come out as question marks in the game
      ...!nested && translations(episode?.packNames, 40) ? { packNames: translations(episode.packNames, 40) } : {} }));
  const paint = {};
  for (const [triangle, code] of Object.entries(input.paint || {}))
    if (/^\d{1,7}$/.test(triangle) && Number.isInteger(code) && code >= 0 && code <= 0xffffff) paint[triangle] = code;
  // Mario's start set without his object's place in the stage (a level made outside the editor), and
  // every object of the stage left out but him, as a plain level does (emptyAll)
  const start = input.start && finite3(input.start.position) && Number.isFinite(input.start.yaw) ? { position: [...input.start.position], yaw: input.start.yaw } : undefined;
  // Levels of its own that its stage exits lead to: each built on another stage, played and exported with it
  const sublevels = nested ? [] : (Array.isArray(input.sublevels) ? input.sublevels : []).slice(0, SUBLEVELS_MAX).map(sub => cleanProject(sub, scenes, true));
  const bases = [input.base, ...sublevels.map(sub => sub.base)];
  if (new Set(bases).size !== bases.length) throw new Error('Each of a level\'s own levels must be built on a stage of its own.');
  return {
    format: PROJECT_FORMAT, version: 1, name: String(input.name || 'Untitled level').slice(0, 60), base: input.base,
    disc: String(input.disc || '').slice(0, 6), stamp: /^[0-9a-f]{16}$/.test(input.stamp) ? input.stamp : undefined,
    edits, added, ...flyIn && !nested ? { flyIn } : {}, paint, ...stage.cleanStage(input, scenes), ...start ? { start } : {}, ...input.emptyAll ? { emptyAll: true } : {},
    // its stage's own objects made to work (the World editor's choice): what the game loads for them only in
    // their own world is loaded in the level too (level.ini's stage_objects), and their events left out with them
    ...input.stageObjects ? { stageObjects: true } : {},
    // Mario without FLUDD in it (a level with no episodes, or a sublevel: all of it; level.ini's no_fludd)
    ...input.noFludd === true ? { noFludd: true } : {},
    ...sublevels.length ? { sublevels } : {}, ...episodes.length ? { episodes } : {},
    // what's hidden in the World editor only (its ids; the game still has them)
    ...Array.isArray(input.editorHidden) && input.editorHidden.length ? { editorHidden: input.editorHidden.filter(id => typeof id === 'string' && id.length <= 120).slice(0, 5000) } : {},
    // who made it, a line about it and its picture (a custom level's, for Map Teleport's Custom levels page)
    ...!nested && typeof input.author === 'string' && input.author.trim() ? { author: input.author.replace(/[\r\n]+/g, ' ').trim().slice(0, 40) } : {},
    ...!nested && typeof input.description === 'string' && input.description.trim() ? { description: input.description.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) } : {},
    // its name and description in other languages (level.ini's name.sv = ..., the game shows the one in its language)
    ...!nested && translations(input.names, 60) ? { names: translations(input.names, 60) } : {},
    ...!nested && translations(input.packNames, 60) ? { packNames: translations(input.packNames, 60) } : {},
    ...!nested && translations(input.descriptions, 200) ? { descriptions: translations(input.descriptions, 200) } : {},
    // the mods a player needs to play it (Map Teleport's Custom levels page won't let them in
    // without): each by its id, with the name its Mods menu shows and the oldest version that does
    ...!nested && Array.isArray(input.requires) && input.requires.length ? { requires: input.requires.slice(0, 16).flatMap(mod =>
      mod && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(mod.id) ? [{ id: mod.id, name: String(mod.name || mod.id).replace(/[|\r\n]+/g, ' ').trim().slice(0, 60) || mod.id,
        version: /^\d+(\.\d+){0,3}$/.test(String(mod.version || '')) ? String(mod.version) : '' }] : []) } : {},
    ...!nested && typeof input.picture === 'string' && input.picture.length < 3e6 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(input.picture) ? { picture: input.picture } : {},
    savedAt: new Date().toISOString(),
  };
}

// A level made outside the editor (a premade level file) can name what it places by the catalog's
// key ("CoinRed", "Shine", "HamuKuri") instead of where on the disc it comes from: each such
// entry takes the first catalog item with that key (or else that type), as placing it would.
// A text in other languages ({ sv: '...', 'pt-br': '...' }), each a line of up to `most` letters; null with none
function translations(texts, most) {
  if (!texts || typeof texts !== 'object' || Array.isArray(texts)) return null;
  const out = {};
  for (const [code, text] of Object.entries(texts))
    if (/^[a-z]{2}(-[a-z]{2})?$/i.test(code) && typeof text === 'string' && text.trim()) out[code.toLowerCase()] = text.replace(/[\r\n]+/g, ' ').trim().slice(0, most);
  return Object.keys(out).length ? out : null;
}

function resolvePremade(catalog, input) {
  if (!input || !Array.isArray(input.added)) return input;
  const items = catalog?.items || [];
  const byKey = new Map(), byType = new Map();
  for (const item of items) { if (!byKey.has(item.key)) byKey.set(item.key, item); if (!byType.has(item.type)) byType.set(item.type, item); }
  const missing = new Set();
  const added = input.added.flatMap(entry => {
    if (entry?.source?.scene && entry.source.id !== undefined) {
      // a particular object from the disc: how the catalog shows its kind, where the file leaves it out
      const like = !entry.model && !entry.label && (byKey.get(String(entry.key || '')) || byType.get(String(entry.type || entry.key || '')));
      return [like ? { ...entry, key: like.key, type: like.type, variant: like.variant, label: like.label, category: like.category, model: like.model, note: like.note } : entry];
    }
    // `keys`: other names it may go by on a disc (the same thing in another class), tried in turn
    const alt = Array.isArray(entry?.keys) ? entry.keys.map(k => byKey.get(String(k))).find(Boolean) : null;
    const item = byKey.get(String(entry?.key || '')) || alt || byType.get(String(entry?.type || entry?.key || ''));
    if (!item) { missing.add(String(entry?.label || entry?.key || entry?.type || 'something')); return []; }
    return [{ uid: entry.uid, key: item.key, source: item.source, type: item.type, variant: item.variant, label: item.label, category: item.category,
      model: item.model, note: item.note, transform: entry.transform || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [...(item.scale || [1, 1, 1])] },
      ...entry.exit ? { exit: entry.exit } : {}, ...entry.name ? { name: entry.name } : {} }];
  });
  return { ...input, added, ...(missing.size ? { unresolved: [...missing] } : {}) };
}

// Managers an object asks the game for by name, not named in its own data: the Dango (Pinna Park's
// stack of Strollin' Stus) makes the balls on top of it with the Dango balls' manager
// (TBossDangoHamuKuri::generateBody), and without it stands alone.
const COMPANION_MANAGERS = { BossDangoHamuKuri: ['だんごハムクリマネージャー'] };
// Stage exits (TMapObjChangeStage: touched, or ground-pounded onto) and the level each leads to: its
// last word the game's (area + 1) << 8 | episode. Each is named "Exit to <area> <episode>", so a mod
// can find the exit Mario came back through.
const EXITS = new Set(['MapObjChangeStage', 'MapObjChangeStageHipDrop']);
const SUBLEVELS_MAX = 4;
const EPISODES_MAX = 8;  // the episode select shows up to 8
const exitName = (area, episode) => `Exit to ${area} ${episode}`;
const GOOP_EVENTS = new Set(['MapEventSinkInPollution', 'MapEventSinkInPollutionReset', 'MapEventSinkBianco']);
const STAGE_EVENTS = new Set([...GOOP_EVENTS, 'MapEventSinkShadowMario', 'MapEventSirenaSink']);
const OLD_SCENERY = /^(Reflect|BiancoRiver$|SoundObjRiver$)/;
function removeWhere(tree, test) {
  const go = node => { if (node.children) node.children = node.children.filter(child => { if (test(child)) return false; go(child); return true; }); };
  go(tree);
}

// Graphs (map/scene.ral): the paths walking characters wander along, each named in the character's data
// (TSpineEnemy::load: its manager, then its graph). A name the stage has no graph for gets the game's
// stand-in, two points at the world's middle (grDummyRail), so every such character walked there and
// crowded round it (Allebale: the snowmen, Stu stacks from Pinna Park's dango2, all ended up in one spot).
// An added character whose graph the stage lacks gets one of its own instead: a ring round where it
// stands, with its middle, each point set down on the ground below it as the stage loads (flag 0x10,
// TGraphWeb::attachToGround).
const WANDER_RADIUS = 500, WANDER_POINTS = 8, WANDER_LIFT = 200, RAIL_NODE = 0x44;
function railGraphs(data) {
  const graphs = [];
  if (!data) return graphs;
  for (let at = 0; at + 12 <= data.length; at += 12) {
    const count = data.readUInt32BE(at);
    if (!count) break;
    const nameAt = data.readUInt32BE(at + 4), nodesAt = data.readUInt32BE(at + 8);
    let end = nameAt;
    while (end < data.length && data[end]) end++;
    graphs.push({ name: data.toString('latin1', nameAt, end), nodes: Buffer.from(data.subarray(nodesAt, nodesAt + count * RAIL_NODE)), count });
  }
  return graphs;
}
function writeRail(graphs) {
  const head = (graphs.length + 1) * 12;
  const names = graphs.map(g => Buffer.concat([Buffer.from(g.name, 'latin1'), Buffer.alloc(1)]));
  let at = head + names.reduce((n, b) => n + b.length, 0);
  at = (at + 3) & ~3;
  const out = Buffer.alloc(at + graphs.reduce((n, g) => n + g.nodes.length, 0));
  let nameAt = head, nodesAt = at;
  graphs.forEach((g, i) => {
    out.writeUInt32BE(g.count, i * 12), out.writeUInt32BE(nameAt, i * 12 + 4), out.writeUInt32BE(nodesAt, i * 12 + 8);
    names[i].copy(out, nameAt), g.nodes.copy(out, nodesAt);
    nameAt += names[i].length, nodesAt += g.nodes.length;
  });
  return out;
}
// A test of whether there's a floor at (x, z) about level with y (within 150 units) in the given ground files.
function groundTest(files) {
  const cell = 512, buckets = new Map();
  for (const file of files) {
    const { position: p } = collisionFile.parse(file);
    for (let t = 0; t < p.length; t += 9) {
      const ux = p[t + 3] - p[t], uy = p[t + 4] - p[t + 1], uz = p[t + 5] - p[t + 2], vx = p[t + 6] - p[t], vy = p[t + 7] - p[t + 1], vz = p[t + 8] - p[t + 2];
      const ny = uz * vx - ux * vz, len = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx);
      if (!len || Math.abs(ny) / len < 0.5) continue;  // (floors only)
      const xs = [p[t], p[t + 3], p[t + 6]], zs = [p[t + 2], p[t + 5], p[t + 8]];
      for (let i = Math.floor(Math.min(...xs) / cell); i <= Math.floor(Math.max(...xs) / cell); i++)
        for (let j = Math.floor(Math.min(...zs) / cell); j <= Math.floor(Math.max(...zs) / cell); j++) {
          const key = `${i},${j}`;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(p.subarray(t, t + 9));
        }
    }
  }
  return (x, z, y) => (buckets.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) || []).some(q => {
    const d = (q[5] - q[8]) * (q[0] - q[6]) + (q[6] - q[3]) * (q[2] - q[8]);
    if (!d) return false;
    const a = ((q[5] - q[8]) * (x - q[6]) + (q[6] - q[3]) * (z - q[8])) / d, b = ((q[8] - q[2]) * (x - q[6]) + (q[0] - q[6]) * (z - q[8])) / d;
    if (a < -1e-4 || b < -1e-4 || a + b > 1 + 1e-4) return false;
    const h = a * q[1] + b * q[4] + (1 - a - b) * q[7];
    return Math.abs(h - y) <= 150;
  });
}
function wanderGraph(name, [x, y, z], onGround = null) {
  const count = WANDER_POINTS + 1, nodes = Buffer.alloc(count * RAIL_NODE);
  const points = [[x, z]];
  for (let k = 0; k < WANDER_POINTS; k++) {
    const a = 2 * Math.PI * k / WANDER_POINTS;
    // as far out as there's ground all the way (checked every 40 units), else close in
    let r = WANDER_RADIUS;
    if (onGround) {
      let reach = 0;
      for (let d = 40; d <= WANDER_RADIUS + 40; d += 40) { if (!onGround(x + d * Math.sin(a), z + d * Math.cos(a), y)) break; reach = d; }
      r = Math.max(20, Math.min(WANDER_RADIUS, reach - 80));
    }
    points.push([x + r * Math.sin(a), z + r * Math.cos(a)]);
  }
  const clamp = v => Math.max(-32767, Math.min(32767, Math.round(v)));
  points.forEach(([px, pz], i) => {
    const b = i * RAIL_NODE;
    const links = i === 0 ? Array.from({ length: WANDER_POINTS }, (_, k) => k + 1)
      : [0, 1 + (i % WANDER_POINTS), 1 + ((i + WANDER_POINTS - 2) % WANDER_POINTS)];
    nodes.writeInt16BE(clamp(px), b), nodes.writeInt16BE(clamp(y + WANDER_LIFT), b + 2), nodes.writeInt16BE(clamp(pz), b + 4);
    nodes.writeInt16BE(links.length, b + 6);
    nodes.writeUInt32BE(0x10, b + 8);
    links.forEach((to, k) => {
      nodes.writeUInt16BE(to, b + 0x14 + 2 * k);
      nodes.writeFloatBE(Math.hypot(points[to][0] - px, points[to][1] - pz), b + 0x24 + 4 * k);
    });
  });
  return { name, nodes, count };
}
// Where the graph's name sits in a character's data (its third string after the light map), or null
function graphNameAt(data) {
  const at = actorNamesEnd(data, 2);
  if (at < 0 || at + 2 > data.length) return null;
  const length = data.readUInt16BE(at);
  return at + 2 + length <= data.length ? { at, end: at + 2 + length, text: sceneBin.decodeName(data.subarray(at + 2, at + 2 + length)) } : null;
}

// The stage's scene with the project's edits: objects moved, removed and
// added, with the managers added characters need.
function buildScene(library, project) {
  const tree = cloneNode(library.sceneTree(project.base));
  const stageGraphs = railGraphs(library.files(project.base).get('map/scene.ral'));
  const known = new Set(stageGraphs.map(g => g.name)), wanderers = [];
  const removed = [];
  for (const [id, edit] of Object.entries(project.edits)) {
    const node = sceneBin.find(tree, id);
    if (!node || node.children || classOf(node.type).kind !== 'actor') continue;
    if (edit.removed) removed.push(id);
    else writeTransform(node.data, edit.transform);
  }
  // Remove deepest-last indexes first so the other ids stay valid.
  removed.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const id of removed) {
    const parts = id.split('/'), index = Number(parts.pop());
    const parent = sceneBin.find(tree, parts.join('/'));
    parent?.children?.splice(index, 1);
  }
  // An emptied stage has no goop (buildArchive drops map/ymap.ymp), and the events that sink buildings
  // into it read its layers as they load (TMapEventSinkInPollution::loadAfter, Bianco Hills' and
  // others): they'd crash, and there's nothing left for them to sink. TMarDirector looks for them by
  // name and goes on without them.
  if (project.blank) removeWhere(tree, node => !node.children && GOOP_EVENTS.has(node.type));
  // Bianco Hills' windmill event watches its Gatekeeper (TMapEventSinkBianco::watch) and crashed once the
  // Gatekeeper was removed: in a level using the stage's own objects (its choice), without one the event goes too.
  if (project.stageObjects && !findId(tree, node => !node.children && node.type === 'GateKeeper')) removeWhere(tree, node => !node.children && node.type === 'MapEventSinkBianco');
  // A blank stage's own scenery that stays drawn without its map: the mirror's copy of the old ground and
  // sky (Bianco Hills' lake showed its hills over the new level), its river and the river's sounds
  if (project.blank) removeWhere(tree, node => !node.children && node.type === 'MapStaticObj' && OLD_SCENERY.test(describe(node).variant || ''));
  // The stage's events move and sink its buildings, Shadow Mario's too, and find them by name as they
  // load and play: with every object gone they would crash, and TMarDirector goes on without them.
  if (project.emptyAll) removeWhere(tree, node => !node.children && STAGE_EVENTS.has(node.type));
  if (project.emptyAll) removeWhere(tree, node => {
    if (node.children || node.type === 'Mario') return false;
    const described = describe(node);
    return described.info.kind === 'actor' && Boolean(readTransform(node.data)) && Boolean(categoryOf(node.type, described.variant, described.info));
  });
  if (project.start) {
    const marioId = findId(tree, node => !node.children && node.type === 'Mario');
    const mario = marioId !== null ? sceneBin.find(tree, marioId) : null;
    if (mario) writeTransform(mario.data, { position: project.start.position, rotation: [0, project.start.yaw, 0], scale: [1, 1, 1] });
  }
  const needs = new Map();  // scene -> Set of files to copy
  const blueCoins = [];
  for (const added of project.added) {
    const bound = worldBound(added);
    if (bound && worldOf(project.base).id !== bound.world)
      throw new Error(`${added.label} only works in ${bound.name} stages (the game loads its materials there only). Remove it to export this level.`);
    const sourceTree = library.sceneTree(added.source.scene);
    const source = sceneBin.find(sourceTree, added.source.id);
    if (!source || source.children || classOf(source.type).kind !== 'actor') throw new Error(`Couldn't find ${added.label} on your disc any more.`);
    const node = cloneNode(source);
    writeTransform(node.data, added.transform);
    if (added.name) rename(node, sceneBin.encodeName(added.name));
    // a custom level's Shine numbered for its episode (writeLevelFolder): its event id, before the last word
    if (Number.isInteger(added.shine) && node.type === 'Shine' && node.data.length >= 8) node.data.writeInt32BE(added.shine, node.data.length - 8);
    if (node.type === 'Shine') shineAppears(node, added);
    // a custom level's blue coin numbered (writeLevelFolder): its event id, right after its strings
    if (Number.isInteger(added.blue) && node.type === 'CoinBlue') {
      const at = actorNamesEnd(node.data, 2);
      if (at >= 0 && at + 4 <= node.data.length) node.data.writeInt32BE(added.blue, at);
    }
    if (classOf(node.type).family === 'spine') {
      const graph = graphNameAt(node.data);
      // ("(null)" asks for none: a character standing still, as many NPCs are, is left so)
      if (graph && graph.text && graph.text !== '(null)' && !known.has(graph.text)) {
        const name = `wander${wanderers.length}`, bytes = sceneBin.encodeName(name), field = Buffer.alloc(2 + bytes.length);
        field.writeUInt16BE(bytes.length, 0), bytes.copy(field, 2);
        node.data = Buffer.concat([node.data.subarray(0, graph.at), field, node.data.subarray(graph.end)]);
        wanderers.push({ name, position: added.transform.position });
      }
    }
    if (added.exit && EXITS.has(node.type)) {
      // a custom level's own stages (playLevelSlot): the episodes of its slot
      const to = project.levelExits?.[added.exit.scene] || stageStart(library, added.exit.scene);
      if (!to) throw new Error(`A stage exit leads to ${sceneLabel(added.exit.scene)}, which the game has no way into.`);
      node.data.writeUInt32BE(((to.area + 1) << 8 | to.episode) >>> 0, node.data.length - 4);
      rename(node, sceneBin.encodeName(added.exit.arrive === false ? `Way to ${to.area} ${to.episode}` : exitName(to.area, to.episode)));
    }
    const parentId = added.source.id.split('/').slice(0, -1).join('/');
    const sourceParent = sceneBin.find(sourceTree, parentId);
    const parent = findGroup(tree, sourceParent) || findGroup(tree, null);
    parent.children.push(node);
    if (node.type === 'CoinBlue') blueCoins.push(node);
    // Its manager, when the stage doesn't have one by that name, and any the game finds by name for it.
    for (const name of [...describe(node).names, ...(COMPANION_MANAGERS[node.type] || [])]) addManager(tree, sourceTree, name);
    const context = library.context(added.source.scene), files = context.files;
    const described = describe(source);
    const model = modelPath(context, source, described);
    if (!needs.has(added.source.scene)) needs.set(added.source.scene, new Set());
    for (const file of resourcesFor(files, model, described)) needs.get(added.source.scene).add(file);
    // A map object's manager is named by the game's table, not the object.
    const manager = managerOf(described);
    if (manager) addManager(tree, sourceTree, manager);
  }
  numberBlueCoins(tree, blueCoins);
  const missing = missingNeed(tree, project.base);
  if (missing) {
    const { node, need } = missing, who = need.who || labelOf(node.type, describe(node).variant);
    throw new Error(need.stage
      ? `${who} only works in ${need.where}: it moves parts of that stage, and the game crashes anywhere else. Remove it to export or play this level.`
      : `${who} needs ${need.what}, found in ${need.where}, and the game crashes without ${need.names?.length > 1 ? 'them' : 'it'}. Remove it, or place ${need.names?.length > 1 ? 'them' : 'it'} too, to export or play this level.`);
  }
  if (project.sun) setSun(tree, stage.SUN_TIMES[project.sun].direction);
  const raised = fitManagers(tree);
  // Models in files of their own: an object showing the model (and setting its ground) where each copy stands.
  const separate = stage.hasStageEdits(project) ? stage.buildSeparate(library, project, SURFACES) : [];
  if (separate.length) addSeparateObjects(library, tree, separate);
  if (Object.keys(project.paint).length || stage.hasStageEdits(project)) growCollisionPools(library, project, tree, buildCollision(library, project), separate);
  // each one's wandering points on ground it can stand on (a 500-unit circle reached past narrow
  // bridges and walkways, and the enemies walked off them toward points over nothing)
  let onGround = null;
  if (wanderers.length) try { onGround = groundTest([buildCollision(library, project), ...stage.separateGround(separate)]); } catch (_) { /* as they are */ }
  const rail = wanderers.length ? writeRail([...stageGraphs, ...wanderers.map(w => wanderGraph(w.name, w.position, onGround))]) : null;
  return { tree, needs, raised, separate, rail };
}

// The sun: the stage's lights from the sun (and the ones opposite it, which light from below) and
// the sun in the sky, turned to stand toward `direction`. Each Light starts with its position
// (TLightCommon); the SunModel's is its transform's.
function setSun(tree, direction) {
  const sunId = findId(tree, node => !node.children && node.type === 'SunModel');
  const sunModel = sunId !== null ? sceneBin.find(tree, sunId) : null, sunTransform = sunModel && readTransform(sunModel.data);
  let from = sunTransform?.position || null;
  const lights = [];
  sceneBin.walk(tree, node => { if (!node.children && node.type === 'Light' && node.data.length >= 12) lights.push(node); });
  if (!from && lights.length) from = [0, 4, 8].map(k => lights[0].data.readFloatBE(k));
  if (!from) return;
  const length = Math.hypot(...from) || 500000, unit = Math.hypot(...direction);
  const to = direction.map(v => v / unit * length);
  const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) <= Math.abs(b[k]) * 0.01 + 1);
  for (const light of lights) {
    const at = [0, 4, 8].map(k => light.data.readFloatBE(k));
    const target = near(at, from) ? to : near(at, from.map(v => -v)) ? to.map(v => -v) : null;
    if (target) target.forEach((v, k) => light.data.writeFloatBE(v, k * 4));
  }
  if (sunTransform) writeTransform(sunModel.data, { ...sunTransform, position: to });
}
function findId(tree, test) {
  let found = null;
  sceneBin.walk(tree, (node, id) => { if (found === null && test(node)) found = id; });
  return found;
}

// Hanging wires (TMapWire): the cubes of map/tables.bin's wire table, one a wire, which TMapWireManager
// makes into wires as the stage loads. A cube stands on its middle, turned about Y: the wire runs along
// its length (Z) at its top, and Mario grabs it from inside the cube (CLBIsPointInCube).
const WIRE_TABLE = 'ワイヤーキューブテーブル', WIRE_TABLE_SJIS = Buffer.from('838f83438384815b834c8385815b83758365815b8375838b', 'hex');
const WIRE_DROP = 250, WIRE_WIDTH = 200, OLD_AREA_TABLES = new Set(['鏡キューブテーブル', '影キューブテーブル']);
function wireCube(wire, n) {
  const [a, b] = [wire.a, wire.b], top = (a[1] + b[1]) / 2;
  const length = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]) * 180 / Math.PI;
  const data = Buffer.alloc(9 * 4 + 12);
  [(a[0] + b[0]) / 2, top - WIRE_DROP, (a[2] + b[2]) / 2, 0, yaw, 0, WIRE_WIDTH / 100, WIRE_DROP / 100, length / 100].forEach((v, k) => data.writeFloatBE(v, k * 4));
  return { type: 'CubeGeneralInfo', nameBytes: Buffer.from(`wire ${n}`, 'latin1'), data, children: null };
}
// clearOwn: an emptied stage (a plain or blank level) drops the stage's own wires first, which would
// otherwise hang in the air where its buildings were (Bianco Hills' 13)
function applyWires(tree, wires, clearOwn = false) {
  if (!wires?.length && !clearOwn) return;
  const found = archive.treeFile(tree, 'map/tables.bin');
  if (!found && !wires?.length) return;
  if (!found) throw new Error('This stage has no table for wires, so wires can\'t be added to it.');
  const tables = sceneBin.parse(Buffer.from(found.file.data));
  let table = null;
  sceneBin.walk(tables, node => { if (!table && node.children && sceneBin.decodeName(node.nameBytes) === WIRE_TABLE) table = node; });
  if (clearOwn && table) table.children = [];
  // and the stage's mirror areas (no mirror is left to show: its copy of the old ground is gone) and shadow
  // areas (where the old buildings shaded whoever stood under them)
  if (clearOwn) sceneBin.walk(tables, node => { if (node.children && OLD_AREA_TABLES.has(sceneBin.decodeName(node.nameBytes))) node.children = []; });
  if (!wires?.length && !table) { archive.treePut(tree, originalPath(tree, 'map/tables.bin'), sceneBin.serialize(tables)); return; }
  if (!table) {
    if (!tables.children) throw new Error('This stage\'s tables can\'t take wires.');
    table = { type: 'CubeGeneralInfoTable', nameBytes: Buffer.from(WIRE_TABLE_SJIS), data: Buffer.alloc(0), children: [] };
    tables.children.push(table);
  }
  const start = table.children.length;
  wires.forEach((wire, i) => table.children.push(wireCube(wire, start + i)));
  archive.treePut(tree, originalPath(tree, 'map/tables.bin'), sceneBin.serialize(tables));
}

// What the stage's characters say (map/message.bmg, which its event scripts pick from by number):
// each message becomes the level's lines in turn, so every character says one of them.
function messageCount(data) {
  for (let at = 0x20; at + 8 <= data.length; at += data.readUInt32BE(at + 4)) {
    if (data.toString('ascii', at, at + 4) === 'INF1') return data.readUInt16BE(at + 8);
    if (!data.readUInt32BE(at + 4)) break;
  }
  return 0;
}
function applyMessages(tree, messages) {
  if (!messages?.length) return;
  const found = archive.treeFile(tree, 'map/message.bmg');
  if (!found) return;   // a stage nobody talks in
  const data = Buffer.from(found.file.data), changes = {};
  for (let i = 0; i < messageCount(data); i++) changes[i] = messages[i % messages.length];
  archive.treePut(tree, originalPath(tree, 'map/message.bmg'), setMessages(data, changes));
}

// A MapStaticObj from the disc to copy for models in files of their own: its data up to its table
// name (transform, TActor's name and light map), and the group it's in.
function staticObjTemplate(library) {
  for (const scene of library.scenes()) {
    let found = null;
    const tree = library.sceneTree(scene);
    sceneBin.walk(tree, (node, id) => {
      if (found || node.children || node.type !== 'MapStaticObj') return;
      const end = actorNamesEnd(node.data, 1);
      if (end > 0) found = { node, head: node.data.subarray(0, end), parent: sceneBin.find(tree, id.split('/').slice(0, -1).join('/')) };
    });
    if (found) return found;
  }
  throw new Error('Couldn\'t find the game object that shows models in files of their own on your disc.');
}
function addSeparateObjects(library, tree, separate) {
  const template = staticObjTemplate(library);
  const parent = findGroup(tree, template.parent);
  let n = 0;
  for (const { slot, pieces } of separate)
    for (const piece of pieces) {
      const name = Buffer.from(slot.name, 'latin1'), length = Buffer.alloc(2);
      length.writeUInt16BE(name.length);
      const node = cloneNode(template.node);
      rename(node, Buffer.from(`UserModel${++n}`, 'latin1'));
      node.data = Buffer.concat([Buffer.from(template.head), length, name]);
      const k = piece.scale || 1;
      writeTransform(node.data, { position: piece.position, rotation: [0, piece.yaw || 0, 0], scale: [k, k, k] });
      parent.children.push(node);
    }
}

// The stage's Map entry sizes the ground's pools as the stage loads
// (TMap::load: TMapXlu's groups, then TMapCollisionData::init's grid width
// and depth in 1024-unit cells, its most triangles and its most cell list
// entries, a triangle taking one in each cell its box covers). Ground added
// to the stage would run past them, into the moving objects' lists, and the
// game crashes as it loads: they grow by what was added, with room to spare.
// As TMapCollisionData::getGridArea counts them: walls take cells 80 units past their box too
// (counted for every triangle here, to be safe), and triangles off the grid none.
function collisionUse(col, gridX, gridZ) {
  const { position: p } = collisionFile.parse(col);
  const half = [gridX / 2 * 1024, gridZ / 2 * 1024], cell = (v, k) => Math.max(0, Math.min((k ? gridZ : gridX) - 1, Math.floor((v + half[k]) / 1024)));
  let lists = 0;
  for (let t = 0; t < p.length; t += 9) {
    const xs = [p[t], p[t + 3], p[t + 6]], zs = [p[t + 2], p[t + 5], p[t + 8]];
    if (Math.max(...xs) < -half[0] || Math.max(...zs) < -half[1] || Math.min(...xs) > half[0] || Math.min(...zs) > half[1]) continue;
    lists += (cell(Math.max(...xs) + 80, 0) - cell(Math.min(...xs) - 80, 0) + 1) * (cell(Math.max(...zs) + 80, 1) - cell(Math.min(...zs) - 80, 1) + 1);
  }
  return { triangles: p.length / 9, lists };
}
function growCollisionPools(library, project, tree, col, separate = []) {
  const original = library.files(project.base).get('map/map.col');
  let map = null;
  sceneBin.walk(tree, node => { if (!map && !node.children && node.type === 'Map') map = node; });
  if (!map || !original) return;
  const data = map.data;
  let at = 0;
  const groups = data.readInt32BE(at); at += 4;
  for (let g = 0; g < groups && at + 4 <= data.length; g++) { const n = data.readInt32BE(at); at += 4 + n * 8; }
  if (at + 20 > data.length) return;
  const [gridX, gridZ, triangles, lists] = [0, 4, 8, 12].map(k => data.readInt32BE(at + k));
  if (!(gridX > 0 && gridZ > 0)) return;
  const placedGround = stage.separateGround(separate);
  // Ground past the grid's edge has no collision in the game: the grid grows to take all of it in
  // (the plane far below that ends a fall aside, which only needs to cover the grid).
  const reach = [gridX, gridZ];
  for (const file of [col, ...placedGround]) {
    const { position: p } = collisionFile.parse(file);
    for (let k = 0; k < p.length; k += 3)
      for (const [axis, v] of [[0, p[k]], [1, p[k + 2]]])
        if (Math.abs(v) < 60000) reach[axis] = Math.max(reach[axis], 2 * Math.ceil((Math.abs(v) + 200) / 1024));
  }
  const [wideX, wideZ] = reach;
  if (wideX > gridX) data.writeInt32BE(wideX, at);
  if (wideZ > gridZ) data.writeInt32BE(wideZ, at + 4);
  const before = collisionUse(original, gridX, gridZ), after = collisionUse(col, wideX, wideZ);
  // models in files of their own set their ground into the same lists where each copy stands
  for (const placed of placedGround) {
    const use = collisionUse(placed, wideX, wideZ);
    after.triangles += use.triangles; after.lists += use.lists;
  }
  // with room to spare: what the stage's objects add later (wires, moving ground) shares these
  const grow = (current, more) => more > 0 ? current + more + Math.ceil(more / 2) + 2048 : current;
  data.writeInt32BE(grow(triangles, after.triangles - before.triangles), at + 8);
  data.writeInt32BE(grow(lists, after.lists - before.lists), at + 12);
}

// A new name for a node: its key code (the game looks names up by it first)
// worked out again from the new name, not the old name's kept from the disc.
// A custom level's opening fly-in (map/camera/startcamera.bck, which TCameraBck plays as a stage
// starts): from the episode's Point A to its Point B, or with none placed from high above, round and
// down to just behind Mario's start looking at him. The game's
// camera model (common.szs camera/camera_model.bmd) has two joints, the camera (cam_position) and
// what it looks at (cam_interest); the camera is under it, placed from it (Bianco Hills' own fly-in
// ends 800 behind Mario only so), and the keys are written as the model has them. The camera's scale
// on y is the view's angle (50, as the game's own).
const FLY_FRAMES = 150, FLY_MOVE = 135;
function flyInCamera(library, scene, points = {}) {
  let mario = null;
  sceneBin.walk(scene, node => { if (!mario && node?.type === 'Mario' && node.data?.length >= 24) mario = node; });
  if (!mario) return null;
  const at = [0, 4, 8].map(o => mario.data.readFloatBE(o)), yaw = mario.data.readFloatBE(16) * Math.PI / 180;
  // (as the game's own fly-ins have them: what it looks at first, the camera under it)
  let names = ['cam_interest', 'cam_position'], parents = [-1, 0];
  try {
    const model = j3d.parseBmd(archive.rarc(library.read('data/common.szs')).get('camera/camera_model.bmd'));
    names = model.joints.map(j => j.name);
    parents = model.joints.map(j => j.parent);
  } catch (_) { /* the joints as the game's own fly-ins have them */ }
  const position = names.indexOf('cam_position'), interest = names.indexOf('cam_interest');
  if (position < 0 || interest < 0) return null;
  const ease = t => t * t * (3 - 2 * t);
  // the camera: from 150 degrees round from behind him, 7000 out and 4500 up, to 1000 behind and 400 up
  const orbit = t => {
    const turn = yaw + Math.PI + (150 - 150 * t) * Math.PI / 180;
    const out = 7000 + (1000 - 7000) * t, up = 4500 + (400 - 4500) * t;
    return [at[0] + Math.sin(turn) * out, at[1] + up, at[2] + Math.cos(turn) * out];
  };
  // the episode's Point A to its Point B, in a line (either one left out: where the round one has it)
  const from = points?.a || (points?.b ? orbit(0) : null), to = points?.b || (points?.a ? orbit(1) : null);
  const eye = frame => {
    const t = ease(Math.min(1, frame / FLY_MOVE));
    return from ? from.map((v, i) => v + (to[i] - v) * t) : orbit(t);
  };
  // what it looks at: with Point A and Point B placed, straight ahead along its way from A to B (as
  // the game's own episode fly-ins go over a stage); without, Mario's start
  const way = from ? to.map((v, i) => v - from[i]) : null, length = way ? Math.hypot(...way) : 0;
  const look = frame => length > 1 ? eye(frame).map((v, i) => v + way[i] / length * 2000) : [at[0], at[1] + 150, at[2]];

  // a joint under the other is placed from it (the game's: the camera under what it looks at)
  const value = (joint, frame, axis) => {
    if (joint === position) return eye(frame)[axis] - (parents[position] === interest ? look(frame)[axis] : 0);
    return look(frame)[axis] - (parents[interest] === position ? eye(frame)[axis] : 0);
  };
  const keysOf = (joint, axis) => {
    const times = [];
    for (let f = 0; f <= FLY_MOVE; f += 9) times.push(f);
    if (times[times.length - 1] !== FLY_MOVE) times.push(FLY_MOVE);
    times.push(FLY_FRAMES);
    return times.map(time => {
      const slope = time >= FLY_MOVE ? 0 : (value(joint, time + 0.5, axis) - value(joint, Math.max(0, time - 0.5), axis)) / (time === 0 ? 0.5 : 1);
      return { time, value: value(joint, time, axis), in: slope, out: slope };
    });
  };
  const joints = names.map((_, j) => [0, 1, 2].map(axis => ({
    scale: [{ value: j === position && axis === 1 ? 50 : 1 }],
    rotation: [{ value: 0 }],
    translation: j === position || j === interest ? keysOf(j, axis) : [{ value: 0 }],
  })));
  const head = Buffer.alloc(0x20, 0xff);
  head.write('J3D1bck1', 0, 'latin1');
  head.writeUInt32BE(0, 8), head.writeUInt32BE(1, 12);
  return write.encodeBck({ head, loop: 0, ang: 0, duration: FLY_FRAMES, joints });
}

// How a placed Shine comes out. The game's Shines each come from somewhere (a boss, a cleaned
// graffiti, 100 coins: "demo" Shines, out only when that happens, found by their name), and most of
// those never happen in another stage, so a placed Shine is a plain one, there from the start,
// unless it's to come out at 100 coins (the 100-coin Shine's name and kind; the coin count is any
// stage's). The kind is the string before the Shine's two last words (TShine::loadBeforeInit).
const SHINE_NAME = Buffer.from('8356838383438393', 'hex');  // シャイン
const SHINE_100_NAME = Buffer.from('835683838343839381698250824f824f96878352834383939770816a', 'hex');  // シャイン（１００枚コイン用）
// After the 8 red coins: the game brings out the Shine of this name as the eighth is taken (levels_game.cpp's redCoinShine)
const SHINE_RED_NAME = Buffer.from('8356838383438393816990d48352834383939770816a', 'hex');  // シャイン（赤コイン用）
function shineAppears(node, added) {
  const d = node.data;
  let at = -1;
  for (let n = 1; n <= 16 && at < 0; n++) {
    const p = d.length - 8 - n - 2;
    if (p >= 0 && d.readUInt16BE(p) === n && /^[a-z]+$/.test(d.toString('latin1', p + 2, p + 2 + n))) at = p;
  }
  if (at < 0) return;
  const coins = added.appear === 'coins100', red = added.appear === 'redcoins', kind = Buffer.from(coins || red ? 'demo' : 'normal', 'latin1');
  const field = Buffer.alloc(2 + kind.length);
  field.writeUInt16BE(kind.length, 0), kind.copy(field, 2);
  node.data = Buffer.concat([d.subarray(0, at), field, d.subarray(d.length - 8)]);
  if (coins) rename(node, SHINE_100_NAME);
  else if (red) rename(node, SHINE_RED_NAME);
  else if (!added.name) rename(node, SHINE_NAME);
}

// The pieces an episode's stage has: a piece may be in some episodes only (its episodes: their numbers; none, every one)
// The stages a level is played as (its folder's stage0.szs...): its episodes, then each different version of its
// sublevels. A sublevel as each episode has it: its objects and pieces in that episode (one with none of its own has the
// first's); episodes that have it the same share one stage, and only as the episodes that lead to it have it: one an
// episode has no way into needs no stage of its own (when no episode leads to it, or another of the level's own levels
// does, every episode's, as before). usedBy: for each sublevel stage, the episodes that have it.
function stagePlan(project) {
  const episodes = project.episodes?.length ? project.episodes : [{ name: project.name }];
  const piecesOf = i => piecesInEpisode(project, i);
  const main = episodes.map((episode, i) => i === 0 ? { ...project, pieces: piecesOf(0) } : { ...project, edits: episode.edits, added: episode.added, flyIn: episode.flyIn, pieces: piecesOf(i) });
  const sublevels = project.sublevels || [];
  const variantOf = (sub, k) => { const { episodes: subEpisodes, ...rest } = sub, e = subEpisodes?.[k];
    return k > 0 && e && (e.added || e.edits) ? { ...rest, edits: e.edits || {}, added: e.added || [], pieces: piecesInEpisode(sub, k) } : { ...rest, pieces: piecesInEpisode(sub, 0) }; };
  const subStages = [], subStageOf = sublevels.map(() => []), usedBy = [], partOf = [];
  const leadsTo = (stage, base) => (stage.added || []).some(a => a.exit?.scene === base);
  sublevels.forEach((sub, s) => { const seen = new Map();
    const reached = sublevels.some(other => other !== sub && leadsTo(other, sub.base)) ? [] : main.map((stage, k) => leadsTo(stage, sub.base) ? k : -1).filter(k => k >= 0);
    episodes.forEach((_, k) => { const v = variantOf(sub, reached.length && !reached.includes(k) ? reached[0] : k), key = JSON.stringify([v.edits, v.added, v.pieces.map(p => p.uid)]);
      if (!seen.has(key)) { seen.set(key, main.length + subStages.length); subStages.push(v); usedBy.push([]); partOf.push(s); }
      subStageOf[s][k] = seen.get(key); if (!reached.length || reached.includes(k)) usedBy[seen.get(key) - main.length].push(k); }); });
  return { episodes, main, sublevels, subStages, subStageOf, usedBy, partOf };
}

function piecesInEpisode(project, episode) {
  return (project.pieces || []).filter(piece => !Array.isArray(piece.episodes) || piece.episodes.includes(episode));
}

function rename(node, bytes) {
  node.nameBytes = bytes;
  delete node.nameKey;
}

// A blue coin's last number is its save flag (TCoinBlue::loadBeforeInit): one
// of 50 per world, kept on the memory card once it's taken. A placed coin is a
// copy of one on the disc, so it would share that coin's flag, and every coin
// placed after it too: only the first one taken would count, and the rest
// would act like plain coins. The disc's own coins use 0-29 in every world,
// so placed ones get 30-49, each its own, skipping any the stage already uses.
const BLUE_COIN_FLAGS = 50, FIRST_PLACED_BLUE_COIN = 30;
const blueCoinFlagAt = data => { const at = actorNamesEnd(data, 2); return at >= 0 && at + 4 <= data.length ? at : -1; };
function numberBlueCoins(tree, placed) {
  if (!placed.length) return;
  const own = new Set(placed), used = new Set();
  sceneBin.walk(tree, node => {
    if (node.type !== 'CoinBlue' || node.children || own.has(node)) return;
    const at = blueCoinFlagAt(node.data);
    if (at >= 0) used.add(node.data.readInt32BE(at));
  });
  const free = [];
  for (let flag = FIRST_PLACED_BLUE_COIN; flag < BLUE_COIN_FLAGS; flag++) if (!used.has(flag)) free.push(flag);
  if (placed.length > free.length)
    throw new Error(`This level has ${placed.length} blue coins of your own, but there is room for ${free.length} (the memory card keeps 50 per world, and the disc's own use the first 30). Remove ${placed.length - free.length} to export or play this level.`);
  placed.forEach((node, i) => {
    const at = blueCoinFlagAt(node.data);
    if (at >= 0) node.data.writeInt32BE(free[i], at);
  });
}

function cloneNode(node) {
  return { ...node, nameBytes: Buffer.from(node.nameBytes), data: Buffer.from(node.data), children: node.children ? node.children.map(cloneNode) : null };
}

// The group in `tree` matching `like` (same type and name), or else the
// stage's object group, where the game keeps most placed things.
function findGroup(tree, like) {
  let match = null, objectGroup = null, firstIdx = null;
  sceneBin.walk(tree, node => {
    if (!node.children) return;
    if (like && !match && node.type === like.type && node.nameBytes.equals(like.nameBytes)) match = node;
    if (!objectGroup && node.type === 'IdxGroup' && sceneBin.decodeName(node.nameBytes) === 'オブジェクトグループ') objectGroup = node;
    if (!firstIdx && node.type === 'IdxGroup') firstIdx = node;
  });
  return match || objectGroup || firstIdx || tree;
}
  // (a manager is a class named ...Manager, or ...ManagerB to D: the fruit boats' second kind, FruitsBoatManagerB)

function addManager(tree, sourceTree, name) {
  let exists = false;
  sceneBin.walk(tree, node => { if (!exists && /Manager[A-Z]?$/.test(node.type) && sceneBin.decodeName(node.nameBytes) === name) exists = true; });
  if (exists) return;
  let manager = null, managerParent = null;
  sceneBin.walk(sourceTree, (node, id) => {
    if (manager || !/Manager[A-Z]?$/.test(node.type) || sceneBin.decodeName(node.nameBytes) !== name) return;
    manager = node;
    managerParent = sceneBin.find(sourceTree, id.split('/').slice(0, -1).join('/'));
  });
  if (!manager) return;
  const parent = findGroup(tree, managerParent);
  parent.children.push(cloneNode(manager));
}

// The stage's ground: painted, with built and copied pieces' ground added.
// While a stage archive is built (buildArchive) its ground is asked for several times: built once.
let groundOfStage = null;  // project -> its ground, while buildArchive runs
function buildCollision(library, project) {
  if (groundOfStage?.has(project)) return groundOfStage.get(project);
  const ground = composeCollision(library, project);
  groundOfStage?.set(project, ground);
  return ground;
}
function composeCollision(library, project) {
  const built = stage.buildGround(library, project, SURFACES, SURFACE_DEFAULTS);
  if (built) return built;
  const col = library.files(project.base).get('map/map.col');
  if (!col) throw new Error('This stage has no ground file.');
  return Buffer.from(col);
}

// The stage's model with painted textures and built and copied pieces, or
// null when the project leaves it as it is.
// A level's stages built on the same stage with the same pieces (its episodes, mostly) have the same model:
// built once for the project's own objects (its models, pieces, textures and paint), so a level read again, or
// edited, is built again.
const stageModels = new WeakMap();  // the project's models -> Map(key -> model file)
const objectIds = new WeakMap();
let nextObjectId = 1;
const idOf = value => {
  if (!value || typeof value !== 'object') return String(value);
  if (!objectIds.has(value)) objectIds.set(value, nextObjectId++);
  return objectIds.get(value);
};
function buildModel(library, project) {
  if (!Array.isArray(project.models)) return stage.buildMap(library, project);
  const key = [idOf(library), project.base, Boolean(project.blank), idOf(project.texturePaint), idOf(project.textures), (project.pieces || []).map(idOf).join(',')].join('|');
  if (!stageModels.has(project.models)) stageModels.set(project.models, new Map());
  const built = stageModels.get(project.models);
  if (!built.has(key)) built.set(key, stage.buildMap(library, project));
  return built.get(key);
}

// The whole stage archive with the project in it, Yaz0-compressed as the game stores it.
function buildArchive(library, project) {
  groundOfStage = new WeakMap();
  try { return buildStageArchive(library, project); } finally { groundOfStage = null; }
}
function buildStageArchive(library, project) {
  const tree = archive.readTree(Buffer.from(library.unpacked(archiveFile(project.base))));
  const { tree: scene, needs, separate, rail } = buildScene(library, project);
  archive.treePut(tree, 'map/scene.bin', sceneBin.serialize(scene));
  if (rail) archive.treePut(tree, originalPath(tree, 'map/scene.ral'), rail);
  // in lower case: the game's archives find files by their lower-case names (JKRArchive::CArcName)
  for (const { slot, bmd, col } of separate) {
    archive.treePut(tree, `map/map/${slot.name.toLowerCase()}.bmd`, bmd);
    if (col) archive.treePut(tree, `map/map/${slot.name.toLowerCase()}.col`, col);
  }
  if (Object.keys(project.paint).length || stage.hasStageEdits(project)) archive.treePut(tree, 'map/map.col', buildCollision(library, project));
  const map = buildModel(library, project);
  if (map) archive.treePut(tree, originalPath(tree, 'map/map/map.bmd'), map);
  // a custom level's stage: its opening fly-in its own, not the stage's it's built on
  // (its episodes fly in; its sublevels, rooms of it, start straight away: none at all)
  if (project.levelFlyIn === 'fly') {
    const fly = flyInCamera(library, scene, project.flyIn);
    if (fly) archive.treePut(tree, originalPath(tree, 'map/camera/startcamera.bck'), fly);
  } else if (project.levelFlyIn === 'none') archive.treeRemove(tree, 'map/camera/startcamera.bck');
  const sea = stage.buildSea(library, project);
  if (sea) archive.treePut(tree, originalPath(tree, 'map/map/sea.bmd'), sea);
  // An emptied stage has no goop: the game draws its layers from ymap.ymp,
  // and stages without one (Gelato Beach) have none.
  if (project.blank) archive.treeRemove(tree, 'map/ymap.ymp');
  let copied = 0;
  for (const [sourceScene, files] of needs) {
    if (sourceScene === project.base) continue;
    const sourceTree = archive.readTree(library.unpacked(archiveFile(sourceScene)));
    for (const file of files) {
      if (archive.treeFile(tree, file)) continue;
      const found = archive.treeFile(sourceTree, file);
      if (!found) continue;
      archive.treePut(tree, originalPath(sourceTree, file), Buffer.from(found.file.data));
      copied++;
    }
  }
  raiseActiveEnemies(library, project, tree, scene);
  applyRetextures(tree, project.retextures);
  applyWires(tree, project.wires, Boolean(project.blank || project.emptyAll));
  applyMessages(tree, project.messages);
  // The level's own files (a character's model, a parameter file), over anything copied above
  for (const [file, data] of Object.entries(project.files || {})) archive.treePut(tree, originalPath(tree, file), Buffer.from(data, 'base64'));
  return { data: archive.yaz0Encode(archive.writeTree(tree)), copied };
}

// An enemy kind's parameters cap how many of it act at once (TEnemyManager::getActiveObjNum, the .prm's
// mSLActiveEnemyNum: Bianco Hills' Strollin' Stus 6); the rest stand still, never coming out of the ground.
// A level that places more of a kind than that gets its own copy of the parameters with the cap raised
// to how many there are (in the stage's map/params, which the game reads before params.szs).
function prmEntries(file) {
  const out = [];
  for (let at = 4, n = file.readUInt32BE(0), i = 0; i < n && at + 4 <= file.length; i++) {
    const length = file.readUInt16BE(at + 2), name = file.toString('latin1', at + 4, at + 4 + length), size = file.readUInt32BE(at + 4 + length);
    out.push({ name, at: at + 8 + length, size });
    at += 8 + length + size;
  }
  return out;
}
function raiseActiveEnemies(library, project, tree, scene) {
  const placed = new Set(project.added.map(a => String(a.type || '').toLowerCase()));
  if (!placed.size) return;
  const counts = new Map();
  sceneBin.walk(scene, node => { if (!node.children) counts.set(node.type.toLowerCase(), (counts.get(node.type.toLowerCase()) || 0) + 1); });
  let common = null;
  try { common = archive.rarc(library.read('data/params.szs')); } catch (_) { /* none to raise */ }
  const names = new Map();  // lower case -> as params.szs names it
  if (common) for (const file of common.keys()) if (/^enemy\/[^/]+\.prm$/i.test(file)) names.set(file.toLowerCase(), file);
  for (const [name, original] of names) {
    const stem = name.slice(6, -4);
    // the kinds placed that this file is for (hamukuri.prm: HamuKuri, HaneHamuKuri…), counted in the stage
    let count = 0;
    for (const [type, n] of counts) if (placed.has(type) && type.includes(stem)) count += n;
    if (!count) continue;
    const own = archive.treeFile(tree, `map/params/${name}`);
    const data = Buffer.from(own ? own.file.data : common.get(original));
    const entry = prmEntries(data).find(e => e.name === 'mSLActiveEnemyNum');
    if (!entry) continue;
    const read = { 1: () => data.readUInt8(entry.at), 2: () => data.readUInt16BE(entry.at), 4: () => data.readUInt32BE(entry.at) }[entry.size];
    if (!read || read() >= count) continue;
    const value = Math.min(count, 255);
    ({ 1: () => data.writeUInt8(value, entry.at), 2: () => data.writeUInt16BE(value, entry.at), 4: () => data.writeUInt32BE(value, entry.at) })[entry.size]();
    archive.treePut(tree, own ? originalPath(tree, `map/params/${name}`) : `map/params/${name}`, data);
  }
}

// How much of the game's limits the level uses: the stage model's vertex arrays and its ground hold
// at most 65,536 corners each (16-bit indexes); models in files of their own have their own.
const LIMIT = 0x10000;
function levelBudget(library, project) {
  const pick = usage => ({ positions: usage[9] || 0, normals: usage[10] || 0, colors: usage[11] || 0, uvs: usage[13] || 0 });
  const out = { limit: LIMIT, groundLimit: collisionFile.MAX_CORNERS, model: null, ground: 0, separate: [], waiting: [], slots: 0, error: null };
  try {
    const stats = {};
    if (!stage.buildMap(library, project, { stats })) {
      const data = library.files(project.base).get('map/map/map.bmd');
      if (data) Object.assign(stats, new (require('./bmd-edit').BmdEdit)(data).usage());
    }
    out.model = pick(stats);
  } catch (error) { out.error = error.message; }
  try { out.ground = buildCollision(library, project).readUInt32BE(0); } catch (error) { out.error ||= error.message; }
  try {
    const separate = stage.hasStageEdits(project) ? stage.buildSeparate(library, project, SURFACES) : [];
    out.separate = separate.map(({ model, stats, groundCorners }) => ({ id: model.id, label: model.label, ...pick(stats), ground: groundCorners }));
    out.slots = stage.freeSlots(library, project.base).length;
    const placed = new Set(separate.map(s => s.model.id));
    out.waiting = (project.models || []).filter(m => m.separate && !placed.has(m.id) && (project.pieces || []).some(p => p.kind === 'model' && p.ref === m.id)).map(m => m.label);
  } catch (error) { out.error ||= error.message; }
  return out;
}

// --- Playing a level in the game ---------------------------------------------------

// The game's stage table (data/stageArc.bin, a JDrama node tree like
// scene.bin): for each area, the scene archive each of its episodes loads.
function stageTable(library) {
  if (library.stageTableCache) return library.stageTableCache;
  const data = library.read('data/stageArc.bin');
  const text = at => { const n = data.readUInt16BE(at); return { value: data.toString('latin1', at + 2, at + 2 + n), end: at + 2 + n }; };
  const node = at => { const type = text(at + 6), name = text(type.end + 2); return { body: name.end, end: at + data.readUInt32BE(at) }; };
  const areas = [];
  const list = node(node(0).body + 4);
  for (let a = 0, at = list.body + 4, count = data.readUInt32BE(list.body); a < count; a++) {
    const table = node(at), episodes = [];
    for (let e = 0, entry = table.body + 4, n = data.readUInt32BE(table.body); e < n; e++) {
      const item = node(entry);
      episodes.push(text(item.body).value.toLowerCase().replace(/\.(arc|szs)$/, ''));
      entry = item.end;
    }
    areas.push(episodes);
    at = table.end;
  }
  return (library.stageTableCache = areas);
}

// The stage slot custom levels play in (the game's ext/levels/game/levels_game.cpp finds the same):
// the first area, the "scale" one by preference, whose episodes' scene files the disc doesn't have.
// { area, episodes } or null.
function levelSlot(library) {
  const areas = stageTable(library), onDisc = new Set(library.scenes().map(scene => scene.toLowerCase()));
  let found = null;
  areas.forEach((episodes, area) => {
    if (area === 15 || episodes.length < 2 || (found && found.scale)) return;
    if (episodes.some(scene => !scene || scene === 'none' || scene === 'option' || onDisc.has(scene.toLowerCase()))) return;
    const scale = episodes[0].startsWith('scale');
    if (!found || scale) found = { area, episodes: episodes.length, scale };
  });
  return found;
}
// The area and episode that load a scene (SMS_WARP takes them), or null.
function stageStart(library, scene) {
  const areas = stageTable(library);
  for (let area = 0; area < areas.length; area++) {
    const episode = areas[area].indexOf(scene.toLowerCase());
    if (episode >= 0) return { area, episode };
  }
  return null;
}

// The world each area belongs to (SMS_getShineStage's table): which line
// of the stage names its title card shows.
const SHINE_STAGES = [
  0, 1, 2, 3, 4, 5, 6, 6, 7, 8, 9, 1, 1, 5, 6, 1, 8, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 3, 8,
  4, 4, 5, 5, 5, 5, 5, 5, 6, 5, 7, 7, 8, 8, 2, 2, 3, 3, 5, 6, 9, 1, 1, 2, 6, 8, 5, 3, 9,
];

// A message bank (.bmg: INF1 entries, each a u32 offset into DAT1's text)
// with some messages replaced ({ index: text }) or all of them (`all`).
function setMessages(data, changes, all = null) {
  let inf = -1, dat = -1;
  for (let at = 0x20; at + 8 <= data.length; at += data.readUInt32BE(at + 4)) {
    const magic = data.toString('ascii', at, at + 4);
    if (magic === 'INF1') inf = at;
    if (magic === 'DAT1') dat = at;
    if (!data.readUInt32BE(at + 4)) break;
  }
  if (inf < 0 || dat < 0) throw new Error('The game\'s message file isn\'t one this editor can read.');
  const count = data.readUInt16BE(inf + 8), size = data.readUInt16BE(inf + 10), text = dat + 8, end = dat + data.readUInt32BE(dat + 4);
  const offsets = Array.from({ length: count }, (_, i) => data.readUInt32BE(inf + 16 + i * size));
  const sorted = [...new Set(offsets)].sort((a, b) => a - b);
  const original = offset => { const next = sorted.find(o => o > offset); return data.subarray(text + offset, next === undefined ? end : text + next); };
  const encode = value => Buffer.concat([Buffer.from(value, 'latin1'), Buffer.alloc(1)]);
  const out = Buffer.from(data.subarray(0, inf + data.readUInt32BE(inf + 4)));
  const parts = [Buffer.alloc(1)];  // offset 0: an empty message, as the game's files start
  let at = 1;
  offsets.forEach((offset, i) => {
    const bytes = all !== null ? encode(all) : i in changes ? encode(changes[i]) : original(offset);
    out.writeUInt32BE(at, inf + 16 + i * size);
    parts.push(bytes);
    at += bytes.length;
  });
  let body = Buffer.concat(parts);
  body = Buffer.concat([body, Buffer.alloc((32 - (body.length + 8) % 32) % 32)]);
  const head = Buffer.from(data.subarray(dat, dat + 8));
  head.writeUInt32BE(body.length + 8, 4);
  const file = Buffer.concat([out, head, body]);
  file.writeUInt32BE(file.length, 8);
  return file;
}

// The title card's text for a level played in the game: its name for the
// world's name, in capitals as the game writes them, and no episode name.
// Files inside common.szs, for the game's mod folder to put there.
function playTexts(library, project, start) {
  const common = archive.rarc(library.read('data/common.szs'));
  const name = project.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '').trim().toUpperCase().slice(0, 24) || 'MY LEVEL';
  const world = SHINE_STAGES[start.area] ?? 1;
  return {
    '2d/stagename.bmg': setMessages(common.get('2d/stagename.bmg'), { [world]: name }),
    '2d/scenarioname.bmg': setMessages(common.get('2d/scenarioname.bmg'), {}, ''),
  };
}

// A lower-case path with each part's letter case as its archive spells it.
function originalPath(tree, file) {
  let dir = tree.root;
  return file.split('/').map(part => {
    const entry = dir?.entries.find(e => (e.dir || e.file).name.toLowerCase() === part);
    if (entry?.dir) dir = entry.dir;
    return entry ? (entry.dir || entry.file).name : part;
  }).join('/');
}

module.exports = {
  raiseActiveEnemies, groundTest, wanderGraph,
  piecesInEpisode,
  stagePlan, Library, WORLDS, CATEGORIES, SURFACES, GROUND_TYPES, CAMERA_TYPES, CATALOG_VERSION, PROJECT_FORMAT, FLOOR_NORMAL, worldOf, sceneLabel, buildCatalog, loadLevel, cleanProject,
  buildScene, buildCollision, buildModel, buildArchive, stageTable, stageStart, levelSlot, playTexts, setMessages, readTransform, writeTransform, describe, categoryOf, labelOf, humanize, fitManagers,
  paintNpc, parseNpcLook, NPC_TYPES, retexturable, applyRetextures, growCollisionPools, levelBudget, setSun, applyWires, wireCube, resolvePremade, applyMessages, resourcesFor,
};
