# How to run Lotus Monitor

Set it up once. After that, just open your wallet and mine.

## Every day

1. Open [wallet.lotus.net](https://wallet.lotus.net/) in Chrome, unlock it and press **Start mining**.
2. Double-click **Lotus Monitor** on your desktop.

The order doesn't matter, and the numbers update by themselves every few seconds.

## Set it up

### 1. Install the monitor

1. Install [Node.js](https://nodejs.org/) (the LTS version, 20 or newer).
2. On the GitHub page, click **Code**, then **Download ZIP**.
3. Unzip it into a folder you will keep. Don't run it from inside the zip file.
4. Double-click **Install.cmd**. If Windows shows a warning, you can read the file first, because all the code is open. To go on, choose **More info**, then **Run anyway**.

The monitor opens in its own window and adds a desktop icon. It also starts when you sign in to Windows.

### 2. Add the Chrome extension

The wallet gives your miner a new random name each time its page loads. The extension passes that name to the monitor on your computer.

1. In Chrome, go to `chrome://extensions`.
2. Turn on **Developer mode** at the top right.
3. Click **Load unpacked** and choose the `chrome-extension` folder inside the monitor's folder.
4. Reload the wallet page and press **Start mining**.

To check it, open **Settings** in the monitor. It should say "Automatic connection is working".

### 3. Turn on alerts

- **On your computer:** click **Turn on alerts** and allow notifications. Keep the monitor window open or minimized.
- **On your phone:** double-click **2 - Connect Telegram** and follow the steps. You create your own bot with @BotFather, and paste its token only into that window. Your computer must be on and online for alerts to arrive.

To turn Telegram off, delete `telegram.json`.

## What the colors mean

| Square | Meaning | Does it pay you? |
|---|---|---|
| ★ Gold | Your own miner found the block | Yes, your usual pool share |
| ● Blue | Another miner in your pool found it | Yes, if you have work at the front of the pool's queue |
| Dark | Someone outside your pool found it | No |

Finding a block yourself doesn't get you a bigger part. A payout can be spent about 100 blocks after it is mined.

## If something goes wrong

| Problem | What to do |
|---|---|
| The page says the monitor is not running | Double-click **Lotus Monitor** on your desktop. If it keeps happening, look in `monitor.log`. |
| "Mining is stopped" | Press **Start mining** in the wallet. The monitor reconnects by itself. |
| It doesn't connect to your miner | Check that the extension is on in `chrome://extensions`, then reload the wallet page. |
| Your payout address changed | The monitor follows the new address and keeps the old history. Check that the address matches your wallet's Mine page. |
| Port 4599 is in use | Restart the computer and try again. |

## Your data

- Your history is in `data.json`, with a daily copy in the `backups` folder for the last 14 days.
- To also keep a copy on another drive, create a text file named `second-backup.txt` in the monitor's folder with the full path of the backup folder in it, then restart the monitor.
- **Never share `data.json`, `telegram.json` or the `backups` folder.** If you ask for help, check `monitor.log` before posting it, because it can contain parts of your payout addresses.
- **Never enter your recovery phrase or wallet password here.** The monitor doesn't need them.

## Move or remove it

- **Move:** run **Uninstall.cmd**, move the folder, run **Install.cmd** again, then load the extension from the new place.
- **Remove:** run **Uninstall.cmd**, remove the extension in Chrome, then delete the folder.
