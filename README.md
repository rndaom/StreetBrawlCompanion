<p align="center">
  <img src="docs/assets/hero.svg" width="100%" alt="Street Brawl Companion: the best card, the next upgrade and everyone's build, drawn right into the Street Brawl HUD." />
</p>

<p align="center">
  <a href="https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest"><img src="https://img.shields.io/github/v/release/rndaom/deadlock-street-brawl-companion?style=for-the-badge&label=release&labelColor=0E100C&color=D4B475" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Frndaom.github.io%2Fdeadlock-street-brawl-companion%2Fversion.json&query=%24.clientVersion&label=deadlock%20client&style=for-the-badge&labelColor=0E100C&color=C49B55" alt="Built for Deadlock client" />
  <img src="https://img.shields.io/badge/windows%20%C2%B7%20linux-A88A55?style=for-the-badge&label=runs%20on&labelColor=0E100C" alt="Runs on Windows and Linux" />
  <img src="https://img.shields.io/badge/CompLock%20HUD%2B%2B-8C6F3E?style=for-the-badge&label=works%20with&labelColor=0E100C" alt="Works with CompLock HUD++" />
</p>

<p align="center">
  <a href="https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest"><img src="docs/assets/btn-download.svg" height="56" alt="Download the mod" /></a>
  &nbsp;
  <a href="#auto-update"><img src="docs/assets/btn-autoupdate.svg" height="56" alt="Set up auto-update" /></a>
</p>

<p align="center">
  <a href="#features"><b>Features</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#install"><b>Install</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#auto-update"><b>Auto-update</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#settings"><b>Settings</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#faq"><b>FAQ</b></a>
  &nbsp;&middot;&nbsp;
  <a href="#build-from-source"><b>Build</b></a>
</p>

<br />

<p align="center">
  <img src="docs/assets/showcase.svg" width="100%" alt="Illustration of the draft screen: the companion stamps Headhunter as the best pick at +3.5, dims the other two cards, and explains the call in a column on the left." />
  <br />
  <sub><i>The Street Brawl draft with the companion on. Illustration; item names and numbers are examples.</i></sub>
</p>

## Features

Street Brawl Companion is a Panorama mod: it runs inside Deadlock's own HUD, with no overlay window and nothing to alt-tab to. It reads what the game already shows you and adds the call.

<p align="center">
  <picture>
    <source media="(max-width: 700px)" srcset="docs/assets/features-mobile.svg" />
    <img src="docs/assets/features.svg" width="100%" alt="Four features. 01 Draft advice: the best card is stamped in under 30 ms, with win-rate edges on every card and a call when a re-roll beats all three. 02 Live builds: tracks your items, your team's and the enemy's, plus live bullet and spirit resist, and keeps the picks inside your active-item cap. 03 Tab ability guide: hold Tab and the next upgrade lights up on your own ability bar, with a small reminder when AP is waiting. 04 Escape settings: tune callouts, detail, dimming, animations and UI scale from Escape, Street Brawl, saved between sessions." />
  </picture>
</p>

**Also in the box**

- **Re-roll callout** when a re-roll beats all three cards on offer.
- **Everyone's items** under the top-bar portraits while you draft, so you can see what the enemy is building toward.
- **Ability chart** with the full 4&times;3 upgrade order on the draft screen, if you want it.
- **Update badge** in the Escape menu when a new version is out.

> [!NOTE]
> **Read-only and local.** The mod only reads Deadlock's own HUD panels. It never clicks or buys anything for you and sends no match data anywhere. Settings stay on your PC, and the only thing it fetches is a tiny `version.json` to see if an update is out.

## Install

You need Deadlock on Windows, or on Linux through Proton. The current release is built for the Deadlock client shown in the badge above.

**The easy way:** set up [auto-update](#auto-update) and press **Play**. On the first launch it installs the mod into the next free slot and turns on the `addons` folder for you.

**By hand:**

1. **Download** `street_brawl_companion_dir.vpk` from the [latest release](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest).
2. **Copy it into** `<Deadlock>/game/citadel/addons/` and rename it to the next free `pakNN_dir.vpk`. For example `pak08_dir.vpk` if CompLock already uses `pak01` to `pak07`.
3. **Launch Deadlock** and queue for Street Brawl. The companion appears in your first draft.

> [!TIP]
> **Running CompLock?** You're already set up. CompLock loads the `addons` folder, and the companion sits next to HUD++ without touching any of its layouts.

<details>
<summary><b>Not using CompLock?</b> Turn on the addons folder first</summary>
<br />

Open `<Deadlock>/game/citadel/gameinfo.gi`, find `SearchPaths`, and make sure these lines sit above `Game citadel`:

```text
Mod     citadel
Write   citadel
Game    citadel/addons
```

Deadlock patches can reset this file. The auto-updater puts the lines back on every launch.
</details>

<details>
<summary><b>Uninstall</b></summary>
<br />

Delete the mod's `pakNN_dir.vpk` from the `addons` folder. If you set up auto-update, also remove `sbc-launch` from Deadlock's Launch Options, or it will install the mod again on the next launch.
</details>

## Auto-update

Add one line to Deadlock's **Launch Options** in Steam and the mod keeps itself current. Each time you press **Play** it checks for a new release, swaps in the new file and restores the `addons` line if a Deadlock patch removed it. If you're offline or anything looks wrong, the game simply starts as normal.

<details>
<summary><b>Linux</b></summary>
<br />

1. Download [`sbc-launch.sh`](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest/download/sbc-launch.sh) and make it executable:

   ```bash
   chmod +x sbc-launch.sh
   ```

2. In Steam, open **Deadlock › Properties › General › Launch Options** and enter:

   ```text
   /path/to/sbc-launch.sh %command%
   ```

   Already using another launcher, such as CompLock's `deadlock-launch`? Put `sbc-launch.sh` in front of it:

   ```text
   /path/to/sbc-launch.sh /path/to/deadlock-launch %command%
   ```
</details>

<details>
<summary><b>Windows</b></summary>
<br />

1. Download [`sbc-launch.cmd`](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest/download/sbc-launch.cmd) and [`sbc-launch.ps1`](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest/download/sbc-launch.ps1) into the same folder.
2. In Steam, open **Deadlock › Properties › General › Launch Options** and enter:

   ```text
   "C:\path\to\sbc-launch.cmd" %command%
   ```
</details>

<details>
<summary><b>How it keeps you safe</b></summary>
<br />

- Downloads only from this repository's GitHub releases, with short time limits so a slow network never holds up your game.
- Checks that the file is a real Deadlock pack, carries the mod's marker and matches the published SHA-256 before it replaces anything.
- Swaps the file in one step, so a failed download never leaves a half-written mod behind.
- In the game folder it only ever touches its own `pakNN_dir.vpk` and the `addons` lines in `gameinfo.gi`.
- Want to check by hand? On Linux run `sbc-launch.sh --check`, or `sbc-launch.sh --update-only` to update without starting the game. On Windows use `powershell -File sbc-launch.ps1 -Check` or `-UpdateOnly`.
</details>

**Launched without it?** When a newer version is out, an `UPDATE` badge appears next to **Street Brawl** in the Escape menu, with buttons to open the release page or copy the link.

## Settings

Press **Escape** and open **Street Brawl**. Changes are saved between sessions.

<table>
  <thead>
    <tr><th align="left">Setting</th><th align="left">Default</th><th align="left">What it does</th></tr>
  </thead>
  <tbody>
    <tr><th align="left" colspan="3">Draft</th></tr>
    <tr><td>Enable&nbsp;Companion</td><td>On</td><td>Master switch for every overlay.</td></tr>
    <tr><td>Max&nbsp;Active&nbsp;Items</td><td>Any</td><td>Caps how many active items (ones with a button to press) it recommends: 0 to 3, or Any.</td></tr>
    <tr><td>Re-roll&nbsp;Callouts</td><td>On</td><td>Flags the draft when a re-roll beats all three cards.</td></tr>
    <tr><td>Advice&nbsp;Detail</td><td>Full</td><td>How much explanation sits beside the cards: Full, Compact or Pick Only.</td></tr>
    <tr><td>Everyone's&nbsp;Items</td><td>On</td><td>Shows every player's items under the top bar while you draft.</td></tr>
    <tr><th align="left" colspan="3">Abilities</th></tr>
    <tr><td>Tab&nbsp;Upgrade&nbsp;Highlight</td><td>On</td><td>Lights up the next ability and tier when you hold Tab.</td></tr>
    <tr><td>Unspent&nbsp;AP&nbsp;Reminder</td><td>On</td><td>A small prompt above your AP counter when an upgrade is ready.</td></tr>
    <tr><td>Draft&nbsp;Ability&nbsp;Chart</td><td>Off</td><td>Adds the 4&times;3 ability upgrade chart to the draft screen.</td></tr>
    <tr><th align="left" colspan="3">Look</th></tr>
    <tr><td>Dim&nbsp;Other&nbsp;Cards</td><td>On</td><td>Steps back the cards you shouldn't take, so the best pick stands out.</td></tr>
    <tr><td>Animations</td><td>Full</td><td>Motion for card stamps, entrances and pulses: Full, Reduced or Off.</td></tr>
    <tr><td>UI&nbsp;Scale</td><td>100%</td><td>Size of the companion's text and badges, from 85% to 120%.</td></tr>
    <tr><td>Console&nbsp;Diagnostics</td><td>Off</td><td>Prints item-tracking reads to the game console as <code>[SBC]</code> lines.</td></tr>
  </tbody>
</table>

## FAQ

<details>
<summary><b>Nothing shows up in my draft.</b></summary>
<br />

1. The companion only runs in **Street Brawl**. It stays hidden in 6v6 and while spectating.
2. Open **Escape**. If there is no **Street Brawl** entry, the game isn't loading the mod: check that the file is in `game/citadel/addons/`, is named `pakNN_dir.vpk`, and that `gameinfo.gi` has the `Game citadel/addons` line (see [Install](#install)).
3. If the entry is there, make sure **Enable Companion** is on.
4. Still nothing? Turn on **Console Diagnostics** and check the game console for `[SBC]` lines, then [open an issue](https://github.com/rndaom/deadlock-street-brawl-companion/issues/new/choose) with what you see.
</details>

<details>
<summary><b>Deadlock just patched. Will the mod break?</b></summary>
<br />

Patches can reset `gameinfo.gi` and can change the HUD the mod reads. The auto-updater restores the `addons` lines on every launch, and new releases follow game patches. The **deadlock client** badge at the top shows which client the current release was built for.
</details>

<details>
<summary><b>Where do the numbers come from?</b></summary>
<br />

Each release bundles Street Brawl match statistics from [deadlock-api.com](https://deadlock-api.com) together with the game's own hero and item data (44 heroes and 173 items in the current release). All scoring runs inside the game on your PC.
</details>

<details>
<summary><b>Does it play for me?</b></summary>
<br />

No. It reads the HUD and draws advice on top of it. You still pick every card, buy every item and spend every point yourself.
</details>

## Build from source

<a href="https://github.com/rndaom/deadlock-street-brawl-companion/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/rndaom/deadlock-street-brawl-companion/ci.yml?branch=main&style=flat-square&label=tests&labelColor=0E100C&color=62E59B" alt="Tests" /></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-D4B475?style=flat-square&labelColor=0E100C" alt="MIT license" /></a>

Needs **Node.js 22.15+** and a local Deadlock install. The packager patches the game's own layouts from your installed `pak01_dir.vpk` at build time, so no Valve files live in this repository.

```bash
npm ci
npm run typecheck
npm test
npm run mod:install   # build and install into <Deadlock>/game/citadel/addons/
```

<details>
<summary><b>Refresh for a new Deadlock patch</b></summary>
<br />

```bash
npm run data:refresh   # new game data and Street Brawl statistics
npm test
npm run mod:install
npm run mod:manifest   # update docs/version.json for the release
```
</details>

<details>
<summary><b>Project layout</b></summary>
<br />

| Path | What lives there |
| :-- | :-- |
| `mod/src/` | The Panorama scripts and styles that run in game. |
| `src/` | Draft scoring, item and ability logic, and the settings schema, in TypeScript. |
| `scripts/` | The VPK packager, data refresh and the Steam launch updaters. |
| `data/` | The game catalog and Street Brawl statistics bundled into each release. |
| `tests/` | The Vitest suite. |
| `docs/` | GitHub Pages: the `version.json` update manifest and the settings bridge. |
</details>

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).

<br />

<p align="center"><img src="docs/assets/rule.svg" width="100%" alt="" /></p>

<p align="center">
  <sub>Made by <a href="https://rndaom.com">Random</a> &middot; <a href="LICENSE">MIT license</a> &middot; Statistics from <a href="https://deadlock-api.com">deadlock-api.com</a><br />
  Unofficial fan-made mod, not affiliated with or endorsed by Valve. Deadlock is a trademark of Valve Corporation.<br />
  The retired desktop app is preserved at tag <a href="https://github.com/rndaom/deadlock-street-brawl-companion/releases/tag/v0.8.0"><code>v0.8.0</code></a>.</sub>
</p>
