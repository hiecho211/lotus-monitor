// Lotus mining monitor. Read-only: it only sends GETs to the pool and lookups to the explorer.
// If you connected Telegram, it also sends your alerts to your own bot.
// Run: node server.mjs   then open http://localhost:4599
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { branchRoot, decodeAddress } from './lotus-address.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4599);
const POOL = process.env.LOTUS_POOL || 'https://mainnet.lotus.net/pool';
const EXPLORER = process.env.LOTUS_EXPLORER || 'https://explorer.lotus.net/api/v1/explorer';
const DATA = process.env.LOTUS_DATA || path.join(HERE, 'data.json');
const POOL_EVERY = Number(process.env.POOL_EVERY || 10_000);
const CHAIN_EVERY = Number(process.env.CHAIN_EVERY || 15_000);
const MATURITY = 100;               // blocks before a mining reward can be spent
const SAMPLE_LIMIT = 8640;          // about 24 hours at one sample per 10 s
const SLACK = 10 * 60_000;          // allowance for clock differences between miners, pool and chain
const EXTENSION = 'chrome-extension://ccpognlimilpiefobldaohddeepfpjem'; // set by "key" in chrome-extension/manifest.json
const IDLE_AFTER = 10 * 60_000;     // no new share for this long = worker looks stopped

const STOP_CONFIRM = Number(process.env.STOP_CONFIRM || 60_000); // mining must look stopped for this long before the alert
const TROUBLE_AFTER = Number(process.env.TROUBLE_AFTER || 3 * 60_000); // pool trouble must last this long before the alert
const SUMMARY_HOUR = Number(process.env.SUMMARY_HOUR || 21);   // the daily Telegram summary goes out at this hour
const KEEP_DAYS = 60;
const BACKUPS = path.join(path.dirname(DATA), 'backups');
const TELEGRAM_FILE = process.env.LOTUS_TELEGRAM || path.join(path.dirname(DATA), 'telegram.json'); // written by connect-telegram.mjs
const TELEGRAM_API = process.env.TELEGRAM_API || 'https://api.telegram.org';
// Optional second backup folder, best on another drive: put its full path in second-backup.txt.
const BACKUPS_2 = process.env.LOTUS_BACKUP2 ?? (() => { try { return fs.readFileSync(path.join(HERE, 'second-backup.txt'), 'utf8').replace(/^\uFEFF/, '').trim(); } catch { return ''; } })();
const BACKUP_EVERY = 60 * 60_000;   // today's backup is refreshed this often
const BACKUP_DAYS = 14;             // one file per day, this many are kept

const SWITCH_AFTER = Number(process.env.SWITCH_AFTER || 2 * 60_000); // follow a new payout address once the old miner is this quiet

// ---------- saved state ----------
const saved = {
  address: '', worker: '', workers: {}, blocks: {}, payouts: [], finds: [], events: [], samples: [], scanned: false, autoConnect: false,
  days: {},      // per local day: time watched and mined, work done, shares
  watch: [],     // [from, to] periods in which the pool was being watched, used for pool luck
  lastPollAt: 0, summaryDay: '',
  outbox: [],    // Telegram alerts not sent yet
  earlier: {},   // history of payout addresses followed before, by address
};
const backupFiles = (dir = BACKUPS) => {   // newest first
  try { return fs.readdirSync(dir).filter(f => /^data-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().reverse(); } catch { return []; }
};
function restoreBackup() {
  const all = [BACKUPS, BACKUPS_2].filter(Boolean).flatMap(dir => backupFiles(dir).map(f => ({ dir, f })));
  for (const { dir, f } of all.sort((a, b) => b.f.localeCompare(a.f))) {   // newest day first, this folder before the other drive
    try { Object.assign(saved, JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); return path.join(dir, f); } catch { /* try an older one */ }
  }
  return null;
}
try { Object.assign(saved, JSON.parse(fs.readFileSync(DATA, 'utf8'))); }
catch (e) {
  if (e instanceof SyntaxError) {   // damaged file: keep it aside and go back to the newest good backup
    const aside = DATA.replace(/\.json$/, "") + "-damaged-" + Date.now() + ".json";
    fs.renameSync(DATA, aside);
    const from = restoreBackup();
    console.error("The saved history was damaged. It was kept as " + aside + (from ? " and the backup " + from + " was restored." : " and a new one was started."));
  } else if (e.code !== "ENOENT") { console.error("Could not read " + DATA + ": " + e.message); process.exit(1); }
}

function save() {
  fs.writeFileSync(DATA + '.tmp', JSON.stringify(saved));
  fs.renameSync(DATA + '.tmp', DATA);
  backup();
}

const dayKey = t => { const d = new Date(t), two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
let lastBackup = 0;
const backupState = { at: 0, second: 0, error: null };
function backup() {
  if (!saved.address || Date.now() - lastBackup < BACKUP_EVERY) return;
  lastBackup = Date.now();
  backupState.error = null;
  for (const dir of [BACKUPS, BACKUPS_2].filter(Boolean)) {
    try {
      const file = path.join(dir, `data-${dayKey(Date.now())}.json`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(saved));
      fs.renameSync(file + '.tmp', file);
      for (const old of backupFiles(dir).slice(BACKUP_DAYS)) fs.unlinkSync(path.join(dir, old));
      backupState[dir === BACKUPS ? 'at' : 'second'] = Date.now();
    } catch (e) {   // must never stop the monitor
      backupState.error = `Could not back up the history to ${dir}: ${e.message}`;
      console.error(backupState.error);
    }
  }
}

// Older versions listed every address on its own line. Keep one line per block.
{
  const amount = /^Block (\d+) paid you(?:r earlier address \S+)? ([\d,]+) XPI\.$/, byBlock = {};
  saved.events = saved.events.reverse().filter(e => {   // oldest first, so the first line is the one that stays
    const m = e.kind === 'paid' && e.text.match(amount);
    if (!m) return true;
    const xpi = Number(m[2].replaceAll(',', '')), first = byBlock[m[1]];
    if (!first) { byBlock[m[1]] = { e, xpi }; return true; }
    first.xpi += xpi;
    first.e.text = paidText(m[1], first.xpi);
    return false;
  }).reverse();
}
function paidText(height, xpi) { return `Block ${height} paid you ${Math.round(xpi).toLocaleString('en-US')} XPI.`; }

const live = { pool: null, worker: null, tip: null, poolError: null, chainError: null, poolAt: 0, chainAt: 0, other: null, bits: 0, owed: {}, owedError: null };

// Moves to another payout address. The history of the old one is kept and comes back if you return to it.
function switchAddress(address) {
  const { worker, workers, payouts, finds, samples, scanned } = saved;
  if (saved.address) saved.earlier[saved.address] = { worker, workers, payouts, finds, samples, scanned };
  const back = saved.earlier[address];
  delete saved.earlier[address];
  Object.assign(saved, { worker: '', workers: {}, payouts: [], finds: [], samples: [], scanned: false }, back, { address });
  live.worker = null;
  live.tip = null;   // read this address's payouts again
  lastBackup = 0;    // back up the new address list at the next save
}
const short = address => `${address.slice(0, 10)}…${address.slice(-6)}`;
const isQuiet = w => !w || Date.now() - lastSign(w) > SWITCH_AFTER;
// The extension repeats itself every minute, so an older report means that wallet page is gone.
const otherNow = () => live.other && live.other.address !== saved.address && Date.now() - live.other.at < 3 * 60_000 ? live.other : null;

function addEvent(kind, key, text, paid) {
  if (saved.events.some(e => e.key === key)) return;
  saved.events.unshift({ kind, key, text, at: Date.now() });
  saved.events.length = Math.min(saved.events.length, 200);
  console.log(`[${new Date().toLocaleTimeString()}] ${text}`);
  if (kind !== 'pool' && telegram()) {
    saved.outbox.push({ kind, text, ...paid });
    saved.outbox = saved.outbox.slice(-100);
  }
}

// ---------- Telegram ----------
// Read each time, so connecting or deleting telegram.json works without a restart.
function telegram() {
  try { const t = JSON.parse(fs.readFileSync(TELEGRAM_FILE, 'utf8')); return t.token && t.chat ? t : null; } catch { return null; }
}
const ICON = { trouble: '⚠️', poolok: '✅', summary: '📊', stopped: '⚠️', mine: '🎉', address: 'ℹ️', paid: '💰' };
function telegramText(batch) {
  const lines = batch.filter(e => e.kind !== 'paid').map(e => `${ICON[e.kind] || ''} ${e.text}`);
  const blocks = {};   // one line per block, however many of your addresses it paid
  for (const e of batch.filter(e => e.kind === 'paid')) {
    const b = blocks[e.height] ??= { xpi: 0, count: 0 };
    b.xpi += e.xpi; b.count += e.count;
  }
  for (const [height, b] of Object.entries(blocks)) {
    lines.push(`${ICON.paid} Block ${height} paid you ${Math.round(b.xpi).toLocaleString('en-US')} XPI${b.count > 1 ? ` across ${b.count} addresses` : ''}.`);
  }
  return lines.join('\n').slice(0, 4000);
}
let sending = false, telegramRetry = 0, telegramError = null;
async function flushTelegram() {
  if (sending || !saved.outbox.length || Date.now() < telegramRetry) return;
  const t = telegram();
  if (!t) { saved.outbox = []; return; }
  sending = true;
  const batch = [...saved.outbox];
  let problem = null;
  try {
    const res = await fetch(`${TELEGRAM_API}/bot${t.token}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({ chat_id: t.chat, text: telegramText(batch) }),
    });
    if (!res.ok) problem = [401, 403, 404].includes(res.status) ? 'Telegram refused the bot. Run "2 - Connect Telegram" again.' : `Telegram answered HTTP ${res.status}.`;
  } catch { problem = 'Telegram could not be reached.'; }   // never log the request itself, it contains the token
  if (problem) telegramRetry = Date.now() + 60_000;   // kept and tried again
  else saved.outbox = saved.outbox.filter(e => !batch.includes(e));
  if (problem && problem !== telegramError) console.error(problem + ' The alert will be sent again.');
  telegramError = problem;
  sending = false;
}
setInterval(flushTelegram, 5_000);

// ---------- upstream requests ----------
async function getJson(url, body) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(12_000),
    ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
  return res.json();
}
const explorer = async (route, body) => (await getJson(EXPLORER + route, body)).data;

// ---------- pool ----------
async function workerStats(id) {
  const stats = await getJson(`${POOL}/stats?worker=${encodeURIComponent(id)}`);
  if (stats.worker_id !== id) throw new Error('The pool returned stats for a different worker.');
  return stats;
}

function recordWorker(label, stats, now) {
  const w = saved.workers[label] ??= newWorker(now);
  if (stats.nonce_prefix > 0) w.prefix = stats.nonce_prefix;
  if (stats.accepted_shares > w.shares) w.lastActive = now;
  const day = today(now), since = (count, before) => count >= before ? count - before : count;   // the pool may have started over
  day.accepted += since(stats.accepted_shares, w.shares);
  day.rejected += since(stats.rejected_shares, w.rejected ?? stats.rejected_shares);
  w.rejected = stats.rejected_shares;
  w.shares = stats.accepted_shares;
  // The pool forgets its counters when it restarts, so each find is recorded here for good.
  for (let n = w.count; n < stats.worker_blocks_found; n++) {
    saved.finds.push({ prefix: w.prefix, after: w.lastPoll ? w.lastPoll - SLACK : 0, before: now + SLACK, id: null });
    addEvent('mine', `found:${label}:${now}:${n}`, 'You found a block! The pool credited it to your worker.');
  }
  w.count = stats.worker_blocks_found;
  w.lastPoll = now;
}
const newWorker = now => ({ firstSeen: now, lastPoll: 0, lastActive: 0, prefix: 0, count: 0, shares: 0, rejected: 0 });
const lastSign = w => Math.max(w.lastActive, w.firstSeen);

async function pollPool() {
  const address = saved.address;
  const label = saved.worker;
  const pool = await getJson(`${POOL}/stats`);
  // The pool reports unpaid work per address, so this is useful even without a worker name.
  const worker = address ? await workerStats(label ? `${address}.${label}` : address) : null;
  // Keep watching workers that were just replaced or run in another tab, so their finds still count.
  const others = Object.keys(saved.workers).filter(l => l !== label && Date.now() - lastSign(saved.workers[l]) < IDLE_AFTER).slice(-5);
  const otherStats = await Promise.all(others.map(l => workerStats(`${address}.${l}`)));
  if (address !== saved.address || label !== saved.worker) return; // changed while we were asking
  const now = Date.now();
  live.pool = pool;
  live.worker = worker;
  live.poolAt = now;

  if (worker && label) recordWorker(label, worker, now);
  others.forEach((l, i) => recordWorker(l, otherStats[i], now));
  saved.samples.push([
    now,
    label && worker ? Math.round(worker.estimated_hashrate) : null,
    Math.round(pool.pool_hashrate),
  ]);
  if (saved.samples.length > SAMPLE_LIMIT) saved.samples.splice(0, saved.samples.length - SAMPLE_LIMIT);
  recordDay(now, worker && label ? worker.estimated_hashrate : 0, pool.pool_hashrate);
  await followNewAddress();
  checkStopped();
}

// ---------- daily record ----------
const today = now => saved.days[dayKey(now)] ??= { watched: 0, mined: 0, hashes: 0, poolHashes: 0, expected: 0, accepted: 0, rejected: 0 };
function recordDay(now, rate, poolRate) {
  const ms = now - saved.lastPollAt;
  saved.lastPollAt = now;
  if (!(ms > 0 && ms <= 60_000) || !saved.watch.length) { saved.watch.push([now, now]); return; }   // the monitor or the PC was off
  saved.watch.at(-1)[1] = now;
  const day = today(now), sec = ms / 1000;
  day.watched += ms;
  if (live.bits) day.expected += poolRate * sec / expectedHashes(live.bits);
  if (rate > 0 && !isStopped(now)) { day.mined += ms; day.hashes += rate * sec; day.poolHashes += poolRate * sec; }
  for (const old of Object.keys(saved.days).sort().slice(0, -KEEP_DAYS)) delete saved.days[old];
  saved.watch = saved.watch.filter(([, to]) => to > now - KEEP_DAYS * 86_400_000);
  sendSummary(now);
}

const allPayouts = () => [saved, ...Object.values(saved.earlier)].flatMap(e => e.payouts || []);
function dailyRecord() {
  const paid = {};
  for (const p of allPayouts()) {
    const block = saved.blocks[p.height];
    if (block) paid[dayKey(block.time)] = (paid[dayKey(block.time)] || 0) + Number(p.atoms);
  }
  return [...new Set([...Object.keys(saved.days), ...Object.keys(paid)])].sort().reverse().slice(0, 14).map(day => {
    const d = saved.days[day];
    return {
      day, paidAtoms: paid[day] || 0, watched: d?.watched ?? null, mined: d?.mined ?? null,
      hashrate: d?.mined ? d.hashes / (d.mined / 1000) : null, share: d?.poolHashes ? d.hashes / d.poolHashes : null,
      rejectRate: d && d.accepted + d.rejected > 0 ? d.rejected / (d.accepted + d.rejected) : null,
    };
  });
}

// Blocks the pool found while it was watched, against what its speed predicted for the same time.
function poolLuck() {
  const watched = t => saved.watch.some(([from, to]) => t >= from && t <= to);
  return {
    found: Object.values(saved.blocks).filter(b => b.pool && watched(b.time)).length,
    expected: Object.values(saved.days).reduce((sum, d) => sum + d.expected, 0),
    watched: Object.values(saved.days).reduce((sum, d) => sum + d.watched, 0),
  };
}

function sendSummary(now) {
  const key = dayKey(now);
  if (new Date(now).getHours() < SUMMARY_HOUR || saved.summaryDay === key || !live.tip || !telegram()) return;
  saved.summaryDay = key;
  const d = dailyRecord().find(d => d.day === key);
  const parts = [`mined ${((d?.mined || 0) / 3600_000).toFixed(1)} hours`, `paid ${Math.round((d?.paidAtoms || 0) / 1e6).toLocaleString('en-US')} XPI`];
  if (d?.hashrate) parts.push(`average speed ${(d.hashrate / 1e9).toFixed(2)} GH/s`, `${(d.share * 100).toFixed(1)}% of the pool`);
  if (d?.rejectRate != null) parts.push(`${(d.rejectRate * 100).toFixed(1)}% of shares rejected`);
  saved.outbox.push({ kind: 'summary', text: `Today so far: ${parts.join(', ')}.` });
}

// ---------- pool trouble ----------
const troubles = {};
function watchFor(name, bad, text, fixed) {
  const now = Date.now();
  if (!bad) {
    if (troubles[name]?.alerted) addEvent('poolok', `ok:${name}:${now}`, fixed);
    delete troubles[name];
    return;
  }
  const t = troubles[name] ??= { since: now, alerted: false };
  if (t.alerted || now - t.since < TROUBLE_AFTER) return;
  t.alerted = true;
  addEvent('trouble', `trouble:${name}:${t.since}`, text(new Date(t.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
}
function checkTrouble() {
  watchFor('down', !!live.poolError, since => live.chainError
    ? `Neither the pool nor the explorer has answered since ${since}. Your internet may be down. Your mining can't be checked until it is back.`
    : `The pool has not answered properly since ${since}. Your mining can't be checked until it is back.`, 'The pool is answering again.');
  if (live.poolError || !live.pool) return;   // the rest needs fresh pool data
  const { enabled, payout_ready: ready, payout_error: error, block_held: held } = live.pool;
  watchFor('payout', enabled === false || ready === false || !!error,
    since => `The pool has reported a payout problem since ${since}${error ? ': ' + String(error).slice(0, 150) : '.'}`, 'The pool no longer reports a payout problem.');
  watchFor('held', held === true, since => `The pool has been holding back a block since ${since}. Its payout may be late.`, 'The pool is no longer holding back a block.');
}
setInterval(checkTrouble, 5_000);

// Earlier addresses are still owed for work they did.
async function pollOwed() {
  const owed = {};
  for (const a of Object.keys(saved.earlier)) {
    const s = await workerStats(a);
    owed[a] = { weight: Number(s.unpaid_weight), next: Number(s.expected_payment_sats) };
  }
  live.owed = owed;
}

// Stopped: no share for a while, or the pool has already dropped a worker that was sending shares.
function isStopped(now = Date.now()) {
  const tracked = saved.workers[saved.worker], worker = live.worker;
  return !!(saved.worker && tracked && (now - lastSign(tracked) > IDLE_AFTER
    || (tracked.lastActive && worker && worker.nonce_prefix === 0 && now - tracked.lastActive > 90_000)));
}

// One alert per stop. The short wait avoids false alarms after a wallet reload, a restart or PC sleep.
let stop = null;
function checkStopped() {
  const last = saved.workers[saved.worker]?.lastActive;
  if (!last || otherNow() || !isStopped()) { stop = null; return; }
  const key = `stopped:${saved.worker}:${last}`;
  if (stop?.key !== key) stop = { key, since: Date.now() };
  if (Date.now() - stop.since < STOP_CONFIRM) return;
  const at = new Date(last).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  addEvent('stopped', key, `Mining stopped. The last share arrived ${at}. Open your wallet and press Start mining.`);
}

// The wallet reported a different payout address. Follow it once it is really mining and the old miner has stopped.
async function followNewAddress() {
  const other = otherNow();
  if (!other || !isQuiet(saved.workers[saved.worker])) return;
  const from = saved.address;
  const stats = await workerStats(`${other.address}.${other.worker}`);
  if (!stats.accepted_shares || saved.address !== from || other !== live.other) return;
  switchAddress(other.address);
  saved.worker = other.worker;
  live.worker = stats;
  live.other = null;
  recordWorker(other.worker, stats, Date.now());
  addEvent('address', `address:${other.address}:${Date.now()}`, `Your wallet now mines to ${short(other.address)}. The monitor follows it and kept the history of ${short(from)}.`);
  save();
  runChain();
}

// ---------- chain ----------
// A pool block pays the operator address twice (its commission and the network's own share).
// A solo block pays it once.
async function inspectBlock(item, operatorRoot, poolHeights) {
  const height = Number(item.height);
  const block = { id: item.block_id, height, time: Number(item.time) * 1000, pool: false, prefix: null };
  if (poolHeights) {
    block.pool = poolHeights.has(height);
  } else {
    const txs = await explorer(`/blocks/${item.block_id}/transactions`);
    const coinbase = txs.items.find(t => t.location.tx_index === '0');
    const outputs = Number(coinbase.output_count);
    if (outputs >= 3) {
      const last = await Promise.all([outputs - 2, outputs - 1].map(i => explorer(`/outputs/${coinbase.txid}/${i}`)));
      block.pool = last.every(o => o.branches[0] === operatorRoot);
    }
  }
  if (block.pool) {
    const full = await explorer(`/blocks/by-height/${height}`);
    if (full.block_id !== item.block_id) throw new Error('The chain changed while reading it. Retrying.');
    block.prefix = Number(BigInt(full.header.nonce) >> 40n); // top 24 bits = pool worker number
  }
  return block;
}

// A block from outside the pool pays its finder in the first output. The chain stores only a fingerprint
// (hash) of that address, so the same finder can be recognised but the address itself is not visible.
async function pollPayees() {
  const missing = Object.values(saved.blocks).sort((a, b) => b.height - a.height).slice(0, 100)
    .filter(b => !b.pool && b.payee === undefined).slice(0, 10);   // a few at a time to go easy on the explorer
  for (const b of missing) {
    const txs = await explorer(`/blocks/${b.id}/transactions`);
    const coinbase = txs.items.find(t => t.location.tx_index === '0');
    b.payee = Number(coinbase.output_count) === 2 ? (await explorer(`/outputs/${coinbase.txid}/0`)).branches[0] : null;
  }
}

// Every block reward ever paid to one address, newest first.
async function rewardsTo(root) {
  const found = [];
  let cursor;
  do {
    const page = await explorer('/branches/outputs', { any_branch: [root], page_size: '64', ...(cursor && { cursor }) });
    for (const { record: r } of page.items) {
      if (r.creation?.tx_index !== '0' || r.has_token || r.is_burn) continue;
      found.push({ height: Number(r.creation.height), txid: r.txid, out: r.out_idx, atoms: r.value, spent: !!r.spend });
    }
    cursor = page.next_cursor;
  } while (cursor);
  return found.sort((a, b) => b.height - a.height);
}

// Shortcut for the first scan of a young chain: a few pages instead of several requests per block.
async function findPoolHeights(operatorRoot) {
  const count = {};
  for (const r of await rewardsTo(operatorRoot)) count[r.height] = (count[r.height] || 0) + 1;
  return new Set(Object.keys(count).filter(h => count[h] >= 2).map(Number));
}

async function pollChain() {
  if (!live.pool) return;
  const status = await getJson(`${EXPLORER}/status`);
  const tip = { height: Number(status.indexed_anchor.height), id: status.indexed_anchor.block_id };
  const sameTip = live.tip?.id === tip.id && saved.scanned === saved.address;
  if (!sameTip) {
    const address = saved.address;
    const operatorRoot = branchRoot(live.pool.operator_address);
    const page = await explorer('/blocks?page_size=100');
    const queue = page.items.filter(b => saved.blocks[b.height]?.id !== b.block_id);
    const fresh = [];
    const poolHeights = queue.length > 10 && tip.height < 3000 ? await findPoolHeights(operatorRoot) : null;
    await Promise.all([1, 2, 3].map(async () => {
      while (queue.length) fresh.push(await inspectBlock(queue.shift(), operatorRoot, poolHeights));
    }));
    const payouts = address ? await rewardsTo(branchRoot(address)) : [];
    // Earlier addresses can still be paid for work they did.
    const earlier = [], toRead = Object.keys(saved.earlier);
    await Promise.all([1, 2, 3].map(async () => {   // every address, a few at a time to go easy on the explorer
      while (toRead.length) { const a = toRead.shift(); earlier.push([a, await rewardsTo(branchRoot(a))]); }
    }));
    if (address !== saved.address) return;
    const firstScan = saved.scanned !== address;
    for (const b of fresh) saved.blocks[b.height] = b;
    // Drop blocks that a chain reorganisation removed.
    for (const h of Object.keys(saved.blocks)) if (Number(h) > tip.height) delete saved.blocks[h];
    const known = new Set(saved.payouts.map(p => `${p.txid}:${p.out}`));
    saved.payouts = payouts;
    const news = [];   // payouts that were not there before, from all addresses
    // Work already on the chain at first launch is history, not news.
    if (!firstScan) {
      for (const b of fresh.filter(b => b.pool).sort((a, b) => a.height - b.height)) {
        const paid = [payouts, ...earlier.map(([, list]) => list)].some(list => list.some(p => p.height === b.height));
        addEvent('pool', `pool:${b.id}`, `The pool found block ${b.height} (worker #${b.prefix}).${paid ? '' : ' You were not in this payout.'}`);
      }
      news.push(...payouts.filter(p => !known.has(`${p.txid}:${p.out}`)));
    }
    for (const [a, list] of earlier) {
      const old = saved.earlier[a];
      if (!old) continue;
      const had = new Set((old.payouts || []).map(p => `${p.txid}:${p.out}`));
      if (old.scanned === a) news.push(...list.filter(p => !had.has(`${p.txid}:${p.out}`)));
      old.payouts = list;
      old.scanned = a;
    }
    for (const height of [...new Set(news.map(p => p.height))].sort((a, b) => a - b)) {   // one alert per block
      const parts = news.filter(p => p.height === height), xpi = parts.reduce((sum, p) => sum + Number(p.atoms) / 1e6, 0);
      addEvent('paid', `paid:${parts[0].txid}:${parts[0].out}`, paidText(height, xpi), { height, xpi, count: parts.length });
    }
    saved.scanned = address;
    const latest = await explorer(`/blocks/by-height/${tip.height}`);
    if (address !== saved.address) return;
    tip.bits = Number(latest.header.bits);
    tip.reward = Number(latest.totals.reward_atoms);
    live.tip = tip;
    live.bits = tip.bits;
    runOwed();
  }
  matchFinds();
  live.chainAt = Date.now();
}

// The pool says that I found a block. The nonce prefix and time say which one.
const allFinds = () => [saved, ...Object.values(saved.earlier)].flatMap(e => e.finds || []);
function matchFinds() {
  const finds = allFinds();
  const claimed = new Set(finds.map(f => f.id));
  const blocks = Object.values(saved.blocks).sort((a, b) => b.height - a.height);
  for (const f of finds.filter(f => !f.id)) {
    const hit = blocks.find(b => b.pool && b.prefix === f.prefix && b.time >= f.after && b.time <= f.before && !claimed.has(b.id));
    if (hit) { f.id = hit.id; claimed.add(hit.id); }
  }
}
const wasTracked = time => Object.values(saved.workers)
  .some(w => w.prefix && time >= w.firstSeen && time <= w.lastActive + IDLE_AFTER);

function expectedHashes(bits) {
  const exponent = bits >>> 24;
  const target = BigInt(bits & 0x7fffff) << BigInt(8 * (exponent - 3));
  return Number((1n << 256n) / (target + 1n));
}

function snapshot() {
  const { pool, worker, tip } = live;
  const now = Date.now();
  const tracked = saved.workers[saved.worker];
  const blocks = Object.values(saved.blocks).sort((a, b) => b.height - a.height);
  const mine = new Set(allFinds().map(f => f.id));
  const everyPayout = allPayouts();
  const blocksLeft = p => tip ? Math.max(0, p.height + MATURITY - (tip.height + 1)) : null;
  const unspent = everyPayout.filter(p => !p.spent), locked = unspent.filter(p => blocksLeft(p) !== 0);
  const atoms = list => list.reduce((sum, p) => sum + Number(p.atoms), 0);
  const paidByHeight = {};   // all your addresses together
  for (const p of everyPayout) paidByHeight[p.height] = (paidByHeight[p.height] || 0) + Number(p.atoms);

  // A quarter of each block goes to the network itself. The pool fee comes out of the rest.
  let split = null, pending = null;
  if (pool && tip) {
    const total = tip.reward, network = total / 4, fee = (total - network) * pool.operator_fee_bps / 10_000;
    split = { total, network, fee, miners: total - network - fee };
  }
  if (split && worker) {
    // Same estimate as the wallet: each pool block pays out the oldest 1/8 of all unpaid work.
    const slice = Number(pool.unpaid_weight) / 8;
    pending = slice > 0 ? Number(worker.unpaid_weight) / slice * split.miners : 0;
  }
  const owed = Object.keys(saved.earlier).map(a => live.owed[a]);
  const owedKnown = owed.every(Boolean);
  let pendingAll = pending, nextAll = worker ? Number(worker.expected_payment_sats) : 0;
  if (pending !== null && owedKnown) {
    const slice = Number(pool.unpaid_weight) / 8;
    if (slice > 0) pendingAll += owed.reduce((sum, o) => sum + o.weight, 0) / slice * split.miners;
    nextAll += owed.reduce((sum, o) => sum + o.next, 0);
  }
  const work = tip ? expectedHashes(tip.bits) : null;
  const myRate = saved.worker && worker ? worker.estimated_hashrate : null;
  const minedAtoms = saved.payouts.reduce((sum, p) => sum + Number(p.atoms), 0);

  return {
    now,
    address: saved.address,
    worker: saved.worker,
    autoConnect: saved.autoConnect,
    extensionAt: live.extensionAt ?? null,
    telegram: { on: !!telegram(), error: telegramError },
    otherAddress: otherNow()?.address ?? null,
    earlier: Object.entries(saved.earlier).filter(([, e]) => e.payouts?.length || e.finds?.length).reverse().map(([address, e]) => ({
      address, payouts: e.payouts.length, found: e.finds?.length || 0, paidAtoms: e.payouts.reduce((sum, p) => sum + Number(p.atoms), 0),
    })),
    // Everything ever paid, to the current address and all earlier ones.
    total: {
      paidAtoms: atoms(everyPayout), payouts: everyPayout.length, spendableAtoms: atoms(unspent) - atoms(locked), lockedAtoms: atoms(locked),
      nextUnlock: locked.length && tip ? Math.min(...locked.map(blocksLeft)) : null,
      pendingAtoms: pendingAll, nextAtoms: nextAll, pendingComplete: owedKnown,
    },
    rewards: Object.values(everyPayout.reduce((by, p) => {   // one row per block, all addresses together
      const r = by[p.height] ??= { height: p.height, atoms: 0, count: 0, spent: 0, blocksLeft: blocksLeft(p) };
      r.atoms += Number(p.atoms); r.count++; if (p.spent) r.spent++;
      return by;
    }, {})).sort((a, b) => b.height - a.height),
    backup: { at: backupState.at, second: backupState.second, secondFolder: BACKUPS_2, error: backupState.error },
    days: dailyRecord(),
    today: dayKey(now),
    luck: poolLuck(),
    troubles: Object.keys(troubles).filter(k => troubles[k].alerted),
    workerIdle: isStopped(now),
    workerUnknown: !!(saved.worker && worker && worker.accepted_shares === 0 && !tracked?.lastActive),
    lastShareAt: tracked?.lastActive || null,
    errors: { pool: live.poolError, chain: live.chainError },
    poolAt: live.poolAt, chainAt: live.chainAt,
    ready: !!tip,
    split,
    height: tip?.height ?? null,
    me: worker && {
      number: tracked?.prefix || null,
      hashrate: myRate,
      accepted: saved.worker ? worker.accepted_shares : null,
      rejected: saved.worker ? worker.rejected_shares : null,
      pendingAtoms: pending,
      paidNext: worker.paid_next_block,
      nextAtoms: Number(worker.expected_payment_sats),
      foundTotal: allFinds().length,
      paidAtoms: minedAtoms,
      secondsPerBlock: myRate > 0 && work ? work / myRate : null,
    },
    pool: pool && {
      hashrate: pool.pool_hashrate, workers: pool.active_workers, feeBps: pool.operator_fee_bps,
      unpaidRecipients: pool.unpaid_recipients, held: pool.block_held,
      secondsPerBlock: work && pool.pool_hashrate > 0 ? work / pool.pool_hashrate : null,
    },
    blocks: blocks.slice(0, 100).map(b => ({
      height: b.height, id: b.id, time: b.time, pool: b.pool, prefix: b.prefix, payee: b.payee || null,
      mine: mine.has(b.id), tracked: b.pool && wasTracked(b.time), paidAtoms: paidByHeight[b.height] || 0,
    })),
    payouts: saved.payouts.map(p => ({
      ...p, atoms: Number(p.atoms), blocksLeft: blocksLeft(p),
    })),
    events: saved.events.slice(0, 50),
    samples: thin(saved.samples.filter(s => s[0] > now - 6 * 3600_000), 360),
  };
}
const thin = (list, max) => {
  const step = Math.ceil(list.length / max) || 1;
  return list.filter((_, i) => (list.length - 1 - i) % step === 0);
};

// ---------- settings ----------
// Accepts a full worker id, a bare worker name, or a pasted pool URL that contains worker=...
export function parseWorker(input) {
  let text = String(input || '').trim();
  const fromUrl = text.match(/[?&]worker=([^&\s]+)/);
  if (fromUrl) text = decodeURIComponent(fromUrl[1]);
  let address = null;
  const dot = text.indexOf('.');
  if (dot >= 0) { address = decodeAddress(text.slice(0, dot)).address; text = text.slice(dot + 1); }
  // "text in {}" refuses names such as __proto__ that JavaScript treats specially.
  if (text && (!/^[A-Za-z0-9_-]{1,32}$/.test(text) || text in {})) throw new Error('That does not look like a worker name. It should look like vase-1a2b3c4d.');
  return { address, worker: text };
}

function applySettings(body) {
  let address = body.address === undefined ? saved.address : decodeAddress(body.address).address;
  let worker = saved.worker;
  if (body.worker !== undefined) {
    const parsed = parseWorker(body.worker);
    if (parsed.address && body.address !== undefined && parsed.address !== address) {
      throw new Error('That worker belongs to a different payout address than the one you typed. Leave the payout address empty to use the one in the copied URL.');
    }
    address = parsed.address || address;
    worker = parsed.worker;
  }
  if (address !== saved.address) {
    switchAddress(address);
    if (body.worker === undefined) worker = saved.worker;
  }
  saved.worker = worker;
  live.worker = null;
  live.other = null;
  save();
}

// Called by the browser extension whenever the wallet talks to the pool. Returns true if the worker changed.
function autoConnect(input) {
  const { address, worker } = parseWorker(input);
  if (!address || !worker) throw new Error('Worker name missing.');
  saved.autoConnect = true;
  live.extensionAt = Date.now();
  if (saved.address && address !== saved.address) { live.other = { address, worker, at: Date.now() }; save(); return true; }
  live.other = null;
  const current = saved.workers[saved.worker];
  const known = saved.workers[worker];
  // A new name means the wallet was reloaded. Between two known workers, stay with the one that is active.
  if (saved.worker === worker || (known && current && Date.now() - lastSign(current) < IDLE_AFTER)) { save(); return false; }
  applySettings({ worker: input });
  saved.workers[worker] ??= newWorker(Date.now());
  save();
  console.log(`[${new Date().toLocaleTimeString()}] Connected to worker ${worker}.`);
  return true;
}

// ---------- loops ----------
const loop = (fn, errorKey, every) => {
  let running = null;   // the update in progress, so a second caller waits for it instead of starting another
  const update = async () => {
    try { await fn(); live[errorKey] = null; save(); }
    catch (e) { live[errorKey] = e.name === 'TimeoutError' ? 'The server took too long to answer.' : e.message; }
    finally { running = null; }
  };
  const run = () => running ??= update();
  setInterval(run, every);
  return run;
};
const runPool = loop(pollPool, 'poolError', POOL_EVERY);
const runChain = loop(pollChain, 'chainError', CHAIN_EVERY);
loop(pollPayees, 'payeeError', CHAIN_EVERY);
const runOwed = loop(pollOwed, 'owedError', 5 * 60_000);

// ---------- web server (this computer only) ----------
const allowedHosts = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
http.createServer(async (req, res) => {
  const send = (code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      // The page may only load from and talk to this monitor, and other sites cannot embed it.
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  try {
    // Stops other websites from reaching this page through your browser.
    if (!allowedHosts.has(req.headers.host)) return send(403, { error: 'Forbidden' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'GET' && url.pathname === '/') return send(200, fs.readFileSync(path.join(HERE, 'index.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/guide') return send(200, fs.readFileSync(path.join(HERE, 'Guide.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && ['/logo.png', '/lotus-logo.png'].includes(url.pathname)) return send(200, fs.readFileSync(path.join(HERE, 'lotus-logo.png')), 'image/png');
    if (req.method === 'GET' && url.pathname === '/api/state') return send(200, snapshot());
    const readBody = async () => {
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw new Error('Too much text.'); }
      return raw;
    };
    if (req.method === 'POST' && url.pathname === '/api/worker') {
      if (req.headers.origin !== EXTENSION) return send(403, { error: 'Forbidden' });
      let changed;
      try { changed = autoConnect(JSON.parse(await readBody()).worker); } catch (e) { return send(400, { error: e.message }); }
      if (changed) runPool();
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      if (req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Forbidden' });
      if (Date.now() - live.poolAt > 2_000) await Promise.all([runPool(), runChain()]);   // go easy on the pool
      return send(200, snapshot());
    }
    if (req.method === 'POST' && url.pathname === '/api/stop') {
      if (req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Forbidden' });
      send(200, { ok: true });
      save();
      setTimeout(() => process.exit(0), 200);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/settings') {
      if (req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Forbidden' });
      const raw = await readBody();
      try { applySettings(JSON.parse(raw)); } catch (e) { return send(400, { error: e.message }); }
      await runPool();
      runChain();
      return send(200, snapshot());
    }
    send(404, { error: 'Not found' });
  } catch (e) { send(500, { error: e.message }); }
}).listen(PORT, '127.0.0.1', async () => {
  console.log(`Lotus mining monitor: http://localhost:${PORT}`);
  await runPool();
  runChain();
}).on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. The monitor may already be running: http://localhost:${PORT}` : e.message);
  process.exit(e.code === 'EADDRINUSE' ? 3 : 1);
});
