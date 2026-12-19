'use strict';
// Brings a Source engine map (.bsp) over as a World editor level (bsp-import.js) off the main thread.
const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const bspImport = require('./bsp-import');

try {
  const { level, stats } = bspImport.convert(fs.readFileSync(workerData.file), workerData.options);
  parentPort.postMessage({ level, stats });
} catch (error) {
  parentPort.postMessage({ error: error.message || String(error) });
}
