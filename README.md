# Gun Bloodshot

![Gun Bloodshot](public/promo/ad-wide.png)

Free 3D online shooter for phones and computers (formerly G-ns).

**Play:** https://gun-bloodshot.onrender.com

## Put it online

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/cy20150611-cmd/G-ns)

Click the button, sign in to Render with GitHub, and click **Deploy**. Render gives you a link to share with friends.

## Play locally

```bash
npm install
npm start
```

Open http://localhost:3000. Pick a game mode and a map in the menu. Bots fill every match up to 20 players (6 in Undead Horde).

## Install as an app (phone or computer)

Open the game in your browser, then:

- **Android / Windows / Mac / Chromebook (Chrome or Edge):** press **⬇ Install app** in the menu (or browser menu → *Install G-NS*).
- **iPhone / iPad (Safari):** tap **Share ⬆** → **Add to Home Screen**.

It gets its own icon and opens full-screen like a normal app. The game detects your device: phones and tablets get touch controls (joystick, swipe to look, fire/aim/jump/crouch/reload/Q buttons), computers use keyboard and mouse. You can change this in **Settings → Device**.

## Controls

| Action | Key |
| --- | --- |
| Move | WASD |
| Look / aim | Mouse |
| Shoot | Left click |
| Aim down sights / sniper scope | Right click |
| Sprint | Shift |
| Jump | Space |
| Crouch (slide while sprinting) | C |
| Reload | R |
| Switch weapon (primary / secondary / blade) | 1 / 2 / 3 or mouse wheel |
| Equipment | Q |
| Scoreboard | Tab |
| Menu | Esc |

## Gun sets

Build your own sets in the **Gun Sets** tab, using the same sections as the [G-NS Armory](https://g-ns-armory.floweryprawn4.chatgpt.site):

- **Primary** (50): HK416, AK-74, MP5, SCAR-H, P90, Vector, SPAS-12, M249, M110, AWM, Barrett M82…
- **Secondary** (50): Glocks, SIGs, Desert Eagle, Colt Python, S&W Model 29…
- **Blades** (10): KA-BAR, Karambit, Kukri, Combat Tomahawk…
- **Equipment** (Q button, 10): Camera Quadcopter, M67 Grenade, Field Radio, Night Vision, Medical Kit, Rangefinder, Tactical Flashlight, Ballistic Shield, Utility Pack, Camera Sensor
- **Operators** (10): the outfit your soldier (and your backup squad) wears

Every gun has its own stats. Make as many sets as you want; shared sets can be found by anyone with **Search**.

**Field Radio backup:** calls 3 soldiers wearing your operator outfit. Every call levels them up (max level 5):
the **Leader** picks the target for the squad and upgrades his secondary (Glock 17 → Python → Desert Eagle → Glock 18 → Model 29),
the **Gunner** upgrades his primary (Makarov → Uzi → M4A1 → AK-12 → M249),
the **Grenadier** throws grenades faster and harder.

Shared sets are stored in `data/sets.json` on the server (set `DATA_DIR` to change where). On Render's free plan that folder is wiped on every deploy.

## Game modes

Free For All, Team Deathmatch, King of the Hill, Gun Game, Infection, Undead Horde (co-op waves), One Shot, Snipers Only and Knife Fight.

## Maps

Yard, Desert Town, Neon City and Snow Forts.

## Gun models

Put `.glb` files in `public/models/guns/` to replace the built-in guns. See the README in that folder.

## Graphics

- Photo-scanned PBR textures (color, normal and roughness/AO maps) and real HDR skies from [Poly Haven](https://polyhaven.com) (CC0). Each sky's sun position drives the in-game sun so shadows match.
- Glow (bloom), anti-aliasing, bullet holes, sparks and weather (snow, dust, neon particles).
- **Settings → Graphics:** Low (phones), High (computers), Ultra (adds ambient occlusion and 4K shadows).
- Textures live in `public/textures/<name>/` (`diff`, `gray`, `nor`, `arm` at 1k and 512) and skies in `public/skies/`.

## How it works

- `server.js`: Node.js server. One room per mode + map. Checks every shot; runs health, kills, teams, modes, bots and the undead (path-finding on a grid); stores shared gun sets.
- `public/graphics.js`: textures, skies, post effects, bullet holes and weather.
- `public/main.js`: menu, gun sets and the 3D first-person game in the browser, built with [three.js](https://threejs.org).
- `public/armory.js`: the weapon, equipment and operator 3D models from the G-NS Armory.
- `public/models.js`: 3D soldiers, undead, first-person arms and their animations; fits the armory models into the game.
- `public/shared.js`: guns, gun sets, modes, maps and movement physics shared by server and browser.

Set `PORT` to use a different port.
