<p align="center">
  <img src="docs/media/readme-header.png" width="100%" alt="Street Brawl Companion: three Deadlock draft cards in a row, the middle one ringed in blue and tagged Recommended, above the name.">
</p>

<p align="center">
  <a href="https://github.com/rndaom/StreetBrawlCompanion/releases/latest"><b>Download</b></a> ·
  <a href="#install">Install</a> ·
  <a href="#auto-update">Auto-update</a> ·
  <a href="#settings">Settings</a> ·
  <a href="https://github.com/rndaom/StreetBrawlCompanion/releases">Changelog</a>
</p>

<p align="center">
  <img src="docs/media/draft.jpg" width="960" alt="A Street Brawl draft on Infernus: Extra Charge has a blue ring, a Recommended tag and the reason Strongest on Infernus. Extra Stamina and Rapid Rounds are unmarked.">
</p>

## What it does

Street Brawl Companion marks the best draft pick and your next ability upgrade inside Deadlock's own HUD while you play Street Brawl. It is a Panorama mod, so there is no overlay window and nothing to alt-tab to: it reads what the game already shows and adds its advice to the same panels.

- **Draft pick.** The item to take gets a blue **Recommended** tag, with a reason of a few words, such as "Strong on Apollo". A star marks a close second.
- **Re-rolls.** When a new draw is likely to beat all three items, the game's own re-roll button lights up and the star marks the best item to keep.
- **Ability upgrades.** When you can buy your next upgrade, its ability pulses blue. Hold Tab to see which tier.
- **Imbues.** When the game asks which ability an item goes on, the best one is tagged **Imbue**.

Picks come from Street Brawl win rates on the current patch: how each item does on your hero, against the enemy heroes and beside the items you own. They also stay inside the active item limit you set.

It only reads the game's own HUD panels. It never clicks or buys anything, sends no match data anywhere, and keeps its settings on your PC. Every release is in the [changelog](https://github.com/rndaom/StreetBrawlCompanion/releases).

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/media/screen-reroll.jpg" alt="A weak draft: the Use Re-Roll button is blue and tagged Recommended, and a star marks Spirit Strike as the best item to keep.">
      <br><b>Re-roll</b> · when a new draw is likely to be better
    </td>
    <td width="33%" valign="top">
      <img src="docs/media/screen-abilities.jpg" alt="The ability panel while holding Tab: Flame Dash is tagged Recommended and its first upgrade is blue, with 6 ability points to spend.">
      <br><b>Upgrade</b> · the next one you can buy
    </td>
    <td width="33%" valign="top">
      <img src="docs/media/screen-imbue.jpg" alt="The game asks which ability to imbue with Quicksilver Reload, and Napalm is tagged Imbue.">
      <br><b>Imbue</b> · the ability to put the item on
    </td>
  </tr>
</table>

## Install

You need Deadlock on Windows, or on Linux through Proton.
<img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Frndaom.github.io%2FStreetBrawlCompanion%2Fversion.json&query=%24.clientVersion&label=built%20for%20deadlock%20client&style=flat-square&labelColor=0E100C&color=FFB13D" alt="Deadlock client the current release is built for">

**The easy way:** set up [auto-update](#auto-update) and press **Play**. On the first launch it installs the mod into the next free slot and turns on the `addons` folder for you.

**By hand:**

1. Download `street_brawl_companion_dir.vpk` from the [latest release](https://github.com/rndaom/StreetBrawlCompanion/releases/latest).
2. Copy it into `<Deadlock>/game/citadel/addons/` and rename it to the next free `pakNN_dir.vpk`, for example `pak08_dir.vpk` if `pak01` to `pak07` are taken.
3. Launch Deadlock and queue for Street Brawl. The companion appears in your first draft.

**Running CompLock HUD++?** You're already set up: CompLock loads the `addons` folder, and the companion never touches its layouts.

<details>
<summary><b>Not using CompLock?</b> Turn on the addons folder first</summary>
<br>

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
<br>

Delete the mod's `pakNN_dir.vpk` from the `addons` folder. If you set up auto-update, also remove `sbc-launch` from Deadlock's Launch Options, or it installs the mod again on the next launch.
</details>

## Auto-update

Add one line to Deadlock's **Launch Options** in Steam and the mod keeps itself current. Each time you press **Play** it checks for a new release, swaps in the new file and restores the `addons` lines if a patch removed them. Offline, or anything looks wrong? The game simply starts as normal.

- **Linux:** download [`sbc-launch.sh`](https://github.com/rndaom/StreetBrawlCompanion/releases/latest/download/sbc-launch.sh), run `chmod +x sbc-launch.sh`, and set Launch Options to `/path/to/sbc-launch.sh %command%`. Already using a launcher such as CompLock's `deadlock-launch`? Put this one in front: `/path/to/sbc-launch.sh /path/to/deadlock-launch %command%`.
- **Windows:** download [`sbc-launch.cmd`](https://github.com/rndaom/StreetBrawlCompanion/releases/latest/download/sbc-launch.cmd) and [`sbc-launch.ps1`](https://github.com/rndaom/StreetBrawlCompanion/releases/latest/download/sbc-launch.ps1) into one folder, and set Launch Options to `"C:\path\to\sbc-launch.cmd" %command%`.

<details>
<summary><b>How it keeps you safe</b></summary>
<br>

- Downloads only from this repository's GitHub releases, with short time limits so a slow network never holds up your game.
- Checks that the file is a real Deadlock pack, carries the mod's marker and matches the published SHA-256 before it replaces anything.
- Swaps the file in one step, so a failed download never leaves a half-written mod behind.
- In the game folder it only touches its own `pakNN_dir.vpk` and the `addons` lines in `gameinfo.gi`.
- To check by hand, run `sbc-launch.sh --check` on Linux, or `sbc-launch.sh --update-only` to update without starting the game. On Windows use `powershell -File sbc-launch.ps1 -Check` or `-UpdateOnly`.
</details>

Launched without it? When a newer version is out, the bottom of the settings page says so, with buttons to open the release page or copy the link.

## Settings

Press **Escape** and open **Street Brawl**. Changes are saved between sessions.

<img src="docs/media/screen-settings.jpg" width="720" alt="The Street Brawl settings page with its Draft, Abilities and Display sections.">

| Setting | Default | What it does |
| :-- | :-- | :-- |
| **Draft** | | |
| Recommend items | On | Marks the item to take. |
| Active items | Any | The most items with a button to press it will recommend: 0 to 3, or Any for as many as the game has slots. |
| Show reason | On | The few words under the recommended item. |
| Recommend re-rolls | On | Marks the re-roll button when a new draw is likely to be better. |
| Show everyone's items | Off | Every player's items under the top bar while you draft. |
| **Abilities** | | |
| Recommend upgrades | On | Marks your next ability upgrade. |
| Recommend imbues | On | Marks the ability to put a new imbue item on. |
| **Display** | | |
| Animations | On | Motion of the marks. |
| Size | 100% | Size of the marks, from 85% to 120%. |

## Help

- **Nothing in your draft?** The companion only runs in Street Brawl, never in 6v6 or while spectating. If **Escape** has no **Street Brawl** entry, the game isn't loading the mod: check the file name, the folder and the `gameinfo.gi` lines under [Install](#install). If the entry is there, make sure **Recommend items** is on.
- **Deadlock just patched?** The auto-updater restores the `addons` lines on every launch, and new releases follow game patches. The badge under [Install](#install) shows the client the current release is built for.
- **Found a bug?** Look for `[SBC]` lines in the game console and [open an issue](https://github.com/rndaom/StreetBrawlCompanion/issues/new/choose) with what you see. Security problems go to [SECURITY.md](SECURITY.md), not a public issue.

## Building from source

Needs Node.js 22.15 or newer and a local Deadlock install. The packager patches the game's own layouts from your installed `pak01_dir.vpk` at build time, so no Valve files live in this repository.

```bash
npm ci
npm test
npm run mod:install   # build and install into <Deadlock>/game/citadel/addons/
```

After a Deadlock patch, `npm run data:refresh` pulls new game data and statistics, and `npm run mod:manifest` updates `docs/version.json` for the release. The Panorama scripts live in `mod/src/`, the scoring and settings in `src/`, and the packager and launchers in `scripts/`. `python3 mod/tools/brand/brand.py` redraws the README banner and the GitHub share card with the game's own fonts. Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

### Checking recommendations

Run `npm run replay` for 2,200 deterministic simulated drafts across the roster. CI and `npm run data:refresh` run this check. It checks catalog IDs, tiers, icons, repeatability and invalid recommendations. Node timings measure scoring only.

- `npm run replay -- --count 5000 --heroes` changes the simulation size and prints per-hero counts.
- `npm run replay -- --input path/to/console.log` reads local `[SBC] replay` lines from the console of a build made with `npm run mod:install -- --debug`. Use a log from the same client. The HUD timing includes the script's panel updates and excludes engine rendering. The re-roll Brier score measures forecasts against improvements in displayed score for matching before/after offers recorded after the stats snapshot. Smaller is better. No usable pairs gives a null result.
- For regression fixtures, provide one JSON object per line with an `input` matching `ModInput` and optional `expectedCards`, `expectedPick`, `expectedReroll` and `reset` fields. Use item names in card order and set `reset` at match boundaries. A mismatch fails the run.
- `npm run replay -- --baseline earlier.json` compares an older Street Brawl statistics snapshot with later results from the same patch window. It tests the historical item ranking within each hero and tier, skipping wider windows, fewer than 500 additional observations per item and ambiguous rounding. This assumes cumulative counts and cannot establish the effect of a particular draft decision.

## Credits

Street Brawl statistics and the hero and item catalog come from [deadlock-api.com](https://deadlock-api.com), and game data files from [SteamTracking's GameTracking-Deadlock](https://github.com/SteamTracking/GameTracking-Deadlock). Built to sit beside CompLock HUD++ without touching its layouts.

<sub>The screenshots are real captures from Street Brawl bot matches. Street Brawl Companion is an unofficial fan-made mod, not affiliated with or endorsed by Valve; Deadlock is a trademark of Valve Corporation. The retired desktop app is kept at tag <a href="https://github.com/rndaom/StreetBrawlCompanion/releases/tag/v0.8.0"><code>v0.8.0</code></a>.</sub>

<p align="center">
  <sub><a href="CONTRIBUTING.md">Contributing</a> · <a href="https://github.com/rndaom/StreetBrawlCompanion/releases">Releases</a> · <a href="SECURITY.md">Security</a> · <a href="LICENSE">MIT license</a> · Made by <a href="https://rndaom.com">Random</a></sub>
</p>
