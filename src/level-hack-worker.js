'use strict';
// Installs a level patch (level-hack.js) off the launcher's main thread: it reads and writes a whole disc.
const { parentPort, workerData } = require('node:worker_threads');
const { build } = require('./level-hack');

try {
  parentPort.postMessage({ built: build(workerData, (percent, stages) => parentPort.postMessage({ percent, stages })) });
} catch (error) {
  parentPort.postMessage({ error: error.message || String(error), code: error.code });
}
