<p align="center">
  <img src="docs/media/readme-header.png" width="100%" alt="Street Brawl Companion: three Deadlock draft cards in a row, the middle weapon card stamped Best pick +3.1 and the other two tagged +0.4 and -1.2, above the name.">
</p>

<p align="center">
  <a href="https://github.com/rndaom/StreetBrawlCompanion/releases/latest"><b>Download</b></a> ·
  <a href="#install">Install</a> ·
  <a href="#auto-update">Auto-update</a> ·
  <a href="#settings">Settings</a> ·
  <a href="https://github.com/rndaom/StreetBrawlCompanion/releases">Changelog</a>
</p>

<p align="center">
  <img src="docs/media/draft.jpg" width="960" alt="A Street Brawl draft on Apollo with the mod on: Torment Pulse is stamped Best pick +8.6, the column on the left says it wins 52% of 128k games and pairs well with your Healbane, the other two cards show -2.4 and +2.9, and every player's items sit under the top bar.">
</p>

## What it does

Street Brawl Companion shows draft picks, builds and ability order inside Deadlock's own HUD while you play Street Brawl. It is a Panorama mod, so there is no overlay window and nothing to alt-tab to: it reads what the game already shows and adds its advice to the same panels.

- **Draft pick.** The stamp marks the recommended card. Each signed pick score compares the card with its tier average using historical results, bonuses and build fit. Hover for the historical win rate. A score of +3 does not predict a three-point increase in your chance of winning.
- **Pick reasons.** A short column beside the cards explains the call with real Street Brawl numbers for your hero, and keeps your picks inside the active-item cap you set.
- **Everyone's items.** While you draft, every player's items show under their portrait in the top bar, for both teams.
- **Card details.** Hover a card for its stats, Enhanced changes, Legendary effects and up to two bonus items. If a bonus stays unread, use **Identify bonus** to match its icon. Imbue items name the ability to imbue.
- **Ability upgrades.** Hold Tab and the next upgrade lights up on your own ability bar. When AP is waiting, a line above the bar names the upgrades to buy. The full upgrade chart on the draft screen is an option in settings.

It only reads the game's own HUD panels. It never clicks or buys anything, sends no match data anywhere, and keeps its settings on your PC.

## In the source build (unreleased)

- **Draft decisions.** The first line explains what separates the pick from its closest eligible alternative. **Lean** marks close calls, **Situational** marks limited evidence or constraints, and **Check** marks an incomplete comparison. Alternatives stay bright in all three cases. Confidence reflects sample size, read quality and the gap between cards.
- **Bonus items.** If an icon stays unread, the advisor checks whether a lower-tier bonus could change the winner. Two-slot estimates use conservative bounds. You can skip an optional identification or match the icon manually.
- **Re-rolls.** The percentage estimates the chance of a higher-scoring pick in one new draw. It uses weighted draws without replacement and estimates for Enhanced cards and bonuses. Rare promotions are excluded. The recommendation also accounts for later choices and the remaining re-roll budget.
- **Build plan.** Open **Escape → Street Brawl → Match** to see strengths, gaps, threats and possible targets for the next two choices. Newly seen enemy items may have been hidden earlier. The planner gives small bonuses to picks that fill gaps or set up strong pairs.
- **Ability order.** In **Match**, select the slot you imbued for each item, or leave it unset. Confirmed imbues, your build and enemy damage can break ties between well-sampled upgrades at the same AP cost. The mod never assumes you followed its imbue suggestion.
- **Draft history.** Enable it in **Match** before drafting to review offers, choices, alternatives and warnings after the match. The last 40 offers stay in the current HUD window until you turn it off, the next match starts or the window is destroyed.

## New in 0.10.0

- **The Broker.** His holiday offers get their own call, based on how often each item won for your hero, or for everyone when your hero has too few games. His active items count toward your active limit.
- The panels move out of the way of the new holiday draft screen.
- Win rates, items and heroes are updated for Deadlock client 6950, and Seraphim Wings has its new description.
- Picks explain their closest alternative, and the **Match** tab adds a build plan, confirmed imbues and a draft history.
- A failed update check is tried again within the same session.
- The Windows launcher stops waiting on a stalled download and works when the game path contains `[` or `]`.

Every release is in the [changelog](https://github.com/rndaom/StreetBrawlCompanion/releases).

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screen-advice.jpg" alt="A weak draft on Apollo: the column on the left says Re-roll, or take Opening Rounds, Opening Rounds is tagged Best here -0.5, and the re-roll button is marked Recommended.">
      <br><b>Re-roll call</b> · when a fresh draft beats all three cards
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screen-abilities.jpg" alt="Your ability bar while holding Tab: the tier I pill of the second ability is lit as the next upgrade, with 6 AP to spend.">
      <br><b>Tab highlight</b> · the next upgrade on your own ability bar
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screen-ap-reminder.jpg" alt="Above the ability bar: Spend 12 AP: Riposte I, Riposte II, Flawless Advance I.">
      <br><b>Unspent AP reminder</b> · the upgrades to buy, in order
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screen-top-bar.jpg" alt="The top bar during a round 3 draft, with each player's items under their portrait for both teams. Enemy items you haven't seen yet show as a question mark.">
      <br><b>Everyone's items</b> · both teams' builds while you draft
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screen-details.jpg" alt="Card details for Cultist Sacrifice: tier 3, its effect, six stats with their values, 52.2% wins in 13,577 games on Abrams, then Bonus item +2.0 and the bonus, Close Quarters, with its three stats.">
      <br><b>Card details</b> · stats and bonus items for the hovered card
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screen-bonus-picker.jpg" alt="The Identify bonus picker for Cultist Sacrifice: Weapon, Vitality and Spirit tabs above a grid of weapon item icons.">
      <br><b>Identify bonus</b> · match a bonus icon the mod could not read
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

Launched without it? When a newer version is out, an `UPDATE` badge appears next to **Street Brawl** in the Escape menu, with buttons to open the release page or copy the link.

## Settings

Press **Escape** and open **Street Brawl**. Changes are saved between sessions.

<img src="docs/media/screen-settings.jpg" width="300" alt="The Street Brawl settings in the Escape menu, Draft tab: Enable Companion, Max Active Items, Re-roll Callouts, Advice Detail and Everyone's Items.">

| Setting | Default | What it does |
| :-- | :-- | :-- |
| **Draft** | | |
| Enable Companion | On | Master switch for every overlay. |
| Max Active Items | Any | How many active items (ones with a button to press) it recommends: 0 to 3, or Any. |
| Re-roll Callouts | On | Flags a re-roll when its expected value beats keeping the best available card. |
| Advice Detail | Full | How much explanation sits beside the cards: Full, Compact or Pick Only. |
| Everyone's Items | On | Every player's items under the top bar while you draft. |
| **Abilities** | | |
| Tab Upgrade Highlight | On | Lights up the next ability and tier when you hold Tab. |
| Unspent AP Reminder | On | Names the next upgrades above your ability bar while AP is waiting. |
| Draft Ability Chart | Off | Adds the full 4×3 upgrade chart to the draft screen. |
| **Look** | | |
| Dim Other Cards | On | Steps back the cards you shouldn't take. |
| Animations | Full | Motion for stamps, entrances and pulses: Full, Reduced or Off. |
| UI Scale | 100% | Size of the companion's text and badges, from 85% to 120%. |
| Console Diagnostics | Off | Prints local draft inputs and processing times to the console, including observed builds. |
| **Match** | | |
| Draft History | Off | Retains draft decisions in memory for review. Disabling it clears the history. |

## Help

- **Nothing in your draft?** The companion only runs in Street Brawl, never in 6v6 or while spectating. If **Escape** has no **Street Brawl** entry, the game isn't loading the mod: check the file name, the folder and the `gameinfo.gi` lines under [Install](#install). If the entry is there, make sure **Enable Companion** is on.
- **Deadlock just patched?** The auto-updater restores the `addons` lines on every launch, and new releases follow game patches. The badge under [Install](#install) shows the client the current release is built for.
- **Found a bug?** Turn on **Console Diagnostics**, look for `[SBC]` lines in the game console, and [open an issue](https://github.com/rndaom/StreetBrawlCompanion/issues/new/choose) with what you see. Security problems go to [SECURITY.md](SECURITY.md), not a public issue.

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
- `npm run replay -- --input path/to/console.log` reads local `[SBC] replay` lines from Console Diagnostics. Use a log from the same client. The HUD timing includes the script's panel updates and excludes engine rendering. The re-roll Brier score measures forecasts against improvements in displayed score for matching before/after offers recorded after the stats snapshot. Smaller is better. No usable pairs gives a null result.
- For regression fixtures, provide one JSON object per line with an `input` matching `ModInput` and optional `expectedCards`, `expectedPick`, `expectedReroll` and `reset` fields. Use item names in card order and set `reset` at match boundaries. A mismatch fails the run.
- `npm run replay -- --baseline earlier.json` compares an older Street Brawl statistics snapshot with later results from the same patch window. It tests the historical item ranking within each hero and tier, skipping wider windows, fewer than 500 additional observations per item and ambiguous rounding. This assumes cumulative counts and cannot establish the effect of a particular draft decision.

## Credits

Street Brawl statistics and the hero and item catalog come from [deadlock-api.com](https://deadlock-api.com), and game data files from [SteamTracking's GameTracking-Deadlock](https://github.com/SteamTracking/GameTracking-Deadlock). Built to sit beside CompLock HUD++ without touching its layouts.

<sub>The screenshots are real captures from Street Brawl bot matches. Street Brawl Companion is an unofficial fan-made mod, not affiliated with or endorsed by Valve; Deadlock is a trademark of Valve Corporation. The retired desktop app is kept at tag <a href="https://github.com/rndaom/StreetBrawlCompanion/releases/tag/v0.8.0"><code>v0.8.0</code></a>.</sub>

<p align="center">
  <sub><a href="CONTRIBUTING.md">Contributing</a> · <a href="https://github.com/rndaom/StreetBrawlCompanion/releases">Releases</a> · <a href="SECURITY.md">Security</a> · <a href="LICENSE">MIT license</a> · Made by <a href="https://rndaom.com">Random</a></sub>
</p>
