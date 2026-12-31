// Runs the monitor in the background and starts it again if it crashes or freezes.
// It ends only when you press Stop in the monitor (exit code 0) or another copy is already running (3).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4599);
const CHECK_EVERY = Number(process.env.CHECK_EVERY || 20_000);
const LOG = process.env.LOTUS_LOG || path.join(HERE, 'monitor.log');
const MAX_LOG = 500_000;

function log(text) {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > MAX_LOG) fs.renameSync(LOG, LOG + '.old');
    fs.appendFileSync(LOG, `${new Date().toLocaleString()}  ${text.trimEnd()}\n`);
  } catch { /* a log problem must never stop the monitor */ }
}

let quickExits = 0;
function start() {
  const began = Date.now();
  const child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { cwd: HERE, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => log(String(d)));
  child.stderr.on('data', d => log(String(d)));

  let misses = 0;
  const check = setInterval(async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/state`, { signal: AbortSignal.timeout(Math.min(8_000, CHECK_EVERY)) });
      await res.arrayBuffer();
      misses = 0;
    } catch {
      if (++misses >= 3) { log('The monitor stopped answering. Restarting it.'); child.kill('SIGKILL'); }
    }
  }, CHECK_EVERY);

  child.on('error', e => log(`Could not start: ${e.message}`));
  child.on('close', code => {
    clearInterval(check);
    if (code === 0) { log('Stopped by you.'); process.exit(0); }
    if (code === 3) { log('Another copy is already running.'); process.exit(3); }
    quickExits = Date.now() - began < 60_000 ? quickExits + 1 : 0;
    const wait = Math.min(60_000, 1_000 * 2 ** quickExits);   // back off if it keeps failing
    log(`The monitor closed unexpectedly (code ${code}). Starting again in ${wait / 1000} seconds.`);
    setTimeout(start, wait);
  });
}
start();
