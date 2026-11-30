# Deadlock Street Brawl Companion

An in-game Deadlock mod for **Street Brawl** that gives instant draft recommendations, tracks team and enemy builds, highlights your next ability upgrade when holding **Tab**, and lets you customize everything from Deadlock's **Escape** menu.

Works right alongside **CompLock HUD++** (`pak01_dir.vpk`) with zero layout conflicts.

## Features
- **Instant Draft Advice (< 30 ms):** Highlights the best pick directly on the cards with win-rate edge badges, dims non-recommended cards (lighting them back up cleanly on hover), and flags when **Re-rolling** beats all three cards.
- **Full-Match Build & Item Awareness:** Tracks your own picks (handling absorbed upgrade components and live active/passive HUD rows), teammates' and enemies' builds (top-bar item categories, live Bullet/Spirit Resist %, purchase feed, and hovered tooltips), and honors your active-item cap (`0–4`).
- **Native Tab Ability Upgrade Guide:** Highlights the exact ability column and tier pill to click when you hold **Tab**, with an optional compact reminder above your AP counter when unspent AP can buy the next upgrade.
- **In-Game Escape Settings Menu:** Press **Escape** → **STREET BRAWL** to customize active-item limit, re-roll callouts, advice detail, Tab upgrade highlights, AP reminder, optional draft ability chart, card dimming, animation level, and UI scale.
- **Read-Only & Local:** Reads Deadlock's UI panels only — sends zero inputs to the match and uploads no match data.

## Requirements
- **Node.js 22.15+** (or 24 / 26) — zero Python or .NET dependencies.
- Local **Deadlock** installation (the packager patches layouts directly from your installed game; no Valve assets are stored in this repository).
- `Game citadel/addons` enabled in `<Deadlock>/game/citadel/gameinfo.gi` (CompLock already enables this).

## Build & Install
```bash
npm ci
npm run mod:install
```
This bundles the client-6883 pick engine, checks every lower-numbered addon VPK for file collisions, and writes `pakNN_dir.vpk` into `<Deadlock>/game/citadel/addons/`. Restart Deadlock to load the updated mod.

To remove the mod, delete its `pakNN_dir.vpk` file from `<Deadlock>/game/citadel/addons/`.

## Refreshing for a New Deadlock Patch
```bash
npm run data:refresh
npm test
npm run mod:install
```

## Development
```bash
npm run typecheck
npm test
npm run mod:build
```
*(The retired desktop screen-reader app remains preserved in Git history under tag `v0.8.0`.)*
