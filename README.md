# Lotus Monitor

**Is your miner still running? What did it earn today? When can you spend it?**

Lotus Monitor answers all three on one screen. It is a free Windows dashboard for people who mine Lotus (XPI) with the [Vase wallet](https://wallet.lotus.net/) in the Lotus pool, and it can message you on Telegram when your mining stops or you get paid.

![Lotus Monitor showing a found block, hash rate, payouts, pool luck and the last 100 blocks](docs/screenshot.png)

*Example numbers, not real earnings. Yours depend on your speed, your hours and the pool.*

This is an unofficial community tool. It is not made or endorsed by the Lotus team.

## Testers wanted 🪷

Hey Lotusians! This monitor is free, open source and still new, so I am looking for a few people to try it. If something breaks or is confusing, please [open an issue](https://github.com/hiecho211/lotus-monitor/issues) and say what you did and what you saw.

Issues are public, so hide your payout addresses in screenshots. Never post `data.json`, `telegram.json`, your recovery phrase or a password.

## What it shows

- Whether you are mining, your speed and your part of the pool
- Payouts for all the addresses you have mined to, and when they unlock
- Pending pay, hours mined and XPI paid per day
- What you would earn if the pool found a block now, what the last one paid you, and an estimate for mining solo
- Who found the last 100 blocks, and the pool's luck
- Alerts when mining stops, the pool has trouble, you get paid or you find a block, on the page and through your own Telegram bot if you want

## Install

You need Windows, Chrome and [Node.js](https://nodejs.org/) 20 or newer.

1. On the GitHub page, click **Code**, then **Download ZIP**, and unzip it into a folder you will keep.
2. Double-click **Install.cmd**. The monitor opens and adds a desktop icon. It also starts when you sign in to Windows.
3. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `chrome-extension` folder.
4. Reload the wallet page and press **Start mining**. The monitor connects within a minute.
5. For alerts on your phone, open **2 - Connect Telegram** and follow the steps.

**[Read the full guide](GUIDE.md)** for more detail and help with problems. To remove the monitor, run **Uninstall.cmd**, remove the extension in Chrome and delete the folder.

## Privacy and safety

- **It never needs your recovery phrase or wallet password.** Never type them into this or any other monitoring tool.
- It cannot move coins. It reads public data from `mainnet.lotus.net` and `explorer.lotus.net`, which see the payout addresses it looks up.
- The page is only reachable from your own computer, at `http://localhost:4599`.
- The Chrome extension reads the worker name from the wallet's requests to the pool and passes it to the monitor on your computer. It does not read or change the wallet page.
- Telegram is off until you connect your own bot. Alerts then go through Telegram.
- Your history and bot token stay in this folder. **Never share `telegram.json` or `data.json`.**

## Good to know

- Your speed is the pool's estimate from your shares, so it moves more than the number in the wallet.
- Pool blocks show a worker number, not a name. Numbers can change or be reused.
- It follows one miner at a time, the one in the Chrome with the extension.
- Pending pay and pool luck are estimates.

## License

The code is open source under the [MIT License](LICENSE). The Lotus name and logo belong to the Lotus project and are not covered by it.
