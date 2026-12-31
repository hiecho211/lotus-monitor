// Connects Lotus Monitor alerts to your own Telegram bot. Run it with "2 - Connect Telegram.cmd".
// The token is saved only in telegram.json in this folder and is sent only to Telegram.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.env.LOTUS_TELEGRAM || path.join(HERE, 'telegram.json');
const API = process.env.TELEGRAM_API || 'https://api.telegram.org';

async function call(token, method, body = {}) {
  let res;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000),
    });
  } catch { throw new Error('Could not reach Telegram. Check your internet connection and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 404) throw new Error('Telegram did not accept that token. Copy it again from @BotFather.');
  if (!data.ok) throw new Error('Telegram answered: ' + (data.description || 'HTTP ' + res.status));
  return data.result;
}

async function main() {
  console.log('\nConnect Lotus Monitor to Telegram\n');
  console.log('1. In Telegram, open @BotFather (the one with the blue check mark).');
  console.log('2. Send /newbot, then choose a name and a username ending in "bot".');
  console.log('3. Copy the token it gives you and paste it here (right-click pastes).\n');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const token = (await rl.question('Bot token: ')).trim();
  rl.close();
  if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error('That does not look like a bot token. It looks like 123456789:AbCdEf...');

  const bot = await call(token, 'getMe');
  // The one-time code makes sure that the alerts go to you and not to someone else who writes to the bot.
  const code = randomBytes(8).toString('hex');
  const link = `https://t.me/${bot.username}?start=${code}`;
  console.log(`\nFound your bot @${bot.username}. Now open this link and press START in Telegram:\n\n  ${link}\n`);
  if (!process.env.TELEGRAM_API) spawn('rundll32', ['url.dll,FileProtocolHandler', link], { stdio: 'ignore' }).on('error', () => {});
  console.log('Waiting for you to press START (up to 5 minutes)...');

  const until = Date.now() + 5 * 60_000;
  let offset, chat;
  while (!chat && Date.now() < until) {
    const updates = await call(token, 'getUpdates', { timeout: 20, ...(offset && { offset }) });
    for (const u of updates) {
      offset = u.update_id + 1;
      if (u.message?.chat.type === 'private' && u.message.text === `/start ${code}`) chat = u.message.chat.id;
    }
  }
  if (!chat) throw new Error('No START arrived. Run this again and press START from the link.');
  await call(token, 'sendMessage', { chat_id: chat, text: '✅ Lotus Monitor is connected. You will get a message here when mining stops, you get paid, you find a block, or your payout address changes.' });
  fs.writeFileSync(FILE, JSON.stringify({ token, chat }));
  console.log('\nDone. A test message is waiting in Telegram, and alerts are on now.');
  console.log('To turn them off, delete telegram.json from this folder. Never share that file.');
}
main().catch(e => { console.error('\nNot connected. ' + e.message); process.exitCode = 1; });
