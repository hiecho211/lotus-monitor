// Watches the address of the miner's own requests to the Lotus pool, reads the worker name from it,
// and passes that name to the monitor on this computer. Nothing is sent anywhere else.
// It has no permission to read or change the wallet page. Chrome needs wallet.lotus.net in the
// manifest only because that page is where the pool requests start.
const MONITOR = 'http://localhost:4599/api/worker';
const REPEAT = 60_000;   // remind the monitor once a minute, in case it was restarted
const RETRY = 5_000;     // wait this long after a failed attempt

async function report(worker) {
  const now = Date.now();
  const { next = {} } = await chrome.storage.session.get('next');
  if (now < (next[worker] || 0)) return;
  next[worker] = now + RETRY;
  await chrome.storage.session.set({ next });
  let ok = false;
  try {
    const res = await fetch(MONITOR, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ worker }),
    });
    ok = res.ok;
  } catch { /* the monitor is not running yet */ }
  if (ok) {
    next[worker] = now + REPEAT;
    await chrome.storage.session.set({ next });
  }
}

chrome.webRequest.onBeforeRequest.addListener(details => {
  const worker = new URL(details.url).searchParams.get('worker');
  if (worker && worker.includes('.')) report(worker);
}, { urls: ['https://mainnet.lotus.net/pool/*'] });
