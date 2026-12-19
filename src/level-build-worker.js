'use strict';
// Builds a World editor level's folder (level-folder.js) off the launcher's main thread, from the player's own disc.
const { parentPort, workerData } = require('node:worker_threads');
const world = require('./world');
const { writeLevelFolder } = require('./level-folder');

try {
  const { rom, project, slot, dir } = workerData;
  const written = writeLevelFolder(new world.Library(rom), project, slot, dir, (done, total) => parentPort.postMessage({ progress: { done, total } }));
  parentPort.postMessage({ written });
} catch (error) {
  parentPort.postMessage({ error: error.message || String(error) });
}
