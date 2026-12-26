// Street Brawl Companion — event-driven in-game HUD runtime.
// Runs inside citadel_item_draft_panel (which stays mounted inside HudCore for the entire match & Hideout).
// Responsibilities:
//   1. Draft marks: the card to take, a star on the runner-up, or the game's own re-roll button. Wakes on
//      GlobalClassChanged + StyleClassesChanged, with a light poll only while a draft is open.
//   2. Your own items (draft picks + the HUD's item slots) and both teams' item categories & resists from the top bar.
//   3. Ability marks on #hud_signature: the next upgrade, and the ability to put a newly drafted imbue item on.
//   4. Live settings through SbcStore.
// Read-only with respect to gameplay: sends zero match inputs and talks to no gameplay server.
(function () {
  "use strict";
  var TAG = "[SBC] ";
  var DRAFT_POLL = 0.10;     // lightweight fallback ONLY while a draft is open (events wake at 0ms)
  var TAB_POLL = 0.10;       // fast update ONLY while Tab is held or an imbue is waiting
  var IDLE_WATCH = 1.2;      // ultra-light background check for unspent AP and new-match cleanup
  var TEAM_SUMMARY_MS = 450; // throttle top-bar 120-icon scan during drafts unless cards/stage change
  var DEAL_MS = 450;         // the game's reveal of a card takes 0.4s; the marks wait for the last one
  var IMBUE_MS = 8000;       // the game never says that an item was imbued, so its mark ends by itself
  var IMBUED_MS = 1400;
  var ROMAN = ["", "I", "II", "III"];
  var SCALES = [85, 90, 95, 100, 105, 110, 115, 120];
  var STORE_KEY = "SbcDraftRuntime";
  var NO_MARKS = { best: null, star: null, reroll: false, why: null };

  var root = $.GetContextPanel();
  var winRootCache = null, hudCache = null, topBarCache = null, roundLabel = null;
  var apAmountLabel = null, abilitiesBoxHooked = null, optBoxCache = null;
  var draftTimer = null, tabTimer = null, idleTimer = null;
  var lastKey = null, lastAdvice = null, lastLogged = {};

  // Global state tracked via GlobalClassChanged (0 ms latency).
  var gState = {
    draft: false, scoreboard: false, detail: false, shop: false, brawl: false, hideout: false
  };

  // Match-scoped tracking state.
  var taken = [], hudSeen = [], takenHero = null, lastStage = 0, lastEnemySig = "";
  var candidate = null, shownNames = "", spentNames = "", shownStage = "", dealtNames = "", dealAt = 0, sawDraftThisMatch = false, replayReset = true;
  // The holiday Broker's items and offers stay apart from everything the normal draft tracks.
  var brokerOwned = [], brokerCandidate = "", brokerNames = "", brokerSeen = false;

  // Imbue items just drafted and still to be put on an ability: { name, icon, slot, until, done }.
  var imbues = [], imbuedSlots = {}, imbueMenuState = null, imbueChoice = null;
  // The four ability icons and pip columns we marked, and the AP count last found to be too few.
  var abilitySlots = [], abilityMarked = false, shortAp = null;

  // Cached top-bar build summaries so 100ms draft polls don't re-walk 120 ModIcons when unchanged.
  var cachedSummaryAt = 0, cachedSummaryStage = "", cachedEnemySummary = null, cachedAllySummary = null;

  // Top-bar item rows during the draft: the bar we styled, its players, and every [panel, style] we wrote.
  var markedBar = null, barPlayers = [], barStyled = [];

  function ok(p) { return !!(p && (!p.IsValid || p.IsValid())); }
  function cancel(h) { if (h) { try { $.CancelScheduled(h); } catch (e) {} } return null; }
  function has(p, cls) { try { return ok(p) && p.BHasClass(cls); } catch (e) { return false; } }
  function flag(p, cls, on) { try { if (ok(p) && p.BHasClass(cls) !== !!on) p.SetHasClass(cls, !!on); } catch (e) {} }
  function textOf(p) { try { return ok(p) && typeof p.text === "string" ? p.text.replace(/\s+/g, " ").trim() : ""; } catch (e) { return ""; } }
  function find(p, id) { try { var f = ok(p) ? p.FindChildTraverse(id) : null; return ok(f) ? f : null; } catch (e) { return null; } }
  function kids(p) {
    var out = [], n = 0;
    try { n = ok(p) ? p.GetChildCount() : 0; } catch (e) {}
    for (var i = 0; i < n; i++) { var c = p.GetChild(i); if (ok(c)) out.push(c); }
    return out;
  }
  function byType(p, type, skip, out, depth) {
    out = out || []; depth = depth || 0;
    if (!ok(p) || depth > 12) return out;
    if (p.paneltype === type) { out.push(p); return out; }
    if (skip && skip[p.paneltype]) return out;
    var ch = kids(p);
    for (var i = 0; i < ch.length; i++) byType(ch[i], type, skip, out, depth + 1);
    return out;
  }
  function byClass(p, cls) {
    try { return ok(p) && p.FindChildrenWithClassTraverse ? (p.FindChildrenWithClassTraverse(cls) || []) : []; } catch (e) { return []; }
  }

  /** Walk all the way up to the top-level CitadelHud/WindowRoot (above .HudCore, so #TooltipManager & global classes are reachable). */
  function windowRoot() {
    if (ok(winRootCache)) return winRootCache;
    var cur = root, guard = 0, last = root;
    while (ok(cur) && guard++ < 40) {
      last = cur;
      try {
        var par = cur.GetParent();
        if (!ok(par)) break;
        cur = par;
      } catch (e) { break; }
    }
    winRootCache = last;
    return last;
  }

  function hud() {
    if (ok(hudCache)) return hudCache;
    var w = windowRoot();
    if (ok(w) && find(w, "TopBar")) { hudCache = w; return w; }
    var p = root, guard = 0, last = root;
    while (ok(p) && guard++ < 40) {
      last = p;
      if (find(p, "TopBar")) { hudCache = p; return p; }
      try { p = p.GetParent(); } catch (e) { break; }
    }
    hudCache = last;
    return last;
  }

  function topBar() {
    if (ok(topBarCache)) return topBarCache;
    topBarCache = find(hud(), "TopBar");
    return topBarCache;
  }

  function debugOn() { return typeof SbcCore !== "undefined" && SbcCore.debug === true; }
  /** Debug builds only. With a kind, the same line is not repeated until it changes. */
  function log(text, kind) {
    if (!debugOn() || (kind && lastLogged[kind] === text)) return;
    if (kind) lastLogged[kind] = text;
    $.Msg(TAG + text);
  }
  /** Errors go to the console, never on screen; a poll that keeps failing says so once. */
  function logError(text) {
    if (lastLogged.error === text) return;
    lastLogged.error = text;
    $.Msg(TAG + text);
  }

  // ---- single-instance lifecycle guard (cancels stale loops if Panorama reloads the layout) --------------------
  function runtimeStore() {
    try { if (typeof GameUI !== "undefined" && GameUI.CustomUIConfig) return GameUI.CustomUIConfig(); } catch (e) {}
    try {
      var w = windowRoot();
      if (ok(w)) { w.__SbcRuntimeStore = w.__SbcRuntimeStore || {}; return w.__SbcRuntimeStore; }
    } catch (e) {}
    try { globalThis.__SbcRuntimeStore = globalThis.__SbcRuntimeStore || {}; return globalThis.__SbcRuntimeStore; } catch (e) {}
    return {};
  }
  var storeObj = runtimeStore();
  var prevInst = storeObj[STORE_KEY];
  if (prevInst && typeof prevInst.cleanup === "function") {
    try { prevInst.cleanup(); } catch (e) {}
  }
  var GENERATION = ((prevInst && prevInst.generation) || 0) + 1;
  function isRetired() {
    if (!ok(root)) return true;
    var cur = storeObj[STORE_KEY];
    return !cur || cur.generation !== GENERATION;
  }
  function cleanupAll() {
    draftTimer = cancel(draftTimer);
    tabTimer = cancel(tabTimer);
    idleTimer = cancel(idleTimer);
    markBar(null, false);
    dropImbueMenu();
    hideMarks(options(), false);
    ["SbcStill", "SbcTopItems"].concat(SCALES.map(function (n) { return "SbcScale" + n; })).forEach(function (cls) { flag(root, cls, false); });
    ["SbcReroll", "SbcRerollTag"].forEach(function (id) {
      var part = find(root, id);
      if (part) { try { part.DeleteAsync(0); } catch (e) {} }
    });
    clearAbilityMarks(true);
  }
  storeObj[STORE_KEY] = { generation: GENERATION, cleanup: cleanupAll };

  function settings() {
    if (typeof SbcStore !== "undefined" && SbcStore.get) return SbcStore.get(root);
    return {
      recommendItems: true, maxActiveItems: 4, showReason: true, showReroll: true, showTeamItems: false,
      recommendUpgrades: true, recommendImbues: true, animations: true, uiScale: 100
    };
  }

  function hasAnyClassUp(from, classes) {
    var guard = 0;
    try {
      for (var p = from; ok(p) && guard++ < 40; p = p.GetParent()) {
        for (var i = 0; i < classes.length; i++) {
          if (has(p, classes[i])) return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function inHideout(w) {
    return gState.hideout || has(w, "InHideout") || has(w, "connectedToHideout") || hasAnyClassUp(root, ["InHideout", "connectedToHideout"]);
  }

  function scoreboardUp(from, top) {
    if (gState.scoreboard || gState.detail) return true;
    var abBox = ok(abilitiesBoxHooked) ? abilitiesBoxHooked : find(hud(), "AbilitiesContainer");
    if (ok(abBox) && (has(abBox, "gScoreboardOpen") || has(abBox, "gDetailView"))) return true;
    var guard = 0;
    try {
      for (var p = from; ok(p) && guard++ < 40; p = p.GetParent()) {
        if (has(p, "wants_scoreboard") || has(p, "gScoreboardOpen") || has(p, "gDetailView")) return true;
        if (p === top) break;
      }
    } catch (e) {}
    return false;
  }

  /** Hook StyleClassesChanged on #AbilitiesContainer (which carries stock GlobalClassListener for gScoreboardOpen/gDetailView/gShopOpen/gItemDraftOpen). */
  function hookAbilitiesContainer() {
    var box = find(hud(), "AbilitiesContainer");
    if (!ok(box) || abilitiesBoxHooked === box) return;
    abilitiesBoxHooked = box;
    if (has(box, "gItemDraftOpen")) gState.draft = true;
    try {
      $.RegisterEventHandler("StyleClassesChanged", box, function () {
        if (isRetired()) return;
        gState.scoreboard = has(box, "gScoreboardOpen");
        gState.detail = has(box, "gDetailView");
        gState.shop = has(box, "gShopOpen");
        if (has(box, "gItemDraftOpen") !== gState.draft) {
          gState.draft = has(box, "gItemDraftOpen");
          scheduleDraft();
        }
        scheduleTab();
        if (gState.draft || isDraftActive()) scheduleDraft();
      });
    } catch (e) {}
  }

  /** True when we are in Street Brawl (never activate Street Brawl ability guides in normal 6v6 Deadlock!). */
  function isStreetBrawl(w, bar, side) {
    // In Standard and Ranked the Broker's offer opens the same draft panel, so his draft alone proves nothing.
    if (gState.brawl || sawDraftThisMatch || (isDraftActive() && !has(root, "christmas"))) return true;
    if (has(w, "gStreetBrawl") || has(w, "gamemode_streetbrawl")) return true;
    if (has(bar, "gStreetBrawl") || has(bar, "gamemode_streetbrawl") || has(root, "gStreetBrawl")) return true;
    // Reject obvious 6v6 matches (>4 players on either team) when no Street Brawl class is present.
    if (side && (side.enemies.length > 4 || side.allies.length > 3)) return false;
    var sb = find(bar, "StretBrawlContainer");
    if (ok(sb) && has(bar, "gamemode_streetbrawl")) return true;
    return false;
  }

  /** True when post-game, replaying, or spectating someone else's match (still allow upgrading while dead waiting to respawn!). */
  function isSpectatingOrEnded(w, me) {
    if (has(w, "GameStatePostGame") || has(w, "replay_playback")) return true;
    if (has(w, "spec_mode") && !has(w, "viewing_as_player") && !ok(me)) return true;
    return false;
  }

  // ---- reading heroes, round, cards & resists -----------------------------------------------------------------
  function options() {
    if (!ok(optBoxCache)) optBoxCache = find(root, "OptionsContainer");
    return ok(optBoxCache) ? kids(optBoxCache) : [];
  }
  // The stock bonus slots are Image panels. Never inspect an unflagged
  // slot: Panorama reuses the panel and can leave an old texture on it.
  function iconItemName(icon, resolve) {
    if (!ok(icon)) return "";
    resolve = resolve || resolveCatalogName;
    var name = resolve(textOf(find(icon, "ItemName")) || textOf(find(icon, "ModName")));
    // Only accept identifiers that resolve to one of the catalog's own items.
    var attrs = ["item_id", "ability_id", "mod_name", "itemid", "abilityid", "mod_id", "src", "image"];
    for (var i = 0; !name && i < attrs.length; i++) {
      try { name = resolve(icon[attrs[i]]); } catch (e) {}
      if (!name) try { name = resolve(icon.GetAttributeString(attrs[i], "")); } catch (e) {}
    }
    if (!name) try { name = resolve(icon.GetImage && icon.GetImage()); } catch (e) {}
    return name || "";
  }
  function card(p) {
    var names = [], enhanced = [];
    for (var n = 1; n <= 2; n++) {
      if (!has(p, "hasBonus" + n)) continue;
      var icon = find(p, "BonusItem" + n);
      names.push(iconItemName(icon));
      enhanced.push(has(icon, "isIconEnhanced"));
    }
    var label = textOf(find(p, "ItemName"));
    return {
      name: label && (resolveAnyName(label) || iconItemName(find(p, "Item"), resolveAnyName) || label),
      enhanced: has(p, "isEnhanced") || has(find(p, "Item"), "isIconEnhanced"),
      legendary: has(p, "isLegendary"),
      rare: has(p, "isRare"),
      bonus: names.length > 0, bonusNames: names, bonusEnhanced: enhanced
    };
  }

  // Some clients expose only the tooltip text. Accept a complete group
  // with a matching main item, never an unrelated or pooled tooltip.
  var bonusStage = "", bonusReads = [];
  function readBonusTooltips(cards, stage) {
    var key = stage + "|" + cards.map(function (c) { return c.name + ":" + c.bonusEnhanced.join(","); }).join("|");
    if (key !== bonusStage) { bonusStage = key; bonusReads = []; }
    var tips = null;
    cards.forEach(function (c, index) {
      if (!c.bonus) return;
      var cached = bonusReads[index];
      if (cached) c.bonusNames = c.bonusNames.map(function (name, i) { return name || cached[i] || ""; });
      if (c.bonusNames.indexOf("") >= 0) {
        if (!tips) tips = byClass(find(windowRoot(), "TooltipManager"), "TooltipVisible")
          .filter(function (tip) { return tip.visible !== false && tip.paneltype === "CitadelTooltipModDetails"; })
          .map(function (tip) { return { name: resolveCatalogName(textOf(find(tip, "ModName"))), enhanced: has(tip, "IsEnhanced") }; });
        var main = resolveCatalogName(c.name);
        var extras = tips.filter(function (tip) { return tip.name !== main; });
        if (main && tips.length === c.bonusNames.length + 1 && extras.length === c.bonusNames.length &&
            extras.every(function (tip) { return !!tip.name; })) {
          var matching = extras.slice();
          var names = c.bonusNames.map(function (name, i) {
            var at = matching.findIndex(function (tip) { return tip.enhanced === c.bonusEnhanced[i] && (!name || tip.name === name); });
            return at < 0 ? "" : matching.splice(at, 1)[0].name;
          });
          if (names.indexOf("") < 0) c.bonusNames = names;
        }
      }
      bonusReads[index] = c.bonusNames.slice();
    });
  }
  function heroOf(player) {
    var badge = find(player, "HeroBadge"), id = null;
    try { id = badge ? badge.heroid : null; } catch (e) {}
    return typeof id === "number" && id > 0 ? id : null;
  }
  function teams(bar) {
    var mine = null, me = null, enemies = [], foes = [], allies = [], friends = [];
    if (!ok(bar)) return { hero: null, me: null, enemies: [], foes: [], allies: [], friends: [] };
    byType(bar, "CitadelHudTopBarTeam").forEach(function (team) {
      var players = byType(team, "CitadelHudTopBarPlayer");
      var local = players.filter(function (p) { return has(p, "LocalPlayer"); })[0];
      if (local) {
        me = local;
        mine = heroOf(local);
        players.forEach(function (p) {
          if (p === local) return;
          var id = heroOf(p);
          if (id) { allies.push(id); friends.push(p); }
        });
      } else {
        players.forEach(function (p) {
          var id = heroOf(p);
          if (id) { enemies.push(id); foes.push(p); }
        });
      }
    });
    return { hero: mine, me: me, enemies: mine ? enemies : [], foes: mine ? foes : [], allies: mine ? allies : [], friends: mine ? friends : [] };
  }

  function labels(p, out, depth) {
    out = out || []; depth = depth || 0;
    if (!ok(p) || depth > 8) return out;
    if (p.paneltype === "Label") out.push(p);
    var ch = kids(p);
    for (var i = 0; i < ch.length; i++) labels(ch[i], out, depth + 1);
    return out;
  }
  /** The numbers in a label. The words around them follow the game's language. */
  function numbersIn(label) {
    return (textOf(label).match(/\d+/g) || []).map(Number);
  }
  function readRound(bar) {
    if (!ok(bar)) return null;
    if (!ok(roundLabel) || !numbersIn(roundLabel).length) {
      var box = find(bar, "StretBrawlContainer");
      var title = byClass(box, "roundTitle");
      roundLabel = (title.length ? title : labels(box)).filter(function (l) { return numbersIn(l).length; })[0] || null;
    }
    var round = roundLabel ? numbersIn(roundLabel)[0] : 0;
    return round > 0 && round < 100 ? round : null;
  }
  /** "Choice N of M". Korean puts the total first; the choice is never the larger number. */
  function readPickCount() {
    var n = numbersIn(find(root, "CountLabel"));
    return n.length === 2 ? { no: Math.min(n[0], n[1]), of: Math.max(n[0], n[1]) } : null;
  }
  /** Re-rolls left; the game marks the panel "depleted" when there are none. */
  function readRerolls() {
    if (has(find(root, "ReRollPanel"), "depleted")) return 0;
    var n = numbersIn(find(root, "ReRollCount"));
    return n.length ? n[0] : null;
  }

  // ---- item names in the game's language, and your own items ---------------------------------------------------
  var localNames = null;
  function nameKeys(text) { return [text.toLowerCase(), text.toUpperCase().toLowerCase()]; }
  /** Localized name -> item id for every catalogue item; null where one name stands for two items. */
  function localizedItems() {
    if (localNames) return localNames;
    var map = {}, count = 0;
    if (typeof SbcCore === "undefined" || !SbcCore.catalogItems || !$.Localize) return map;
    SbcCore.catalogItems().forEach(function (item) {
      var text = "";
      try { text = String($.Localize("#" + item.id) || "").replace(/\s+/g, " ").trim(); } catch (e) {}
      if (!text || text.charAt(0) === "#") return;
      count++;
      nameKeys(text).forEach(function (key) {
        map[key] = Object.prototype.hasOwnProperty.call(map, key) && map[key] !== item.id ? null : item.id;
      });
    });
    log("item names: " + count + " of " + SbcCore.catalogItems().length + " localized");
    // The names can still be loading at HUD start: keep the map only once it has some.
    if (count) localNames = map;
    return map;
  }
  function resolveHit(raw) {
    if (!raw || (typeof raw !== "number" && typeof raw !== "string") || typeof SbcCore === "undefined" || !SbcCore.resolveItem) return null;
    if (typeof raw === "string") {
      var map = localizedItems(), keys = nameKeys(raw);
      for (var i = 0; i < keys.length; i++) {
        var id = Object.prototype.hasOwnProperty.call(map, keys[i]) ? map[keys[i]] : null;
        if (id) return SbcCore.resolveItem(id);
      }
    }
    return SbcCore.resolveItem(raw);
  }
  /** A normal item's name; null for the Broker's holiday items. */
  function resolveCatalogName(raw) {
    var hit = resolveHit(raw);
    return hit && !hit.broker ? hit.name : null;
  }
  function resolveAnyName(raw) {
    var hit = resolveHit(raw);
    return hit ? hit.name : null;
  }
  function isBrokerItem(name) {
    var hit = resolveHit(name);
    return !!(hit && hit.broker);
  }

  /**
   * Read your own equipped active & passive item names from real Deadlock & CompLock HUD bars:
   *   - #hud_passive_items (<Panel class="ability_container">, skips .empty/.Hidden)
   *   - #ActiveAbilitiesMenu & CompLock #HudppRowActives (<DraggableAbilityIcon class="ability_container">, skips .NoAbility/.empty)
   */
  function readOwnHudItems() {
    var h = hud(), out = [], probe = [];
    var containers = [find(h, "hud_passive_items"), find(h, "ActiveAbilitiesMenu"), find(h, "HudppRowActives")];
    for (var c = 0; c < containers.length; c++) {
      if (!ok(containers[c])) continue;
      var slots = byClass(containers[c], "ability_container");
      // Fallback for test mocks or custom layouts that use CitadelAbilityIcon / DraggableAbilityIcon without class.
      if (!slots.length) {
        slots = byType(containers[c], "DraggableAbilityIcon").concat(byType(containers[c], "CitadelAbilityIcon"));
      }
      for (var i = 0; i < slots.length; i++) {
        var slot = slots[i];
        if (!ok(slot) || has(slot, "empty") || has(slot, "Hidden") || has(slot, "NoAbility")) continue;
        var nm = byClass(slot, "ability_name")[0];
        var abAttr = "";
        try { abAttr = slot.GetAttributeString("ability_id", ""); } catch (e) {}
        var canonical = resolveAnyName(textOf(nm)) || resolveAnyName(abAttr) || resolveAnyName(slot.id || "");
        if (canonical && out.indexOf(canonical) < 0) out.push(canonical);
        probe.push(c + ":" + textOf(nm) + "|" + (slot.id || "") + "=" + (canonical || "?"));
      }
    }
    log("hud slots: " + probe.join("; "), "slots");
    return out;
  }

  /** Read revealed item category counts and live signed resists from a team's top-bar player panels. */
  function summarizeTeamBuild(playerPanels) {
    var weapon = 0, spirit = 0, vitality = 0;
    var bResSum = 0, bResN = 0, sResSum = 0, sResN = 0;
    for (var i = 0; i < playerPanels.length; i++) {
      var p = playerPanels[i];
      var mods = find(p, "PlayerModsContainer");
      if (ok(mods)) {
        var icons = byType(mods, "CitadelModIcon");
        var brokerIcons = byType(find(mods, "mod_christmas_broker"), "CitadelModIcon");
        for (var j = 0; j < icons.length; j++) {
          var ic = icons[j];
          if (brokerIcons.indexOf(ic) >= 0) continue;
          // Exact stock CSS contract (citadel_shop_mod_icon.vcss_c):
          //   .isHidden shows #ItemHidden ("?"), .hasAbility shows #ModIconImage, .isTier0/.unowned/.Locked are empty/locked.
          if (has(ic, "isHidden") || has(ic, "isTier0") || has(ic, "unowned") || has(ic, "Locked")) continue;
          var single = find(ic, "modIconContainer");
          if (single && (has(single, "unowned") || has(single, "isHidden"))) continue;
          // Require hasAbility if present, or fall back when ItemHidden isn't flagged in mock panels.
          var hidden = find(ic, "ItemHidden");
          if (!has(ic, "hasAbility") && ok(hidden) && hidden.visible) continue;
          if (has(ic, "isWeapon")) weapon++;
          else if (has(ic, "isTech")) spirit++;
          else if (has(ic, "isArmor")) vitality++;
        }
      }
      var details = find(p, "PlayerStatDetails");
      if (ok(details)) {
        var br = find(details, "Stat_BulletResist");
        var sr = find(details, "Stat_SpiritResist");
        var bm = /(-?\d{1,3})\s*%/.exec(textOf(br ? byClass(br, "statNumberSm")[0] : null));
        var sm = /(-?\d{1,3})\s*%/.exec(textOf(sr ? byClass(sr, "statNumberSm")[0] : null));
        if (bm) { bResSum += Number(bm[1]); bResN++; }
        if (sm) { sResSum += Number(sm[1]); sResN++; }
      }
    }
    return {
      weaponItems: weapon,
      spiritItems: spirit,
      vitalityItems: vitality,
      avgBulletResist: bResN ? Math.round(bResSum / bResN) : null,
      avgSpiritResist: sResN ? Math.round(sResSum / sResN) : null
    };
  }

  /** Track draft card selections accurately without committing on transient empty labels. A card carries "selected"
   *  only once clicked, and a click is a pick: when the next cards replace it before CHOICE N OF M changes, commit it. */
  function trackDraftPick(opts, cards) {
    var names = cards.map(function (c) { return c.name; }).join("|");
    if (names !== shownNames) { commitCandidate(); shownNames = names; spentNames = ""; }
    // The old cards stay up for a moment after their pick was counted.
    if (names === spentNames) return;
    for (var i = 0; i < opts.length; i++) {
      if (cards[i] && cards[i].name && isSelected(opts[i])) {
        if (candidate && candidate.name === cards[i].name &&
            candidate.bonusNames.filter(Boolean).length >= cards[i].bonusNames.filter(Boolean).length) continue;
        if (!candidate) { log("selected " + cards[i].name); [cards[i].name].concat(cards[i].bonusNames).forEach(waitForImbue); }
        candidate = cards[i];
      }
    }
  }
  function isSelected(p) { return has(p, "selected") || has(p, "Selected"); }
  /** Drop the components an upgrade absorbs from an owned-items list. */
  function pruneAbsorbed(list, name) {
    if (typeof SbcCore === "undefined" || !SbcCore.absorbedNames || !list.length) return list;
    var absorbed = SbcCore.absorbedNames(name, list);
    return absorbed && absorbed.length ? list.filter(function (n) { return absorbed.indexOf(n) < 0; }) : list;
  }
  function commitCandidate() {
    if (!candidate) return;
    [candidate.name].concat(candidate.bonusNames).forEach(function (name) {
      if (!name) return;
      taken = pruneAbsorbed(taken, name);
      hudSeen = pruneAbsorbed(hudSeen, name);
      if (taken.indexOf(name) < 0) taken.push(name);
    });
    log("took " + candidate.name + "; taken=[" + taken.join(", ") + "]");
    candidate = null;
    spentNames = shownNames;
    // A new item can change which upgrade comes next.
    shortAp = null;
  }
  function commitBroker() {
    addBrokerItem(brokerCandidate);
    brokerCandidate = "";
    brokerNames = "";
  }
  function addBrokerItem(name) {
    if (!isBrokerItem(name)) return;
    brokerSeen = true;
    if (brokerOwned.indexOf(name) < 0) brokerOwned.push(name);
  }
  function hasMatchState() {
    return !!(brokerSeen || taken.length || hudSeen.length || lastStage || sawDraftThisMatch || imbues.length);
  }
  function resetMatchState(heroId, enemySig) {
    if (hasMatchState()) log("match state reset (hero " + heroId + ", enemies " + enemySig + ")");
    taken = [];
    hudSeen = [];
    lastAdvice = null;
    sawDraftThisMatch = false;
    replayReset = true;
    candidate = null;
    shownNames = "";
    spentNames = "";
    shownStage = "";
    bonusStage = "";
    lastStage = 0;
    lastKey = null;
    cachedSummaryAt = 0;
    cachedSummaryStage = "";
    cachedEnemySummary = null;
    cachedAllySummary = null;
    imbues = [];
    imbuedSlots = {};
    imbueChoice = null;
    dropImbueMenu();
    shortAp = null;
    brokerOwned = [];
    brokerCandidate = "";
    brokerNames = "";
    brokerSeen = false;
    takenHero = heroId;
    lastEnemySig = enemySig;
    if (typeof SbcCore !== "undefined" && SbcCore.resetMatch) SbcCore.resetMatch();
  }
  function checkNewMatch(heroId, enemyHeroIds, round, choice) {
    var stage = (round || 0) * 100 + (choice || 0);
    var enemySig = (enemyHeroIds || []).slice().sort().join(",");
    var heroChanged = heroId && takenHero !== null && heroId !== takenHero;
    var roundReset = stage > 0 && stage < lastStage && round === 1;
    // Detect a full enemy-roster swap even if readRound returned null on a same-hero rematch.
    var rosterChanged = enemySig && lastEnemySig && enemySig !== lastEnemySig && (round === 1 || round === null || !taken.length);
    if (heroChanged || roundReset || rosterChanged) {
      resetMatchState(heroId, enemySig);
    } else {
      if (heroId) takenHero = heroId;
      if (enemySig) lastEnemySig = enemySig;
    }
    if (stage) lastStage = stage;
  }

  // ---- reading live ability ranks & AP -----------------------------------------------------------------------
  /**
   * Collect the 4 signature ability slots under #hud_signature.
   * Supports both real Deadlock 6891 layouts:
   *   - sibling layout: #abilities has 4 CitadelAbilityIcon + 4 sibling CitadelHudAbilityUpgradePips
   *   - nested layout:  4 CitadelAbilityIcon (or CitadelHudAbilityButton) wrapping CitadelHudAbilityUpgradePips
   */
  function signatureSlots() {
    var h = hud();
    var sig = find(h, "hud_signature");
    if (!ok(sig)) return [];
    var holder = find(sig, "abilities") || sig;
    var icons = [];
    var ch = kids(holder);
    for (var i = 0; i < ch.length; i++) {
      if (ch[i].paneltype === "CitadelAbilityIcon" || ch[i].paneltype === "CitadelHudAbilityButton") {
        icons.push(ch[i]);
      }
    }
    if (icons.length !== 4) {
      icons = byType(sig, "CitadelAbilityIcon");
      if (icons.length !== 4) icons = byType(sig, "CitadelHudAbilityButton");
    }
    var pips = byType(sig, "CitadelHudAbilityUpgradePips");
    var slots = [];
    if (icons.length === 4) {
      for (var s = 0; s < 4; s++) {
        var nestedPips = byType(icons[s], "CitadelHudAbilityUpgradePips")[0] || null;
        var slotPips = nestedPips || (pips.length === 4 ? pips[s] : null);
        slots.push({ icon: icons[s], pips: slotPips });
      }
      return slots;
    }
    if (pips.length === 4) {
      for (var p = 0; p < 4; p++) slots.push({ icon: null, pips: pips[p] });
      return slots;
    }
    return [];
  }

  function readRanksFromSignature(slots) {
    if (slots.length !== 4) return null;
    var out = [];
    for (var i = 0; i < 4; i++) {
      var pipRoot = slots[i].pips || slots[i].icon;
      var iconRoot = slots[i].icon || slots[i].pips;
      var u1 = find(pipRoot, "AbilityUnlock1"), u2 = find(pipRoot, "AbilityUnlock2"), u3 = find(pipRoot, "AbilityUnlock3");
      if (u1 && u2 && u3) {
        var r = (has(u1, "hasAbilityUpgrade") ? 1 : 0) + (has(u2, "hasAbilityUpgrade") ? 1 : 0) + (has(u3, "hasAbilityUpgrade") ? 1 : 0);
        out.push(r);
        continue;
      }
      var p1 = find(iconRoot, "Pip1"), p2 = find(iconRoot, "Pip2"), p3 = find(iconRoot, "Pip3");
      if (p1 && p2 && p3) {
        var pr = (has(p1, "upgraded") ? 1 : 0) + (has(p2, "upgraded") ? 1 : 0) + (has(p3, "upgraded") ? 1 : 0);
        out.push(pr);
        continue;
      }
      return null;
    }
    return out;
  }

  function readRanksFromTopBar(me) {
    if (!ok(me)) return null;
    var out = [];
    for (var slot = 1; slot <= 4; slot++) {
      var button = find(me, "AbilityButton" + slot);
      if (!button) return null;
      var p1 = find(button, "Pip1"), p2 = find(button, "Pip2"), p3 = find(button, "Pip3");
      if (!p1 || !p2 || !p3) return null;
      out.push((has(p1, "upgraded") ? 1 : 0) + (has(p2, "upgraded") ? 1 : 0) + (has(p3, "upgraded") ? 1 : 0));
    }
    return out;
  }

  function readAbilityPoints() {
    if (!ok(apAmountLabel)) {
      var box = find(hud(), "APContainer");
      apAmountLabel = ok(box) ? (byClass(box, "APCurrencyAmount")[0] || null) : null;
    }
    if (!ok(apAmountLabel)) return null;
    var m = /^(\d{1,2})$/.exec(textOf(apAmountLabel));
    return m ? Number(m[1]) : null;
  }

  // ---- marks on the ability bar -------------------------------------------------------------------------------
  // Only classes: the panels they show are part of the patched ability icon layout.
  var MARK_CLASSES = ["SbcGuide", "SbcNext", "SbcImbue", "SbcImbued"];
  var DRESS_CLASSES = ["SbcHud", "SbcStill"].concat(SCALES.map(function (n) { return "SbcScale" + n; }));
  function dressIcon(p, s) {
    flag(p, "SbcHud", true);
    flag(p, "SbcStill", !s.animations);
    for (var i = 0; i < SCALES.length; i++) flag(p, "SbcScale" + SCALES[i], s.uiScale === SCALES[i]);
  }
  function undress(p, classes) { classes.forEach(function (cls) { flag(p, cls, false); }); }
  /** Without `all`, the marks fade out and the panels stay ready for the next one. */
  function clearAbilityMarks(all) {
    if (!abilityMarked && !(all && abilitySlots.length)) return;
    abilitySlots.forEach(function (slot) {
      [slot.icon, slot.pips].forEach(function (p) { undress(p, all ? MARK_CLASSES.concat(DRESS_CLASSES) : MARK_CLASSES); });
      markPills(slot, 0);
    });
    abilityMarked = false;
    delete lastLogged.abilityMarks;
    if (all) abilitySlots = [];
  }
  function markPills(slot, tier) {
    for (var t = 1; t <= 3; t++) {
      var pill = find(slot.pips || slot.icon, "AbilityUnlock" + t);
      flag(pill, "SbcTierNext", t === tier);
    }
  }
  /** While we name an upgrade, "SbcGuide" hides the hero build's own suggestion so there are never two. */
  function markAbilities(slots, next, s) {
    if (slots.some(function (slot, i) { return !abilitySlots[i] || abilitySlots[i].icon !== slot.icon || abilitySlots[i].pips !== slot.pips; })) {
      clearAbilityMarks(true);
      abilitySlots = slots;
    }
    slots.forEach(function (slot, i) {
      var target = !!next && next.slot === i;
      var imbue = imbues.filter(function (im) { return im.slot === i; })[0] || null;
      [slot.icon, slot.pips].forEach(function (p) {
        dressIcon(p, s);
        flag(p, "SbcGuide", !!next);
      });
      flag(slot.icon, "SbcNext", target && !imbue);
      showImbue(slot.icon, imbue);
      markPills(slot, target ? next.tier : 0);
    });
    abilityMarked = true;
    log("ability marks: " + (next ? "next " + next.name + " " + ROMAN[next.tier] : "none")
      + (imbues.length ? "; " + imbues.map(function (im) { return (im.done ? "imbued " : "imbue ") + im.name + " on " + (im.slot + 1); }).join(", ") : ""), "abilityMarks");
  }

  // ---- imbue items --------------------------------------------------------------------------------------------
  function showImbue(icon, imbue) {
    if (imbue) setImage(find(icon, "SbcImbueIcon"), imbue.icon);
    flag(icon, "SbcImbue", !!imbue && !imbue.done);
    flag(icon, "SbcImbued", !!imbue && imbue.done);
  }
  function imbueTarget(name) {
    var hit = resolveHit(name), advice = hit && SbcCore.imbueAdvice(hit.name, takenHero);
    return advice ? { name: hit.name, icon: hit.icon, slot: advice.slot, until: 0, done: false } : null;
  }
  /** An item was taken. If it goes on an ability and the game has not asked which one, a mark waits for the ability bar. */
  function waitForImbue(name) {
    if (name && imbueChoice && imbueChoice.name === name) {
      if (imbueChoice.slot !== null) imbuedSlots[name] = imbueChoice.slot;
      log("imbue: " + name + " is on ability " + (imbueChoice.slot === null ? "?" : imbueChoice.slot + 1));
      return;
    }
    var target = name && settings().recommendImbues && imbuedSlots[name] === undefined ? imbueTarget(name) : null;
    if (!target) return;
    imbues = imbues.filter(function (im) { return im.name !== target.name; });
    imbues.push(target);
    log("imbue: " + target.name + " goes on ability " + (target.slot + 1));
  }
  /** The popup's icons take no mouse themselves ("hittestchildren" is off): the slot around each one does. */
  function hovering(icon) {
    try { return icon.GetParent().BHasHoverStyle(); } catch (e) { return false; }
  }
  /** The game's "Choose an ability to imbue" popup: the item's name and its four ability icons. */
  function imbueMenu() {
    var menu = find(windowRoot(), "SignatureSlotMenu"), popup = menu, guard = 0;
    try { while (ok(popup) && popup.paneltype !== "PopupActivatedAbilitiesSelection" && guard++ < 12) popup = popup.GetParent(); } catch (e) { return null; }
    if (!ok(popup) || !has(popup, "imbue") || has(popup, "Hidden") || popup.visible === false) return null;
    var icons = byType(menu, "CitadelAbilityIcon");
    return icons.length === 4 ? { name: resolveCatalogName(textOf(find(popup, "modNameToPurchase"))), icons: icons, slot: null } : null;
  }
  /** The game asks before it takes the card, and takes none when the popup is cancelled. No panel tells which ability
   *  was chosen, so it is the one under the mouse as the popup closes, and counts once the item is taken. */
  function watchImbueMenu(s) {
    var menu = imbueMenu(), was = imbueMenuState;
    if (menu) {
      var target = imbues.filter(function (im) { return im.name === menu.name; })[0] || imbueTarget(menu.name);
      menu.icons.forEach(function (icon, i) {
        dressIcon(icon, s);
        showImbue(icon, target && target.slot === i ? target : null);
        if (hovering(icon)) menu.slot = i;
      });
      if (!was) log("imbue menu: " + menu.name + (target ? ", marked ability " + (target.slot + 1) : ", no advice"));
      imbueMenuState = menu;
      return;
    }
    if (!was) return;
    dropImbueMenu();
    log("imbue menu closed: " + was.name + (was.slot === null ? ", no ability seen" : " on ability " + (was.slot + 1)));
    imbueChoice = was.name ? { name: was.name, slot: was.slot } : null;
    if (was.slot === null || !was.name || !imbues.some(function (im) { return im.name === was.name; })) return;
    imbuedSlots[was.name] = was.slot;
    imbues = imbues.filter(function (im) {
      if (im.name !== was.name) return true;
      im.done = true;
      im.slot = was.slot;
      if (im.until) im.until = Date.now() + IMBUED_MS;
      return !!im.until;
    });
  }
  function dropImbueMenu() {
    if (imbueMenuState) imbueMenuState.icons.forEach(function (icon) { undress(icon, MARK_CLASSES.concat(DRESS_CLASSES)); });
    imbueMenuState = null;
  }

  /** True while the HUD shows another hero: when we are dead the camera follows a teammate, and the HUD's item slots,
   *  abilities and AP follow that hero. The stock top bar marks us Dead and the followed hero SpectatorTarget.
   *  Dead with the camera still on us (SpectatorTarget on our own panel) leaves the HUD on our hero.
   *  Holding Tab brings back our own abilities and AP, but not our items. */
  var hudOtherAt = 0, tabOpenAt = 0;
  var TAB_SETTLE_MS = 200;
  var HUD_SETTLE_MS = 2000;
  function hudFollowsOther(side) {
    var dead = has(side.me, "Dead"), other = false;
    for (var i = 0; i < side.friends.length && !other; i++) other = has(side.friends[i], "SpectatorTarget");
    log("hud view: " + (dead ? "dead" : "alive") + (has(side.me, "SpectatorTarget") ? ", camera on us" : "") + (other ? ", camera on a teammate" : ""), "view");
    if (other || (dead && !has(side.me, "SpectatorTarget"))) hudOtherAt = Date.now();
    // The top bar classes can clear a frame before the item slots, abilities and AP switch back to our hero.
    return Date.now() - hudOtherAt < HUD_SETTLE_MS;
  }

  function updateAbilityHud() {
    hookAbilitiesContainer();
    var s = settings();
    var w = windowRoot();
    var bar = topBar();
    var tabOpen = scoreboardUp(bar || root, w);
    if (!tabOpen) tabOpenAt = 0;
    else if (!tabOpenAt) tabOpenAt = Date.now();
    if (tabOpen && markedBar) markBar(null, false);
    if (!s.recommendImbues) { imbues = []; dropImbueMenu(); }
    if ((!s.recommendUpgrades && !imbues.length && !imbueMenuState) || inHideout(w) || typeof SbcCore === "undefined" || !SbcCore.abilityAdvice) {
      clearAbilityMarks(true);
      return;
    }
    // Behind the draft, the shop and the screens between rounds the bar is not seen.
    if (!tabOpen && (gState.shop || isDraftActive() || has(w, "StreetBrawlInterstitial") || has(w, "GameStatePreGame") || has(w, "GameStatePreGameWait"))) {
      clearAbilityMarks(false);
      return;
    }
    if (imbues.length || imbueMenuState) watchImbueMenu(s);
    var ap = readAbilityPoints();
    // Live combat with nothing shown and nothing to buy: stop before walking the top bar and the abilities.
    if (!tabOpen && !imbues.length && !abilityMarked && (!ap || ap === shortAp)) return;

    var slots = signatureSlots();
    var side = teams(bar);
    if (!side.hero || slots.length !== 4 || !isStreetBrawl(w, bar, side) || isSpectatingOrEnded(w, side.me)) {
      clearAbilityMarks(true);
      return;
    }
    if (hudFollowsOther(side) && !(tabOpen && Date.now() - tabOpenAt >= TAB_SETTLE_MS)) {
      clearAbilityMarks(false);
      return;
    }

    var now = Date.now();
    imbues = imbues.filter(function (im) {
      if (!im.until) im.until = now + IMBUE_MS;
      return imbueMenuState || now < im.until;
    });

    var next = null, buy = null, ranks = null;
    shortAp = null;
    if (s.recommendUpgrades) {
      ranks = readRanksFromSignature(slots) || readRanksFromTopBar(side.me);
      next = nextUpgrade(side, ranks, ap);
      if (next) {
        var pill = find(slots[next.slot].pips || slots[next.slot].icon, "AbilityUnlock" + next.tier);
        var canBuy = next.canAfford || (ap === null && has(pill, "canAffordUpgrade"));
        if (canBuy) buy = next;
        else shortAp = ap;
      }
    }
    log("abilities: hero=" + side.hero + " ap=" + ap + " ranks=" + (ranks ? ranks.join(",") : "null") + " tab=" + tabOpen
      + " next=" + (next ? next.name + " " + ROMAN[next.tier] + " (" + next.cost + "AP)" : "none"), "abilities");
    if (buy || imbues.length) markAbilities(slots, buy, s);
    else clearAbilityMarks(false);
  }
  var planKey = null, planNext = null;
  function nextUpgrade(side, ranks, ap) {
    var context = { ownedItemNames: taken.concat(hudSeen), enemyHeroIds: side.enemies, imbuedSlots: imbuedSlots };
    var key = JSON.stringify([side.hero, ranks, ap, context]);
    if (key !== planKey) {
      planKey = key;
      planNext = null;
      try {
        var plan = SbcCore.abilityAdvice(side.hero, ranks, ap, context);
        planNext = plan && plan.ranksRead ? plan.next : null;
      } catch (e) { logError("ability advice failed: " + e); }
    }
    return planNext;
  }

  // ---- everyone's items under the top bar during the draft ---------------------------------------------------
  // The player panels load their own style sheets, so sbc.css cannot reach them: these are inline styles.
  function setBarStyle(p, prop, val) {
    if (!ok(p)) return;
    try {
      p.style[prop] = val;
      barStyled.push([p, prop.replace(/[A-Z]/g, function (c) { return "-" + c.toLowerCase(); })]);
    } catch (e) {}
  }
  function clearBarStyles() {
    for (var i = 0; i < barStyled.length; i++) {
      var p = barStyled[i][0];
      if (ok(p)) { try { p.ClearPropertyFromCode(barStyled[i][1]); } catch (e) {} }
    }
    barStyled = [];
    barPlayers = [];
  }
  function styleBarPlayer(p) {
    var nw = find(p, "PlayerNameNWContainer");
    var mods = find(p, "PlayerModsContainer");
    if (!ok(nw) || !ok(mods) || typeof p.ClearPropertyFromCode !== "function") return false;
    // PlayerInfoContainer reserves 94px for the portrait. Leave it and the ability
    // rows in the native flow even if Tab opens before the next draft poll.
    setBarStyle(nw, "opacity", "1");
    setBarStyle(nw, "height", "fit-children");
    setBarStyle(nw, "worldBlur", "none");
    setBarStyle(mods, "uiScale", "72%");
    return true;
  }
  function markBar(bar, on) {
    var target = on && ok(bar) ? bar : null;
    if (markedBar !== target) {
      clearBarStyles();
      markedBar = target;
    }
    if (!target) return;
    var players = byType(target, "CitadelHudTopBarPlayer");
    for (var i = 0; i < players.length; i++) {
      if (barPlayers.indexOf(players[i]) >= 0) continue;
      // A player whose name or item panels are not built yet is tried again on the next poll.
      if (styleBarPlayer(players[i])) barPlayers.push(players[i]);
    }
  }

  // ---- marks on the draft -------------------------------------------------------------------------------------
  function setText(p, text) { try { if (ok(p) && p.text !== text) p.text = text; } catch (e) {} }
  function setImage(p, src) { try { if (ok(p)) p.SetImage(src || ""); } catch (e) { logError("picture failed: " + e); } }
  /** Which cards to mark. Nothing unless the pick is a card we know; the runner-up and the re-roll need all three. */
  function marksFor(advice, s) {
    var pick = advice && s.recommendItems ? advice.cards[advice.pick] : null;
    if (!pick || !pick.known) return NO_MARKS;
    var whole = advice.decision !== "incomplete" && advice.cards.every(function (c) { return c.known; });
    var canReroll = !has(root, "OnDemandDraft") && !has(find(root, "ReRollPanel"), "depleted");
    if (whole && s.showReroll && advice.reroll && canReroll) return { best: null, star: advice.pick, reroll: true, why: null };
    var other = advice.alternativePosition;
    return {
      best: advice.pick,
      star: whole && advice.closeCall && other !== advice.pick && advice.cards[other] ? other : null,
      reroll: false,
      why: s.showReason ? advice.why : null
    };
  }
  function drawWhy(p, why) {
    var box = find(p, "SbcWhy");
    flag(box, "SbcEmpty", !why);
    if (!why) return;
    ["hero", "stat", "ability", "item"].forEach(function (kind) { flag(box, "SbcWhy_" + kind, why.kind === kind); });
    flag(find(p, "SbcWhyPicture"), "SbcEmpty", !why.icon);
    flag(box, "SbcNoPicture", !why.icon);
    if (why.icon) setImage(find(p, "SbcWhyIcon"), why.icon);
    var imbue = why.kind === "ability" && /^Imbue /.test(why.text);
    setText(find(p, "SbcWhyLead"), imbue ? "Imbue" : "");
    flag(find(p, "SbcWhyLead"), "SbcEmpty", !imbue);
    setText(find(p, "SbcWhyText"), imbue ? why.text.slice(6) : why.text);
  }
  /** The colour goes inside the game's button, whose width follows the language, behind its text. The label goes
   *  outside: the button's opacity mask cuts off whatever leaves its box. */
  function markReroll(on) {
    var button = on && !find(root, "SbcReroll") ? find(root, "ReRollButton") : null;
    if (button) {
      var mark = $.CreatePanel("Panel", button, "SbcReroll");
      var tag = $.CreatePanel("Label", find(root, "ReRollPanel"), "SbcRerollTag");
      setText(tag, localText("Citadel_HeroBuilds_AP_Next_Indicator", "Recommended"));
      try { mark.hittest = false; tag.hittest = false; } catch (e) {}
      try { button.MoveChildBefore(mark, byClass(button, "Content")[0]); } catch (e) {}
    }
    flag(root, "SbcRerollOn", on);
  }
  function localText(token, fallback) {
    var text = "";
    try { text = $.Localize("#" + token); } catch (e) {}
    return text && text.charAt(0) !== "#" ? text : fallback;
  }
  /** Classes only change with the cards or the call, so reading the same draft again never replays an animation. */
  function showMarks(advice, opts, s) {
    var marks = marksFor(advice, s);
    opts.forEach(function (p, i) {
      if (i === marks.best) drawWhy(p, marks.why);
      flag(p, "SbcBest", i === marks.best);
      flag(p, "SbcAlt", i === marks.star);
      flag(p, "SbcDim", marks.best !== null && i !== marks.best && i !== marks.star);
    });
    markReroll(marks.reroll);
    var name = function (i) { return i === null ? "-" : (i + 1) + ":" + advice.cards[i].name; };
    log("marks: best=" + name(marks.best) + " star=" + name(marks.star) + " reroll=" + marks.reroll
      + " why=" + (marks.why ? marks.why.kind + ":" + marks.why.text : "-"), "marks");
  }
  function dressDraft(s) {
    flag(root, "SbcStill", !s.animations);
    // Everyone's items sit under the top bar: shrink the stock title so the two never touch.
    flag(root, "SbcTopItems", s.showTeamItems);
    for (var i = 0; i < SCALES.length; i++) flag(root, "SbcScale" + SCALES[i], s.uiScale === SCALES[i]);
  }
  /** Fade the marks out. Once a card is taken the others stay dim until they are gone. */
  function hideMarks(opts, picked) {
    opts.forEach(function (p) {
      flag(p, "SbcBest", false);
      flag(p, "SbcAlt", false);
      if (!picked) flag(p, "SbcDim", false);
    });
    flag(root, "SbcRerollOn", false);
    delete lastLogged.marks;
  }

  /** True while cards are being dealt or one was already taken: no advice and no marks then. */
  function cardsBusy(opts, names) {
    var picked = names === spentNames || opts.some(function (p) { return isSelected(p) || has(p, "dismiss"); });
    if (names !== dealtNames || opts.some(function (p) { return has(p, "hidden") || has(p, "anticipation"); })) {
      dealtNames = names;
      dealAt = Date.now();
    }
    if (!picked && Date.now() - dealAt >= DEAL_MS) return false;
    hideMarks(opts, picked);
    return true;
  }

  // ---- draft evaluation loop (runs ONLY while draft is open!) -------------------------------------------------
  function isDraftActive() {
    if (has(root, "Waiting") || has(root, "Finish") || has(root, "ShowLogo") || has(root, "NoDraftsAvailable")) return false;
    var opts = options();
    return opts.length > 0;
  }

  /** Your items: picks tracked here and the HUD's item slots, then the Broker's. */
  function ownedNames(side) {
    // The HUD shows only some item slots at a time (a bonus item can leave it after the next pick), and Street
    // Brawl has no selling, so an item seen there stays owned for the match unless an upgrade absorbs it.
    var hudOwned = readOwnHudItems();
    if (hudFollowsOther(side)) hudOwned = [];
    for (var h = 0; h < hudOwned.length; h++) {
      var seen = hudOwned[h];
      if (isBrokerItem(seen)) { addBrokerItem(seen); continue; }
      if (hudSeen.indexOf(seen) >= 0 || taken.indexOf(seen) >= 0) continue;
      // The slots can still show a component just after its upgrade was taken.
      if (taken.concat(hudSeen).some(function (name) { return SbcCore.absorbedNames(name, [seen]).length; })) continue;
      taken = pruneAbsorbed(taken, seen);
      hudSeen = pruneAbsorbed(hudSeen, seen);
      hudSeen.push(seen);
    }
    var mergedOwned = taken.slice();
    for (var i = 0; i < hudSeen.length; i++) {
      if (mergedOwned.indexOf(hudSeen[i]) < 0) mergedOwned.push(hudSeen[i]);
    }
    return mergedOwned.concat(brokerOwned);
  }
  /** 5 with the Broker's extra active slot, unless you set a lower limit. */
  function activeLimit(s) { return brokerSeen && s.maxActiveItems === 4 ? 5 : s.maxActiveItems; }

  function readDraftInput(cards, side, round, choice, s) {
    // Throttle the top-bar item scan during a single draft choice to eliminate frame stutter.
    var stageKey = (round || 0) + ":" + (choice || 0) + ":" + shownNames + ":" + side.enemies.join(",");
    var now = Date.now();
    if (!cachedEnemySummary || stageKey !== cachedSummaryStage || (now - cachedSummaryAt) >= TEAM_SUMMARY_MS) {
      cachedEnemySummary = summarizeTeamBuild(side.foes);
      cachedAllySummary = summarizeTeamBuild(side.friends);
      cachedSummaryStage = stageKey;
      cachedSummaryAt = now;
    }

    return {
      cards: cards,
      heroId: side.hero,
      enemyHeroIds: side.enemies,
      allyHeroIds: side.allies,
      ownedItemNames: ownedNames(side),
      imbuedSlots: imbuedSlots,
      // The game shows other players' items as pictures without a name or id, so only their categories are known.
      enemyBuildSummary: cachedEnemySummary,
      allyBuildSummary: cachedAllySummary,
      round: round,
      choice: choice,
      rerolls: readRerolls(),
      maxActiveItems: activeLimit(s),
      holdPick: true
    };
  }

  /** The Broker uses this same panel with the class "christmas". The class can lag behind the cards, so readable cards decide. */
  function isBrokerDraft(cards) {
    var broker = cards.some(function (c) { return isBrokerItem(c.name); });
    return broker || (has(root, "christmas") && !cards.some(function (c) { return !!resolveCatalogName(c.name); }));
  }

  /** Standard and Ranked play 6v6 and show the Broker in this panel too; the results here are Street Brawl's. */
  function isLargeMatch(side) { return side.enemies.length > 4 || side.allies.length > 3; }

  /** A Broker offer: its hidden CountLabel is stale, and none of the normal draft's tracking or memory runs here. */
  function evaluateBroker(opts, cards, s) {
    var input;
    try {
      var bar = topBar(), side = teams(bar);
      // The item columns under the top bar would cover his sign and description.
      markBar(bar, false);
      if (isLargeMatch(side)) { hideMarks(opts, false); return; }
      commitCandidate();
      brokerSeen = true;
      var names = cards.map(function (c) { return c.name; });
      if (names.join("|") !== brokerNames) { commitBroker(); brokerNames = names.join("|"); }
      opts.forEach(function (p, i) { if (isSelected(p)) brokerCandidate = names[i]; });
      if (cardsBusy(opts, brokerNames)) return;
      input = {
        cards: names.map(function (name) { return { name: name }; }),
        heroId: side.hero,
        ownedItemNames: ownedNames(side),
        enemyHeroIds: side.enemies,
        imbuedSlots: imbuedSlots,
        maxActiveItems: activeLimit(s)
      };
    } catch (e) {
      logError("Broker read failed: " + e);
      hideMarks(opts, false);
      return;
    }
    advise("adviseBroker", input, opts, s);
  }

  /** Ask for advice when what we read changed, and mark the cards. True for a new call. */
  function advise(method, input, opts, s) {
    var key = method + JSON.stringify(input), fresh = key !== lastKey;
    try {
      if (fresh) {
        lastKey = key;
        lastAdvice = null;
        lastAdvice = SbcCore[method](input);
      }
      showMarks(lastAdvice, opts, s);
    } catch (e) {
      logError(method + " failed: " + e);
      hideMarks(opts, false);
      return false;
    }
    return fresh && !!lastAdvice;
  }

  function evaluateDraft() {
    if (isRetired()) return false;
    var s = settings();
    var startedAt = Date.now();
    if (has(windowRoot(), "GameStatePostGame") || inHideout(windowRoot())) {
      gState.draft = false;
      markBar(null, false);
      if (hasMatchState()) endMatch();
      return false;
    }
    dressDraft(s);
    // Cards can outlive the draft. Release the scoreboard before any card read or early return.
    var showTopItems = gState.draft && s.showTeamItems;
    if (markedBar && (!showTopItems || scoreboardUp(markedBar, windowRoot()))) markBar(null, false);
    var opts = [], cards;
    try { opts = options(); cards = opts.map(card); } catch (e) {
      logError("card read failed: " + e);
      markBar(null, false);
      hideMarks(opts, false);
      return false;
    }

    if (!isDraftActive()) {
      commitCandidate();
      commitBroker();
      bonusStage = shownNames = spentNames = dealtNames = "";
      markBar(markedBar, false);
      hideMarks(opts, false);
      lastKey = null;
      return false;
    }

    // Transient frame where cards are still hidden/anticipating/dismissing or ItemName hasn't resolved yet.
    var allHidden = opts.every(function (p) { return has(p, "hidden") || has(p, "anticipation") || has(p, "dismiss"); });
    if (allHidden || cards.some(function (c) { return !c.name; })) {
      if (allHidden) { commitCandidate(); shownNames = spentNames = ""; }
      dealtNames = "";
      hideMarks(opts, false);
      return true;
    }
    if (typeof SbcCore === "undefined" || !SbcCore.advise) { logError("the advice script did not load"); return true; }
    if (isBrokerDraft(cards)) { evaluateBroker(opts, cards, s); return true; }
    commitBroker();

    var input, label;
    try {
      var w = windowRoot();
      var bar = topBar();
      var side = teams(bar);
      var round = readRound(bar);
      // "CHOICE N OF M": M is 3, more when drafts from earlier rounds are still waiting.
      var count = readPickCount();
      // The advice wants this round's choice (1-3): the queue ends with this round's three drafts.
      var choice = count ? Math.max(1, Math.min(3, 3 - (count.of - count.no))) : null;

      // ORDER MATTERS: detect new match & commit previous draft pick BEFORE reading/merging item lists!
      checkNewMatch(side.hero, side.enemies, round, count && count.no);
      sawDraftThisMatch = true;
      var stage = round + ":" + (count ? count.no + "/" + count.of : "");
      if (count) {
        if (shownStage && stage !== shownStage) commitCandidate();
        shownStage = stage;
      }
      readBonusTooltips(cards, stage);
      trackDraftPick(opts, cards);

      markBar(bar, showTopItems && !scoreboardUp(side.me || bar, w));

      if (cardsBusy(opts, shownNames)) return true;
      label = "R" + round + "C" + choice + " (" + textOf(find(root, "CountLabel")) + ")";
      input = readDraftInput(cards, side, round, choice, s);
    } catch (e) {
      logError("read failed: " + e);
      hideMarks(opts, false);
      return true;
    }

    if (advise("advise", input, opts, s) && debugOn()) {
      var known = lastAdvice.cards, enemy = input.enemyBuildSummary;
      log("hooks: reroll=" + ok(find(root, "ReRollButton")) + " marks=" + opts.filter(function (p) { return ok(find(p, "SbcMarks")); }).length + "/" + opts.length
        + " teams=" + (input.allyHeroIds.length + 1) + "v" + input.enemyHeroIds.length + " abilities=" + signatureSlots().length
        + " ap=" + ok(find(hud(), "APContainer")), "hooks");
      log("cards " + label + ": " + cards.map(function (c, i) { return c.name + (known[i] && known[i].known ? "" : " (unknown)"); }).join(" | ")
        + "; own=[" + input.ownedItemNames.join(", ") + "] rerolls=" + input.rerolls
        + " enemy=" + enemy.weaponItems + "W/" + enemy.spiritItems + "S/" + enemy.vitalityItems + "V res=" + enemy.avgBulletResist + "/" + enemy.avgSpiritResist
        + "; call=" + lastAdvice.decision + " reroll=" + lastAdvice.reroll + " reason=" + (lastAdvice.reasons[0] || "-"));
      log("replay " + JSON.stringify({
        input: input, client: lastAdvice.catalogClient, reset: replayReset, observedAt: startedAt, elapsedMs: Date.now() - startedAt
      }));
      replayReset = false;
    }
    return true;
  }

  // ---- event-driven schedulers (sleep completely when idle!) --------------------------------------------------
  function scheduleDraft() {
    draftTimer = cancel(draftTimer);
    if (isRetired()) return;
    var s = settings();
    // The popup closes as its card is taken: read the choice first.
    if (s.recommendImbues && (isDraftActive() || imbueMenuState)) watchImbueMenu(s);
    var active = evaluateDraft();
    if (active || gState.draft) {
      draftTimer = $.Schedule(DRAFT_POLL, scheduleDraft);
    }
  }

  function scheduleTab() {
    tabTimer = cancel(tabTimer);
    if (isRetired()) return;
    updateAbilityHud();
    if (gState.scoreboard || gState.detail || ((imbues.length || imbueMenuState) && !isDraftActive())) {
      tabTimer = $.Schedule(TAB_POLL, scheduleTab);
    }
  }

  function endMatch() {
    commitCandidate();
    resetMatchState(null, "");
    hideMarks(options(), false);
    clearAbilityMarks(true);
  }

  function idleTick() {
    idleTimer = null;
    if (isRetired()) return;
    var w = windowRoot();
    if (!inHideout(w) && !has(w, "GameStatePostGame")) {
      if (!draftTimer && isDraftActive()) scheduleDraft();
      if (!tabTimer) scheduleTab();
    } else if (hasMatchState()) {
      endMatch();
    }
    idleTimer = $.Schedule(IDLE_WATCH, idleTick);
  }

  function onGlobalClass(name, state) {
    if (isRetired()) return;
    var on = !!state;
    if (name === "gItemDraftOpen") { gState.draft = on; scheduleDraft(); if (!on) scheduleTab(); }
    else if (name === "gScoreboardOpen") { gState.scoreboard = on; scheduleTab(); if (gState.draft || isDraftActive()) scheduleDraft(); }
    else if (name === "gDetailView") { gState.detail = on; scheduleTab(); }
    else if (name === "gShopOpen") { gState.shop = on; scheduleTab(); }
    else if (name === "gStreetBrawl") { gState.brawl = on; }
    else if (name === "InHideout" || name === "connectedToHideout") {
      gState.hideout = on;
      if (on) endMatch();
    }
  }

  // Hook Panorama events for 0 ms wakeup.
  try { $.RegisterForUnhandledEvent("GlobalClassChanged", onGlobalClass); } catch (e) {}
  try { $.RegisterEventHandler("StyleClassesChanged", root, function () { if (!isRetired()) scheduleDraft(); }); } catch (e) {}
  hookAbilitiesContainer();
  var optBox = find(root, "OptionsContainer");
  if (ok(optBox)) {
    optBoxCache = optBox;
    try { $.RegisterEventHandler("StyleClassesChanged", optBox, function () { if (!isRetired()) scheduleDraft(); }); } catch (e) {}
    try { $.RegisterEventHandler("PanelLoaded", optBox, function () { if (!isRetired()) scheduleDraft(); }); } catch (e) {}
  }

  // Live settings updates from Escape menu + load saved settings at HUD start.
  if (typeof SbcStore !== "undefined") {
    var onSettings = function () {
      if (isRetired()) return;
      scheduleDraft();
      updateAbilityHud();
    };
    SbcStore.onChange(onSettings);
    SbcStore.load(root, onSettings);
  }

  $.Msg(TAG + "HUD ready; pick logic " + (typeof SbcCore === "undefined" ? "MISSING" : "loaded (client " + SbcCore.catalogClient + ")"));
  scheduleDraft();
  scheduleTab();
  idleTimer = $.Schedule(IDLE_WATCH, idleTick);
})();
