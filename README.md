# CS5 — Browser Tactical Shooter

A small multiplayer 3D first-person shooter inspired by Counter-Strike. It runs entirely in the browser, with **no backend code**:

- **Three.js** (from a CDN) draws the 3D scene.
- **PeerJS / WebRTC** connects the players peer-to-peer, up to **5 players per room**.
- The player who creates the room is the **host**. Their browser runs the authoritative simulation at 30 Hz: HP, damage, hit detection with lag compensation, money, rounds and timers.
- The game is plain static files (HTML, CSS and JS). There is no build step, no Node server and no database.

## Features

- Menu with a nickname (saved locally), **Create Room** and **Join Room** by a 5-character code. You can also send an invite link (`?room=CODE`).
- Optional room password, Teams or Free-for-all mode, and a configurable number of rounds to win.
- Lobby with a player list (x/5), team choice (CT / T / auto), ready buttons, chat, and a kick button for the host. The host presses Start once at least 2 players are ready.
- **Teams mode:** auto-balanced teams, 5 s freeze time, 2 min rounds, elimination or time-out wins (CT wins on time-out), dead players spectate teammates, and a match summary at the end.
- **Free-for-all mode:** respawn after 3 s; the first player to 20 kills wins.
- Economy: start with $800, max $16000. +$300 per kill, +$3250 for a round win, +$1900 for a round loss.
- Buy menu (**B**): SMG, Rifle (fixed recoil pattern), Sniper (right-click scope), Armor, Grenades (bouncing, area damage) and Medkits (+50 HP, used with **H**). Weapons are dropped on death and can be picked up.
- Damage: body shots to kill a 100 HP player — pistol 4, SMG 5, rifle 3, sniper 2. Every headshot deals 50. The knife kills with one hit.
- Two maps, chosen in Create Room / Practice or by the host in the lobby: **Classic** (three lanes) and **Sandstorm**, an original desert map with two bomb sites, long and short routes, mid doors and tunnels.
- Detailed low-poly guns, gloved first-person hands and animated soldiers in team uniforms; health and armor shown as bars.
- HUD: dynamic crosshair, HP and armor, ammo, money, round timer, team scores, kill feed with headshot icon, Tab scoreboard with ping, hit marker, damage direction indicator, red flash when hit, and chat.
- **Free weapons option** (on by default in Create Room and Practice): everything in the buy menu costs $0 and can be bought any time you're alive. Untick it to play with the normal economy.
- **Practice vs Bots (offline):** play Free-for-all or Teams against 1-4 bots (easy / normal / hard). No internet players are involved. Hosts of online rooms can also add bots from the lobby to fill empty slots.
- Sounds: home-page background music (`sounds/menu.m4a`, with a 🔊 toggle), a join-room sound (`sounds/start.m4a`), and recorded gunshots (`sounds/shot.m4a`). All other sounds are generated with the Web Audio API.

## Controls

| Key | Action |
|---|---|
| WASD / arrows | Move |
| Mouse | Look |
| Space | Jump |
| Shift | Walk (quiet, more accurate) |
| C (or Ctrl) | Crouch. The game goes fullscreen with keyboard lock when you play, so Ctrl+W crouch-walks instead of closing the tab (Chrome/Edge); other browsers ask before leaving a match |
| Left click | Shoot / throw grenade |
| Right click | Aim (sniper: scope) |
| R | Reload |
| H | Use a medkit (+50 HP) |
| 1-4 / mouse wheel | Primary, pistol, knife, grenade |
| G | Drop primary weapon |
| B | Buy menu (freeze time, the first 15 s of a round, in your spawn) |
| Tab | Scoreboard |
| Enter | Chat |
| Esc | Release mouse / pause menu |

## Project structure

```
index.html      menu, lobby, game canvas, HUD (CSS inline)
js/config.js    game settings, ICE/TURN servers, weapon stats, economy
js/main.js      entry point, screens, client game loop, rendering, interpolation
js/network.js   PeerJS host/client logic and the message protocol
js/host.js      authoritative game logic (runs only in the host's browser)
js/player.js    input (pointer lock), movement, collision, camera
js/weapons.js   weapons, shooting, spread, recoil, view model
js/map.js       maps (Classic, Sandstorm): boxes shared by rendering and physics, spawns, raycasts
js/models.js    detailed gun, hand and soldier models
js/bots.js      bot AI: grid navigation, aiming, shooting, buying
js/hud.js       HUD, scoreboard, kill feed, chat, buy menu
js/audio.js     sounds (Web Audio API): recordings + synthesized effects, menu music
sounds/shot.m4a   recorded gunshot (pitched per weapon; replace it to change the sound)
sounds/start.m4a  plays in full (up to 22 s, at full volume) when you join a room, when someone joins, and during the 22 s "Match starting" countdown with a map flyover
sounds/menu.m4a   looping background music on the home page
```

## Running locally

ES modules do **not** work from `file://`, so serve the folder over HTTP. Pick any one of these:

```powershell
npx serve .
```

```powershell
python -m http.server 8080
```

Or, in VS Code, install the **Live Server** extension, then right-click `index.html` and choose **Open with Live Server**.

Then open the printed URL, for example `http://localhost:3000` or `http://localhost:8080`.

To test multiplayer on one computer, open the URL in two browser windows. Create a room in one and join with the code in the other. The game still needs an internet connection, because the PeerJS signaling server and the CDNs are online.

## Publishing (free)

### GitHub Pages
1. Create a new public repository on GitHub.
2. Upload every file in this folder (`index.html`, `README.md`, and the `js/` and `sounds/` folders) using **Add file → Upload files**, or with git:
   ```powershell
   git init
   git add .
   git commit -m "CS5 browser shooter"
   git branch -M main
   git remote add origin https://github.com/YOUR_NAME/cs5.git
   git push -u origin main
   ```
3. In the repository, open **Settings → Pages**. Under "Build and deployment", choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and click Save.
4. After about a minute the game is live at `https://YOUR_NAME.github.io/cs5/`.

### Netlify (drag and drop)
1. Go to https://app.netlify.com/drop and log in.
2. Drag this whole folder onto the page.
3. Netlify gives you a URL like `https://random-name.netlify.app`. You can rename it under Site settings.

### itch.io (HTML game)
1. Zip the **contents** of this folder so that `index.html` sits at the root of the zip, not inside a sub-folder. On Windows, select `index.html`, `js` and `sounds`, then right-click → **Send to → Compressed (zipped) folder**.
2. On itch.io, choose **Upload new project**. Set "Kind of project" to **HTML** and upload the zip.
3. Tick **This file will be played in the browser**.
4. Set the viewport to 1280×720 or larger, and enable **Fullscreen button**.
5. Save the page and set it to Public. Invite links will point to the itch.io game frame. Players can always join by typing the room code instead.

## Adding a TURN server (if some players can't connect)

WebRTC first tries a direct connection, using Google's STUN servers to discover public addresses. Some networks block direct connections. Common examples are corporate Wi-Fi, some mobile carriers and "symmetric NAT" routers. Players on those networks see **"Connection failed … try another network"**. A TURN server fixes this by relaying their traffic.

1. Get TURN credentials:
   - **Free tier:** sign up at https://www.metered.ca/tools/openrelay/ (Open Relay, about 20 GB/month free) or https://www.expressturn.com.
   - **Paid / self-hosted:** Twilio Network Traversal, Cloudflare Calls TURN, Xirsys, or your own [coturn](https://github.com/coturn/coturn) server on a cheap VPS.
2. **Easiest (Metered):** in your Metered dashboard, create a TURN app and copy its credentials link, which looks like `https://YOUR-APP.metered.live/api/v1/turn/credentials?apiKey=YOUR_API_KEY`. Paste it into `js/config.js`:
   ```js
   export const TURN_CREDENTIALS_URL = 'https://YOUR-APP.metered.live/api/v1/turn/credentials?apiKey=YOUR_API_KEY';
   ```
   The game fetches the relay servers from that link when a player creates or joins a room.

   **Or**, with static credentials from any provider, add entries to `ICE_SERVERS` in `js/config.js`:
   ```js
   export const ICE_SERVERS = [
     { urls: 'stun:stun.l.google.com:19302' },
     { urls: 'turn:global.relay.metered.ca:80',                username: 'YOUR_USER', credential: 'YOUR_PASS' },
     { urls: 'turn:global.relay.metered.ca:443?transport=tcp', username: 'YOUR_USER', credential: 'YOUR_PASS' },
   ];
   ```
3. Publish the files again. Everyone, the host included, must load the updated version.

Note: credentials in a static site are visible to anyone who opens it. Use a TURN account with usage limits, or a provider that issues short-lived credentials.

## How the networking works

- **Star topology.** Every client connects only to the host, using the PeerJS id `cs5-<CODE>`.
- **Two data channels per client.** A *reliable* one carries events (chat, buy, kills, rounds, inventory). An *unreliable/unordered* one carries 30 Hz position input and world snapshots.
- **The host validates everything.** It checks movement speed, teleports and wall clipping (and sends a position correction when needed), fire rate, ammo, reloads, buying rules and grenade counts. Every hit is decided by the host.
- **Hit detection.** The host raycasts against each player's head box and body box (headshot = 4× damage). It first rewinds the other players by the shooter's measured ping, up to a maximum of 200 ms (lag compensation).
- **Client side.** Your own player is predicted locally. Remote players are drawn 100 ms in the past and interpolated between snapshots.
- **Ping.** Measured every 2 s and shown on the scoreboard.
- **Room limit.** A 6th player is rejected with "Room is full".
- **Leaving.** When a client leaves, they are removed and the round ends if a team becomes empty. If the host leaves, everyone sees "Host left the game" and returns to the menu.

## Tuning

All gameplay numbers (weapon damage, recoil, prices, round times, movement speed) are in `js/config.js`.

## Known limitations

- The host's browser runs the game. If the host's tab is minimized or closed, the room stops. The simulation uses a Web Worker timer so a background tab keeps ticking, but rendering pauses.
- There is no host migration. If the host leaves, the room closes.
- The free PeerJS cloud server is shared and occasionally slow. You can run your own PeerServer and set `host`, `port`, `path` and `secure` in `CONFIG.PEER`.
