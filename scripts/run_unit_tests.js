#!/usr/bin/env node
'use strict';

const { spawn } = require('child_process');
const path = require('path');

// Same lookup as the server (backend/rPlumberProcess.js): RSCRIPT_PATH, then
// RSCRIPT, then Rscript on PATH.
function findRscript() {
  return (process.env.RSCRIPT_PATH || process.env.RSCRIPT || '').trim() || 'Rscript';
}

const rscript = findRscript();
const testScript = path.join(__dirname, '..', 'r-backend', 'tests', 'test_units.R');

console.log(`[R Unit Tests] Using Rscript at: ${rscript}`);

const rProc = spawn(rscript, [testScript], { stdio: 'inherit' });

rProc.on('close', (code) => {
  if (code !== 0) {
    console.error(`[R Unit Tests] Failed with exit code ${code}`);
    process.exit(code);
  } else {
    console.log(`[R Unit Tests] Passed!`);
    process.exit(0);
  }
});
rProc.on('error', (err) => {
  console.error(`[R Unit Tests] Error spawning Rscript: ${err.message}`);
  process.exit(1);
});
