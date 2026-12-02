<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Street Brawl Companion — In-Game Deadlock Mod" />
</p>

<p align="center">
  <a href="https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest"><img src="https://img.shields.io/badge/release-v0.9.0-D4B475?style=flat-square&labelColor=0E100C" alt="Release v0.9.0" /></a>
  <img src="https://img.shields.io/badge/deadlock_client-6894-C49B55?style=flat-square&labelColor=0E100C" alt="Deadlock Client 6894" />
  <img src="https://img.shields.io/badge/CompLock_HUD%2B%2B-Compatible-62E59B?style=flat-square&labelColor=0E100C" alt="CompLock HUD++ Compatible" />
  <img src="https://img.shields.io/badge/read--only-local_only-8C6F3E?style=flat-square&labelColor=0E100C" alt="Read-Only and Local" />
  <img src="https://img.shields.io/badge/platform-Linux_%26_Windows-1D1F19?style=flat-square&labelColor=0E100C" alt="Linux and Windows" />
</p>

<p align="center">
  <a href="#install">Install</a> &#x00B7;
  <a href="#features">Features</a> &#x00B7;
  <a href="#auto-update">Auto-Update</a> &#x00B7;
  <a href="#build-from-source">Build from Source</a> &#x00B7;
  <a href="#patch-refresh">Patch Refresh</a>
</p>

<p align="center"><img src="docs/assets/rule.svg" width="100%" alt="" /></p>

## Install

1. Download **`street_brawl_companion_dir.vpk`** from the **[Latest Release](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest)**.
2. Copy it into `<Deadlock>/game/citadel/addons/` as the next free `pakNN_dir.vpk` slot (for example `pak01_dir.vpk`, or `pak08_dir.vpk` after **CompLock HUD++**).
3. Make sure `<Deadlock>/game/citadel/gameinfo.gi` loads `citadel/addons` inside `SearchPaths` (`CompLock` and the auto-updater both set this up automatically):

   ```text
   Mod     citadel
   Write   citadel
   Game    citadel/addons
   Game    citadel
   ```

4. Launch Deadlock. Remove the mod anytime by deleting its `pakNN_dir.vpk` file from `addons/`.

> [!TIP]
> Works right alongside **CompLock HUD++** (`pak01_dir.vpk`) with zero layout conflicts.

<p align="center"><img src="docs/assets/rule.svg" width="100%" alt="" /></p>

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>&#x25C6; Instant Draft Advice (&lt; 30 ms)</h3>
      Stamps the best card directly on screen with win-rate edge badges, dims passed-over cards (lighting them back up cleanly on hover), and flags when <strong>Re-rolling</strong> beats all three cards.
    </td>
    <td width="50%" valign="top">
      <h3>&#x25C6; Live Build &amp; Match Tracking</h3>
      Tracks your picks (handling absorbed upgrades and active/passive HUD rows), teammates' and enemies' top-bar item rows, live Bullet/Spirit Resist %, purchase feed, and hovered tooltips while honoring your active-item cap (<code>0–4</code>).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>&#x25C6; Native Tab Ability Guide</h3>
      Highlights the exact ability column and tier pill to upgrade when holding <strong>Tab</strong>, with an optional compact reminder above your AP counter when unspent AP can buy the next upgrade.
    </td>
    <td width="50%" valign="top">
      <h3>&#x25C6; Escape-Menu Settings Drawer</h3>
      Press <strong>Escape &rarr; STREET BRAWL</strong> to customize active-item limit, re-roll callouts, advice detail, Tab highlights, AP reminder, optional draft ability chart, card dimming, animations, and UI scale.
    </td>
  </tr>
</table>

<p align="center"><img src="docs/assets/rule.svg" width="100%" alt="" /></p>

## Auto-Update

Every time you click **Play** in Steam, the launch wrapper checks for a newer release, verifies the download, swaps only this mod's `pakNN_dir.vpk`, and restores `Game citadel/addons` in `gameinfo.gi` if a Deadlock patch overwrites it.

### Linux

Download [`sbc-launch.sh`](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest/download/sbc-launch.sh) (`chmod +x sbc-launch.sh`) or use `scripts/sbc-launch.sh` from this repo, then set **Deadlock &rarr; Properties &rarr; General &rarr; Launch Options**:

```text
/path/to/sbc-launch.sh %command%
```

If you already use another launch wrapper (such as CompLock's `deadlock-launch`), place `sbc-launch` in front of it:

```text
/path/to/sbc-launch.sh /path/to/deadlock-launch %command%
```

### Windows

Download [`sbc-launch.cmd`](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest/download/sbc-launch.cmd) and [`sbc-launch.ps1`](https://github.com/rndaom/deadlock-street-brawl-companion/releases/latest/download/sbc-launch.ps1) into the same folder, then set **Launch Options**:

```text
"C:\path\to\sbc-launch.cmd" %command%
```

### Safeguards & In-Game Backup Notice

- **Safe by default:** Uses short network timeouts (2–4 s) and verifies VPK v2 magic bytes, mod marker, and SHA-256 before replacing anything. If you are offline or any check fails, the game launches untouched.
- **Manual terminal check:** Run `sbc-launch --check` or `sbc-launch --update-only`.
- **In-game backup banner:** If you launch without the wrapper and a newer release is out, an `UPDATE` badge appears beside **STREET BRAWL** in the Escape menu with **Open GitHub** and **Copy link** buttons.

### Privacy & Local Only

Reads Deadlock's local Panorama UI panels only — sends zero match inputs, telemetry, or analytics. Settings are stored locally inside Deadlock's embedded browser storage, and update checks make a single read-only fetch of `version.json`.

<p align="center"><img src="docs/assets/rule.svg" width="100%" alt="" /></p>

## Build from Source

Requires **Node.js 22.15+** (or 24 / 26) and a local **Deadlock** installation (the packager patches layouts directly from your installed `pak01_dir.vpk`; no Valve assets are stored in this repository).

```bash
npm ci
npm run mod:install
```

```bash
npm run typecheck
npm test
npm run mod:build
```

## Patch Refresh

When Valve ships a new Deadlock update:

```bash
npm run data:refresh
npm test
npm run mod:install
npm run mod:manifest
```

<p align="center"><img src="docs/assets/rule.svg" width="100%" alt="" /></p>

<p align="center">
  <sub>The retired desktop screen-reader app remains preserved in Git history under tag <a href="https://github.com/rndaom/deadlock-street-brawl-companion/releases/tag/v0.8.0"><code>v0.8.0</code></a>.</sub>
</p>
