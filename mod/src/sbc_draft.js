// Street Brawl Companion — event-driven in-game HUD runtime.
// Runs inside citadel_item_draft_panel (which stays mounted inside HudCore for the entire match & Hideout).
// Responsibilities:
//   1. Instant (<30ms) Street Brawl draft advice via GlobalClassChanged + StyleClassesChanged (zero heavy polling in combat).
//   2. Multi-source item tracking for yourself, your teammates, and enemies (draft tracking + own HUD active/passive rows
//      + #RecentPurchasesContainer with async retries + passive scoreboard tooltips/#OwnedByList + top-bar category & resist profiles).
//   3. Native Tab ability upgrade highlights right on #hud_signature's ability columns & #AbilityUnlock1..3 tier pills,
//      plus an optional unspent-AP reminder above #hud_signature (Street Brawl only, never while spectating or in 6v6).
//   4. Live settings integration with SbcStore / Escape-menu SbcSettingsMenu.
// Read-only with respect to gameplay: sends zero match inputs and talks to no gameplay server.
(function () {
  "use strict";
  var TAG = "[SBC] ";
  var DRAFT_POLL = 0.10;     // lightweight fallback ONLY while a draft is open (events wake at 0ms)
  var TAB_POLL = 0.10;       // fast update ONLY while Tab is held (instant jump after clicking an upgrade)
  var IDLE_WATCH = 1.2;      // ultra-light background check ONLY for unspent AP reminder / new-match cleanup
  var TEAM_SUMMARY_MS = 450; // throttle top-bar 120-icon scan during drafts unless cards/stage change
  var AP_NUDGE_MS = 20000;   // auto-hide AP reminder after 20s at the same AP count
  var CATEGORIES = ["weapon", "vitality", "spirit"];
  var ROMAN = ["", "I", "II", "III", "IV", "V"];
  var TIER_COSTS = [1, 2, 5];
  var SCALES = [85, 90, 95, 100, 105, 110, 115, 120];
  var STORE_KEY = "SbcDraftRuntime";

  var root = $.GetContextPanel();
  var winRootCache = null, hudCache = null, topBarCache = null, roundLabel = null, apNudgeHost = null;
  var apAmountLabel = null, recentListHooked = null, abilitiesBoxHooked = null, optBoxCache = null;
  var draftTimer = null, tabTimer = null, idleTimer = null, retryTimers = [];
  var lastKey = null, lastAbilityKey = null, lastLoggedAbilityKey = null, swapParity = false, lastHudProbe = "";

  // Global state tracked via GlobalClassChanged (0 ms latency).
  var gState = {
    draft: false, scoreboard: false, detail: false, shop: false, brawl: false, hideout: false
  };

  // Match-scoped tracking state.
  var taken = [], hudSeen = [], takenHero = null, lastStage = 0, lastEnemySig = "";
  var candidate = null, shownNames = "", shownStage = "", sawDraftThisMatch = false;
  var heroFeedItems = {};     // heroId (string) -> string[] of exact resolved item names
  var enemyCounts = {}, enemySnapshots = {};
  var lastApValue = 0, apStandingSince = 0;
  var imbueReminder = "", imbueUntil = 0;
  // The holiday Broker's items and offers stay apart from everything the normal draft tracks.
  var brokerOwned = [], brokerCandidate = "", brokerNames = "", brokerSeen = false;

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
    for (var i = 0; i < retryTimers.length; i++) cancel(retryTimers[i]);
    retryTimers = [];
    markBar(null, false);
  }
  storeObj[STORE_KEY] = { generation: GENERATION, cleanup: cleanupAll };

  function settings() {
    if (typeof SbcStore !== "undefined" && SbcStore.get) return SbcStore.get(root);
    return {
      enabled: true, maxActiveItems: 4, showReroll: true, reasonDetail: "full", showTeamItems: true, matchReview: false,
      tabAbilityGuide: true, apReminder: true, draftAbilityChart: false, dimOtherCards: true,
      animations: "full", uiScale: 100, debugProbe: false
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
        var sb = has(box, "gScoreboardOpen") || has(box, "gDetailView");
        gState.scoreboard = has(box, "gScoreboardOpen");
        gState.detail = has(box, "gDetailView");
        gState.shop = has(box, "gShopOpen");
        if (has(box, "gItemDraftOpen") !== gState.draft) {
          gState.draft = has(box, "gItemDraftOpen");
          scheduleDraft();
        }
        if (sb) scheduleTab();
        else updateAbilityHud();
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
  var bonusStage = "", bonusReads = [], manualBonuses = {};
  function readBonusTooltips(cards, stage) {
    var key = stage + "|" + cards.map(function (c) { return c.name + ":" + c.bonusEnhanced.join(","); }).join("|");
    if (key !== bonusStage) { bonusStage = key; bonusReads = []; manualBonuses = {}; closePicker(); }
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
      c.bonusNames.forEach(function (name, i) {
        var slot = index + "-" + i;
        if (name) delete manualBonuses[slot];
        else if (manualBonuses[slot]) c.bonusNames[i] = manualBonuses[slot];
      });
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

  function labels(p, skip, out, depth) {
    out = out || []; depth = depth || 0;
    if (!ok(p) || depth > 8 || (skip && skip[p.paneltype])) return out;
    if (p.paneltype === "Label") out.push(p);
    var ch = kids(p);
    for (var i = 0; i < ch.length; i++) labels(ch[i], skip, out, depth + 1);
    return out;
  }
  function numberIn(list, pattern) {
    for (var i = 0; i < list.length; i++) {
      var m = pattern.exec(textOf(list[i]));
      if (m) return { value: Number(m[1]), label: list[i] };
    }
    return null;
  }
  function readRound(bar) {
    if (!ok(bar)) return null;
    var found = ok(roundLabel) ? numberIn([roundLabel], /round\s+(\d{1,2})/i) : null;
    if (!found) {
      var sb = find(bar, "StretBrawlContainer");
      if (sb) found = numberIn(labels(sb), /round\s+(\d{1,2})/i);
      if (!found) {
        found = numberIn(labels(bar, { CitadelHudTopBarTeam: 1, CitadelHudTopBarPlayer: 1, CitadelObjectivesMap: 1, CitadelHudTopBarChat: 1 }), /round\s+(\d{1,2})/i);
      }
      roundLabel = found ? found.label : null;
    }
    return found ? found.value : null;
  }

  // ---- multi-source item tracking (self, allies, enemies) -----------------------------------------------------
  function resolveHit(raw) {
    if (!raw || (typeof raw !== "number" && typeof raw !== "string") || typeof SbcCore === "undefined" || !SbcCore.resolveItem) return null;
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

  /** Record an item observed on a hero and prune any absorbed upgrade components. */
  function recordHeroItem(heroId, rawName) {
    if (!heroId || !rawName) return false;
    var canonical = resolveCatalogName(rawName);
    if (!canonical) return false;
    var k = String(heroId);
    if (!heroFeedItems[k]) heroFeedItems[k] = [];
    if (typeof SbcCore !== "undefined" && SbcCore.absorbedNames && heroFeedItems[k].length) {
      var absorbed = SbcCore.absorbedNames(canonical, heroFeedItems[k]);
      if (absorbed && absorbed.length) {
        heroFeedItems[k] = heroFeedItems[k].filter(function (n) { return absorbed.indexOf(n) < 0; });
      }
    }
    if (heroFeedItems[k].indexOf(canonical) < 0) {
      heroFeedItems[k].push(canonical);
      return true;
    }
    return false;
  }

  function matchHeroByName(heroNameText) {
    var want = (heroNameText || "").toUpperCase().trim();
    if (!want) return 0;
    var bar = topBar();
    if (!ok(bar)) return 0;
    var players = byType(bar, "CitadelHudTopBarPlayer");
    for (var i = 0; i < players.length; i++) {
      var hLbl = byClass(players[i], "HeroName")[0];
      if (textOf(hLbl).toUpperCase() === want) {
        var id = heroOf(players[i]);
        if (id) return id;
      }
    }
    return 0;
  }

  /** Read a single #RecentPurchasesContainer row with async retries (mirrors CompLock hudpp_buys.js). */
  function ingestPurchaseRow(r, tries) {
    if (isRetired() || !ok(r) || has(windowRoot(), "GameStatePostGame")) return false;
    var nameEl = byClass(r, "recentModPurchaseName")[0];
    var itemName = textOf(nameEl);
    var seenVal = "";
    try { seenVal = r.GetAttributeString("SbcBuySeen", ""); } catch (e) {}
    if (tries === 0 && r._sbcRetryActive) return false;

    var heroImg = find(r, "RecentPurchaseHeroImage");
    var hid = 0;
    try { hid = ok(heroImg) && typeof heroImg.heroid === "number" ? heroImg.heroid : 0; } catch (e) {}
    if (!hid) {
      var heroLbl = byClass(r, "HudppBuyHero")[0] || byClass(r, "recentHeroName")[0];
      if (ok(heroLbl)) hid = matchHeroByName(textOf(heroLbl));
    }
    if (itemName && hid > 0) {
      r._sbcRetryActive = false;
      var purchase = hid + "|" + itemName;
      if (seenVal === purchase) return false;
      try { r.SetAttributeString("SbcBuySeen", purchase); } catch (e) {}
      var canonical = resolveCatalogName(itemName);
      if (canonical) {
        recordHeroItem(hid, canonical);
        return true;
      }
      return false;
    }
    if (tries < 3) {
      r._sbcRetryActive = true;
      var delay = itemName ? 0.35 : 0.10;
      var th = $.Schedule(delay, function () {
        if (ok(r)) r._sbcRetryActive = false;
        if (!isRetired()) ingestPurchaseRow(r, tries + 1);
      });
      retryTimers.push(th);
      if (retryTimers.length > 24) retryTimers.shift();
    } else {
      r._sbcRetryActive = false;
    }
    return false;
  }

  /** Scan #CitadelHudHeroShop -> #RecentPurchasesContainer for all players' purchases. */
  function scanRecentPurchases() {
    var h = hud();
    var shop = find(h, "CitadelHudHeroShop");
    if (!ok(shop)) return 0;
    var list = find(shop, "RecentPurchasesContainer");
    if (!ok(list)) return 0;
    if (recentListHooked !== list) {
      recentListHooked = list;
      try { $.RegisterEventHandler("PanelLoaded", list, function () { if (!isRetired()) scanRecentPurchases(); }); } catch (e) {}
      try { $.RegisterEventHandler("StyleClassesChanged", list, function () { if (!isRetired()) scanRecentPurchases(); }); } catch (e) {}
    }
    var added = 0;
    var rows = kids(list);
    for (var i = 0; i < rows.length; i++) {
      if (ingestPurchaseRow(rows[i], 0)) added++;
    }
    return added;
  }

  /**
   * Read your own equipped active & passive item names from real Deadlock & CompLock HUD bars:
   *   - #hud_passive_items (<Panel class="ability_container">, skips .empty/.Hidden)
   *   - #ActiveAbilitiesMenu & CompLock #HudppRowActives (<DraggableAbilityIcon class="ability_container">, skips .NoAbility/.empty)
   */
  function readOwnHudItems() {
    var h = hud(), out = [], probe = settings().debugProbe ? [] : null;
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
        if (probe) probe.push(c + ":" + textOf(nm) + "|" + abAttr + "|" + (slot.id || "") + "|" + (slot.paneltype || "") + "=" + (canonical || "?"));
      }
    }
    if (probe) {
      var sig = probe.join("; ");
      if (sig !== lastHudProbe) { lastHudProbe = sig; $.Msg(TAG + "hud slots: " + sig); }
    }
    return out;
  }

  /** Read revealed item category counts and live signed resists from a team's top-bar player panels. */
  function summarizeTeamBuild(playerPanels, counts) {
    var weapon = 0, spirit = 0, vitality = 0;
    var bResSum = 0, bResN = 0, sResSum = 0, sResN = 0;
    for (var i = 0; i < playerPanels.length; i++) {
      var p = playerPanels[i];
      var w = weapon, s = spirit, v = vitality;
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
      if (counts) counts[heroOf(p)] = { weaponItems: weapon - w, spiritItems: spirit - s, vitalityItems: vitality - v };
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

  /** Collect exact observed items for a list of hero IDs (preserving duplicates across players). */
  function feedItemsForHeroes(heroIds) {
    var out = [];
    for (var i = 0; i < heroIds.length; i++) {
      var list = heroFeedItems[String(heroIds[i])];
      if (list) for (var j = 0; j < list.length; j++) out.push(list[j]);
    }
    return out;
  }

  // A new observation may be a previously hidden item. Compare the last draft
  // of each round, never two polls or two rerolls of the same choice.
  function enemySeats(heroIds, round) {
    return heroIds.map(function (id) {
      var names = (heroFeedItems[id] || []).slice();
      var snapshot = enemySnapshots[id], counts = enemyCounts[id] || {};
      if (round && (!snapshot || round > snapshot.round)) {
        snapshot = enemySnapshots[id] = { round: round, prior: snapshot ? snapshot.current : null };
      }
      if (snapshot && round === snapshot.round) snapshot.current = names;
      return {
        heroId: id, itemNames: names,
        newItems: snapshot && round === snapshot.round && snapshot.prior
          ? names.filter(function (name) { return snapshot.prior.indexOf(name) < 0; }) : [],
        weaponItems: counts.weaponItems || 0, spiritItems: counts.spiritItems || 0, vitalityItems: counts.vitalityItems || 0
      };
    });
  }

  function isHoveringPanel(p) {
    if (!ok(p)) return false;
    try { if (p.BHasHoverStyle && p.BHasHoverStyle()) return true; } catch (e) {}
    try { if (p.BHasDescendantHoverStyle && p.BHasDescendantHoverStyle()) return true; } catch (e) {}
    return has(p, "SpectateHover") || has(p, "hover");
  }

  /**
   * Passively record hovered item names when the player checks tooltips on Tab.
   * Reads from WindowRoot -> #TooltipManager -> CitadelTooltipModDetails (#ModName + #OwnedByList hero badges!).
   */
  function captureHoveredTooltip(side) {
    var tips = find(windowRoot(), "TooltipManager");
    if (!ok(tips)) return;
    // Look for an active CitadelTooltipModDetails tooltip panel (ignore collapsed pooled tooltips).
    var detailPanels = byType(tips, "CitadelTooltipModDetails");
    var tip = null;
    for (var d = 0; d < detailPanels.length; d++) {
      if (ok(detailPanels[d]) && detailPanels[d].visible !== false) { tip = detailPanels[d]; break; }
    }
    var scope = tip || tips;
    var nameLbl = find(scope, "ModName") || byClass(scope, "ModName")[0] || find(scope, "ItemName") || byClass(scope, "modName")[0];
    var txt = textOf(nameLbl);
    if (!txt) return;
    var canonical = resolveCatalogName(txt);
    if (!canonical) return;

    // Preferred attribution: #OwnedByList inside CitadelTooltipModDetails lists every hero who owns the hovered item!
    var attributed = false;
    var ownedList = find(scope, "OwnedByList");
    if (ok(ownedList)) {
      var imgs = byType(ownedList, "CitadelHeroImage");
      for (var k = 0; k < imgs.length; k++) {
        var hid = 0;
        try { hid = typeof imgs[k].heroid === "number" ? imgs[k].heroid : 0; } catch (e) {}
        if (hid > 0) {
          recordHeroItem(hid, canonical);
          attributed = true;
        }
      }
    }
    if (attributed) return;

    // Fallback attribution: hovered top-bar player panel.
    var all = side.foes.concat(side.friends);
    for (var i = 0; i < all.length; i++) {
      if (isHoveringPanel(all[i])) {
        var phid = heroOf(all[i]);
        if (phid) recordHeroItem(phid, canonical);
        return;
      }
    }
  }

  /** Track draft card selections accurately without committing on transient empty labels. A card carries "selected"
   *  only once clicked, and a click is a pick: when the next cards replace it before CHOICE N OF M changes, commit it. */
  function trackDraftPick(opts, cards) {
    var names = cards.map(function (c) { return c.name; }).join("|");
    if (names !== shownNames) { commitCandidate(); shownNames = names; }
    for (var i = 0; i < opts.length; i++) {
      if (cards[i] && cards[i].name && (has(opts[i], "selected") || has(opts[i], "Selected"))) {
        if (candidate && candidate.name === cards[i].name &&
            candidate.bonusNames.filter(Boolean).length >= cards[i].bonusNames.filter(Boolean).length) continue;
        if (settings().debugProbe) $.Msg(TAG + "selected " + cards[i].name);
        candidate = cards[i];
        var chosen = lastAdvice && lastAdvice.cards[i];
        if (chosen && chosen.name === candidate.name) {
          var targets = [chosen.main].concat(chosen.bonuses).filter(function (item) { return item && item.imbue; });
          if (targets.length) {
            imbueReminder = targets.map(function (item) { return item.name + " · " + imbueLine(item); }).join("   /   ");
            imbueUntil = Date.now() + 8000;
            lastAbilityKey = null;
          }
        }
      }
    }
  }
  /** Drop the components an upgrade absorbs from an owned-items list. */
  function pruneAbsorbed(list, name) {
    if (typeof SbcCore === "undefined" || !SbcCore.absorbedNames || !list.length) return list;
    var absorbed = SbcCore.absorbedNames(name, list);
    return absorbed && absorbed.length ? list.filter(function (n) { return absorbed.indexOf(n) < 0; }) : list;
  }
  function commitCandidate() {
    if (!candidate) return;
    if (settings().enabled && typeof SbcCore !== "undefined" && SbcCore.recordChoice) SbcCore.recordChoice(root, candidate);
    [candidate.name].concat(candidate.bonusNames).forEach(function (name) {
      if (!name) return;
      taken = pruneAbsorbed(taken, name);
      hudSeen = pruneAbsorbed(hudSeen, name);
      if (takenHero && heroFeedItems[takenHero]) heroFeedItems[takenHero] = pruneAbsorbed(heroFeedItems[takenHero], name);
      if (taken.indexOf(name) < 0) taken.push(name);
    });
    if (settings().debugProbe) $.Msg(TAG + "took " + candidate.name + "; taken=[" + taken.join(", ") + "]");
    candidate = null;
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
    if (brokerSeen || taken.length || hudSeen.length || lastStage || sawDraftThisMatch || lastApValue > 0) return true;
    for (var k in heroFeedItems) if (Object.prototype.hasOwnProperty.call(heroFeedItems, k)) return true;
    return false;
  }
  function resetMatchState(heroId, enemySig) {
    if (settings().debugProbe && hasMatchState()) $.Msg(TAG + "match state reset (hero " + heroId + ", enemies " + enemySig + ")");
    if (typeof SbcCore !== "undefined" && SbcCore.finishReview) SbcCore.finishReview(root);
    taken = [];
    hudSeen = [];
    heroFeedItems = {};
    enemyCounts = {};
    enemySnapshots = {};
    lastAdvice = null;
    sawDraftThisMatch = false;
    candidate = null;
    shownNames = "";
    shownStage = "";
    bonusStage = "";
    lastStage = 0;
    lastKey = null;
    lastAbilityKey = null;
    lastApValue = 0;
    apStandingSince = 0;
    cachedSummaryAt = 0;
    cachedSummaryStage = "";
    cachedEnemySummary = null;
    cachedAllySummary = null;
    imbueUntil = 0;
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

  // ---- reading live ability ranks & AP + native Tab ability upgrade guidance ----------------------------------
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

  function readAbilityRanks(me) {
    var sig = readRanksFromSignature(signatureSlots());
    return sig || readRanksFromTopBar(me);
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

  function ensureApNudge() {
    if (ok(apNudgeHost)) return apNudgeHost;
    var container = find(hud(), "AbilitiesContainer");
    if (!ok(container)) return null;
    var existing = find(container, "SbcApNudgeHost");
    if (ok(existing)) { apNudgeHost = existing; return apNudgeHost; }
    apNudgeHost = $.CreatePanel("Panel", container, "SbcApNudgeHost");
    try { apNudgeHost.hittest = false; apNudgeHost.hittestchildren = false; } catch (e) {}
    try { apNudgeHost.BLoadLayout("file://{resources}/layout/sbc_ap_nudge.xml", false, false); } catch (e) {}
    return apNudgeHost;
  }

  function clearAbilityMarks(slots) {
    for (var i = 0; i < slots.length; i++) {
      var icon = slots[i].icon, pips = slots[i].pips;
      var targets = [icon, pips];
      for (var k = 0; k < targets.length; k++) {
        if (!ok(targets[k])) continue;
        flag(targets[k], "SbcUpgradeNext", false);
        flag(targets[k], "SbcUpgradeCanAfford", false);
        flag(targets[k], "SbcUpgradeSave", false);
      }
      var pipRoot = pips || icon;
      for (var t = 1; t <= 3; t++) {
        var pill = find(pipRoot, "AbilityUnlock" + t);
        flag(pill, "SbcTierNext", false);
        flag(pill, "SbcTierSave", false);
        flag(pill, "SbcTierNeutral", false);
      }
    }
  }

  function setApNudge(visible, text, afford, uiScale) {
    if (!visible && !ok(apNudgeHost)) return;
    var host = ensureApNudge();
    if (!ok(host)) return;
    var pill = find(host, "SbcApNudge") || host;
    flag(host, "SbcShow", !!visible);
    flag(pill, "SbcShow", !!visible);
    flag(pill, "SbcAfford", !!afford);
    if (typeof uiScale === "number") {
      for (var i = 0; i < SCALES.length; i++) flag(host, "SbcScale" + SCALES[i], uiScale === SCALES[i]);
    }
    var lbl = find(host, "SbcApNudgeText");
    if (ok(lbl) && typeof text === "string" && lbl.text !== text) lbl.text = text;
  }

  function formatSpendChain(spendNow) {
    var parts = [];
    for (var i = 0; i < spendNow.length && i < 3; i++) {
      parts.push(spendNow[i].name.toUpperCase() + " " + ROMAN[spendNow[i].tier]);
    }
    return parts.join(" › ");
  }

  /** True while the HUD shows another hero: when we are dead the camera follows a teammate, and the HUD's item slots,
   *  abilities and AP follow that hero. The stock top bar marks us Dead and the followed hero SpectatorTarget.
   *  Dead with the camera still on us (SpectatorTarget on our own panel) leaves the HUD on our hero. */
  var lastHudView = "", hudOtherAt = 0;
  var HUD_SETTLE_MS = 2000;
  function hudFollowsOther(side) {
    var dead = has(side.me, "Dead"), other = false;
    for (var i = 0; i < side.friends.length && !other; i++) other = has(side.friends[i], "SpectatorTarget");
    if (settings().debugProbe) {
      var view = (dead ? "dead" : "alive") + (has(side.me, "SpectatorTarget") ? ", camera on us" : "") + (other ? ", camera on a teammate" : "");
      if (view !== lastHudView) { lastHudView = view; $.Msg(TAG + "hud view: " + view); }
    }
    var follows = other || (dead && !has(side.me, "SpectatorTarget"));
    if (follows) hudOtherAt = Date.now();
    return follows;
  }

  function updateAbilityHud() {
    hookAbilitiesContainer();
    var s = settings();
    var w = windowRoot();
    var bar = topBar();
    var tabOpen = scoreboardUp(bar || root, w);
    if (tabOpen && markedBar) markBar(null, false);
    var draftActive = isDraftActive();
    var ap = readAbilityPoints();

    // Always capture hovered item tooltips on Tab even if Tab Upgrade Highlight is disabled!
    if (s.enabled && tabOpen && !inHideout(w) && !has(w, "GameStatePostGame")) {
      var hoverSide = teams(bar);
      captureHoveredTooltip(hoverSide);
    }

    if (!s.enabled || inHideout(w) || typeof SbcCore === "undefined" || !SbcCore.abilityAdvice) {
      clearAbilityMarks(signatureSlots());
      setApNudge(false, "", false, s.uiScale);
      return;
    }

    // Fast path during live combat (not holding Tab, not drafting, no AP standing, no nudge visible): avoid walking TopBar/abilities!
    if (!tabOpen && !draftActive && (!ap || ap <= 0) && !ok(apNudgeHost) && Date.now() >= imbueUntil) {
      lastApValue = 0;
      apStandingSince = 0;
      return;
    }

    var slots = signatureSlots();
    var side = teams(bar);
    if (!side.hero || !isStreetBrawl(w, bar, side) || isSpectatingOrEnded(w, side.me)) {
      clearAbilityMarks(slots);
      setApNudge(false, "", false, s.uiScale);
      return;
    }
    if (hudFollowsOther(side)) {
      clearAbilityMarks(slots);
      setApNudge(false, "", false, s.uiScale);
      lastAbilityKey = null;
      return;
    }

    var ranks = readAbilityRanks(side.me);
    var interstitial = has(w, "StreetBrawlInterstitial") || has(w, "GameStatePreGame") || has(w, "GameStatePreGameWait");
    var canShowNudgeNow = !tabOpen && !draftActive && !interstitial && !gState.shop;

    // Only count the auto-hide timer while the reminder can actually be seen (never expire it during a draft!).
    var now = Date.now();
    if (ap && ap > 0) {
      if (ap !== lastApValue) {
        lastApValue = ap;
        apStandingSince = canShowNudgeNow ? now : 0;
      } else if (canShowNudgeNow && apStandingSince === 0) {
        apStandingSince = now;
      } else if (draftActive || interstitial) {
        apStandingSince = 0;
      }
    } else {
      lastApValue = 0;
      apStandingSince = 0;
    }

    var confirmed = SbcCore.confirmedImbues ? SbcCore.confirmedImbues(root) : {};
    var enemies = feedItemsForHeroes(side.enemies);
    var abKey = [side.hero, taken, hudSeen, side.enemies, enemies, JSON.stringify(confirmed),
      ranks ? ranks.join(",") : "-", ap === null ? "-" : ap, tabOpen ? 1 : 0,
      draftActive ? 1 : 0, interstitial ? 1 : 0, slots.length,
      s.tabAbilityGuide ? 1 : 0, s.apReminder ? 1 : 0, s.animations, s.uiScale].join("|");
    var nudgeExpired = apStandingSince > 0 && (now - apStandingSince) > AP_NUDGE_MS;
    if (canShowNudgeNow && now < imbueUntil && side.hero === takenHero) {
      clearAbilityMarks(slots);
      setApNudge(true, imbueReminder, true, s.uiScale);
      lastAbilityKey = null;
      return;
    }
    if (abKey === lastAbilityKey && (!ap || nudgeExpired)) {
      if (nudgeExpired) setApNudge(false, "", false, s.uiScale);
      return;
    }
    lastAbilityKey = abKey;

    var plan = SbcCore.abilityAdvice(side.hero, ranks, ap, {
      ownedItemNames: taken.concat(hudSeen), enemyHeroIds: side.enemies, enemyItemNames: enemies, imbuedSlots: confirmed
    });
    if (s.debugProbe && abKey !== lastLoggedAbilityKey && (tabOpen || (canShowNudgeNow && ap && ap > 0))) {
      lastLoggedAbilityKey = abKey;
      var pipsCount = 0;
      for (var pi = 0; pi < slots.length; pi++) if (ok(slots[pi].pips)) pipsCount++;
      $.Msg(TAG + "abilities: hero=" + side.hero + " ap=" + ap + " ranks=" + (ranks ? ranks.join(",") : "null")
        + " slots=" + slots.length + " pips=" + pipsCount + " tab=" + tabOpen
        + " next=" + (plan && plan.next ? (plan.next.name + " " + ROMAN[plan.next.tier] + " (" + plan.next.cost + "AP)") : "none"));
    }
    if (!plan || !plan.ranksRead || !plan.next) {
      clearAbilityMarks(slots);
      setApNudge(false, "", false, s.uiScale);
      return;
    }

    var next = plan.next;
    var hasUnspent = ap !== null && ap > 0;
    var saving = hasUnspent && !next.canAfford;

    // 1. Native Tab upgrade highlights on #hud_signature (supports both sibling & nested CitadelHudAbilityUpgradePips)
    if (s.tabAbilityGuide && tabOpen && slots.length === 4) {
      for (var i = 0; i < 4; i++) {
        var isTarget = i === next.slot;
        var icon = slots[i].icon, pips = slots[i].pips;
        var targets = [icon, pips];
        for (var k = 0; k < targets.length; k++) {
          if (!ok(targets[k])) continue;
          flag(targets[k], "SbcUpgradeNext", isTarget);
          flag(targets[k], "SbcUpgradeCanAfford", isTarget && next.canAfford);
          flag(targets[k], "SbcUpgradeSave", isTarget && saving);
          flag(targets[k], "SbcAnimOff", s.animations === "off");
          flag(targets[k], "SbcAnimReduced", s.animations === "reduced");
        }
        var pipRoot = pips || icon;
        for (var t = 1; t <= 3; t++) {
          var pill = find(pipRoot, "AbilityUnlock" + t);
          var isTier = isTarget && t === next.tier;
          // Emerald only when affordable (or AP unread), amber when saving, neutral brass when AP == 0!
          flag(pill, "SbcTierNext", isTier && (next.canAfford || ap === null));
          flag(pill, "SbcTierSave", isTier && saving);
          flag(pill, "SbcTierNeutral", isTier && ap === 0);
        }
      }
    } else {
      clearAbilityMarks(slots);
    }

    // 2. Compact unspent-AP reminder above #hud_signature (outside drafts, Tab, shop, and interstitials)
    var showNudge = s.apReminder && canShowNudgeNow && hasUnspent && !nudgeExpired;
    if (showNudge && next.canAfford) {
      var chain = next.spendNow && next.spendNow.length > 1 ? formatSpendChain(next.spendNow) : null;
      // The game's own "HOLD TAB TO UPGRADE" banner sits right under this, so the reminder only names the upgrade.
      var cost = chain ? next.spendNow.slice(0, 3).reduce(function (sum, step) { return sum + step.cost; }, 0) : next.cost;
      var msg = chain
        ? ("SPEND " + cost + " AP · " + chain)
        : ("UPGRADE " + next.name.toUpperCase() + " " + ROMAN[next.tier] + " (" + next.cost + " AP)");
      setApNudge(true, msg, true, s.uiScale);
    } else if (showNudge && saving && (now - apStandingSince) < 4000) {
      setApNudge(true, "SAVE " + ap + " AP  ·  " + next.name.toUpperCase() + " " + ROMAN[next.tier] + " NEEDS " + next.cost + " AP", false, s.uiScale);
    } else {
      setApNudge(false, "", false, s.uiScale);
    }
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
      if (ok(markedBar)) flag(markedBar, "SbcDraft", false);
      clearBarStyles();
      markedBar = target;
    }
    if (!target) return;
    flag(target, "SbcDraft", true);
    var players = byType(target, "CitadelHudTopBarPlayer");
    for (var i = 0; i < players.length; i++) {
      if (barPlayers.indexOf(players[i]) >= 0) continue;
      // A player whose name or item panels are not built yet is tried again on the next poll.
      if (styleBarPlayer(players[i])) barPlayers.push(players[i]);
    }
  }

  // ---- rendering draft advice ---------------------------------------------------------------------------------
  function setText(p, id, text) {
    var l = find(p, id);
    if (l) { try { if (l.text !== text) l.text = text; } catch (e) {} }
  }
  function make(type, parent, cls, text) {
    var p = $.CreatePanel(type, parent, "");
    if (cls) {
      var list = cls.split(" ");
      for (var i = 0; i < list.length; i++) if (list[i]) p.AddClass(list[i]);
    }
    try { p.hittest = false; } catch (e) {}
    if (typeof text === "string") p.text = text;
    return p;
  }
  function image(parent, src) {
    if (!src) return;
    try {
      var img = make("Image", parent);
      if (img.SetImage) img.SetImage(src);
      if (img.SetScaling) img.SetScaling("stretch-to-fit-preserve-aspect");
    } catch (e) {}
  }
  function empty(p) {
    try { p.RemoveAndDeleteChildren(); }
    catch (e) { kids(p).forEach(function (c) { try { c.DeleteAsync(0); } catch (e2) {} }); }
  }
  function brief(text, max) {
    if (text.length <= max) return text;
    // End on a whole sentence when one fits, so a reason never stops mid-thought.
    var stop = -1, re = /[.!?](?=\s)/g, m;
    while ((m = re.exec(text)) && m.index < max) {
      if (!/\bvs$/i.test(text.slice(Math.max(0, m.index - 3), m.index))) stop = m.index;
    }
    if (stop >= max * 0.3) return text.slice(0, stop + 1);
    var cut = text.slice(0, max - 3), at = cut.lastIndexOf(" ");
    return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "") + "...";
  }
  function rerollLine(text) { return text.replace(/^\d+ rerolls? left\.\s*/i, "").replace(/\s*Reroll \(lost at round end\)\.?$/i, ""); }
  function signed(n) { return (n > 0 ? "+" : n < 0 ? "-" : "") + Math.abs(n).toFixed(1); }

  function applyVisualSettings(s) {
    flag(root, "SbcDisabled", !s.enabled);
    flag(root, "SbcLarge", s.uiScale > 100);
    flag(root, "SbcAnimReduced", s.animations === "reduced");
    flag(root, "SbcAnimOff", s.animations === "off");
    flag(root, "SbcDetailCompact", s.reasonDetail === "compact");
    flag(root, "SbcDetailPick", s.reasonDetail === "pick");
    // Everyone's items sit under the top bar: shrink the stock title so the two never touch.
    flag(root, "SbcTopItems", s.enabled && s.showTeamItems);
    for (var i = 0; i < SCALES.length; i++) {
      flag(root, "SbcScale" + SCALES[i], s.uiScale === SCALES[i]);
    }
  }

  // Only needed when the game supplies an opaque Image without item text.
  // A selection changes local advice for this draft and never activates the card.
  function closePicker() {
    flag(root, "SbcChoosing", false);
    flag(find(root, "SbcBonusPicker"), "SbcEmpty", true);
  }
  function bonusButton(parent, label, click, cls) {
    var button = make("Button", parent, "SbcBonusButton" + (cls ? " " + cls : ""));
    button.hittest = true;
    button.SetPanelEvent("onactivate", click);
    if (label) make("Label", button, "", label);
    return button;
  }
  function openPicker(c, slot, category) {
    var box = find(root, "SbcBonusPicker"), stage = bonusStage;
    if (!box) return;
    empty(box);
    flag(root, "SbcChoosing", true);
    flag(box, "SbcEmpty", false);
    var tabs = make("Panel", box, "SbcPickerTabs");
    CATEGORIES.forEach(function (key) {
      var tab = bonusButton(tabs, key, function () { openPicker(c, slot, key); }, "SbcPickerTab");
      flag(tab, "SbcChosen", key === category);
    });
    bonusButton(tabs, "Close", closePicker, "SbcPickerClose");
    var preview = make("Label", box, "SbcDetailName", c.name + " bonus");
    var grid = make("Panel", box, "SbcBonusGrid");
    SbcCore.bonusOptions(category, c.main.id).forEach(function (item) {
      var tile = bonusButton(grid, "", function () {
        if (stage !== bonusStage) return;
        manualBonuses[slot] = item.name;
        closePicker();
        scheduleDraft();
      });
      image(tile, item.icon);
      tile.SetPanelEvent("onmouseover", function () { preview.text = item.name; });
    });
  }
  function showBonusButtons(advice, s) {
    var box = find(root, "SbcBonusButtons");
    if (!box) return;
    empty(box);
    if (!advice || !s.enabled) { closePicker(); return; }
    advice.cards.forEach(function (c) {
      if (!c.main) return;
      c.bonuses.forEach(function (bonus, i) {
        var slot = c.position + "-" + i;
        if (bonus && !manualBonuses[slot]) return;
        var label = (bonus ? "Change" : advice.bonusImpact === "stable" ? "Optional" : "Identify") + " bonus" + (c.bonuses.length > 1 ? " " + (i + 1) : "") + " · " + c.name;
        bonusButton(box, label, function () { openPicker(c, slot, "weapon"); });
      });
    });
  }

  function imbueLine(item) {
    return "Imbue " + (item.imbue.slot + 1) + " · " + item.imbue.ability;
  }

  // Hovering changes only the details, never the recommendation or its animation.
  var lastAdvice = null, detailCard = null;
  function showDetails(advice, opts, s) {
    var hovered = opts.findIndex(isHoveringPanel);
    var index = hovered >= 0 ? hovered : advice.pick;
    var c = index === null ? null : advice.cards[index];
    if (!s.enabled || s.reasonDetail === "pick" || !c || !c.main ||
        (hovered < 0 && (s.draftAbilityChart || !(c.main.special || c.bonuses.length || c.main.imbue)))) c = null;
    if (detailCard === c) return;
    detailCard = c;
    var box = find(root, "SbcDetails");
    flag(box, "SbcEmpty", !c);
    flag(root, "SbcInspect", !!c);
    if (!box || !c) return;
    empty(box);
    var main = SbcCore.resolveItem(c.main.id);
    CATEGORIES.forEach(function (key) { flag(box, "SbcTint_" + key, !!main && main.category === key); });
    function label(parent, style, text) { if (text) make("Label", parent, style, text); }
    function edgeLabel(parent, edge) {
      if (edge !== null) make("Label", parent, "SbcDetailEdge" + (edge > 0 ? " SbcPos" : edge < 0 ? " SbcNeg" : ""), signed(edge));
    }
    function item(it, style, edge) {
      var head = make("Panel", box, "SbcDetailHead " + style);
      label(head, "SbcDetailName", it.name);
      edgeLabel(head, edge);
      label(box, "SbcDetailVariant", it.variant.split(" ").map(function (v) {
        return /^T\d$/.test(v) ? "Tier " + v.slice(1) : v;
      }).join(" · "));
      if (it.imbue) {
        var tip = make("Panel", box, "SbcReasonRow SbcInfo SbcDetailImbue");
        make("Panel", tip, "SbcBullet");
        label(tip, "SbcReasonText", imbueLine(it) + " — " + it.imbue.reason);
      }
    }
    // One stat per row, the value set apart like the game's own tooltips.
    function stats(text, max) {
      var parts = (text || "").split(" · ").filter(Boolean).slice(0, max);
      if (!parts.length) return;
      var list = make("Panel", box, "SbcStats");
      parts.forEach(function (part) {
        var at = part.lastIndexOf(" ");
        var row = make("Panel", list, "SbcStat");
        label(row, "SbcStatName", at > 0 ? part.slice(0, at) : part);
        label(row, "SbcStatValue", at > 0 ? part.slice(at + 1) : "");
      });
    }
    item(c.main, "SbcDetailMain", null);
    if (typeof c.edge === "number") {
      label(box, "SbcPickScore", (advice.broker ? "Win rate vs tier average " : "Pick score ") + signed(c.edge) + (typeof c.percentile === "number"
        ? " · Top " + Math.max(1, 100 - c.percentile) + "% in tier" : ""));
    }
    if (c.main.effect.length <= 160 || !c.bonuses.length) label(box, "SbcDetailText", c.main.effect);
    stats(c.main.stats, advice.broker && c.main.effect.length > 300 ? 4 : c.bonuses.length || advice.broker ? 6 : 10);
    if (s.reasonDetail === "full" && c.main.result) label(box, "SbcNote", "Historical · " + c.main.result);
    if (c.absorbs.length) label(box, "SbcNote", "Replaces " + c.absorbs.join(", "));
    if (c.bonuses.length) {
      var rule = make("Panel", box, "SbcDetailRule");
      label(rule, "SbcDetailRuleText", c.bonuses.length > 1 ? "Bonus items" : "Bonus item");
      edgeLabel(rule, c.bonusEdge);
    }
    c.bonuses.forEach(function (b) {
      if (!b) { label(box, "SbcNote", "Unread · estimated by tier"); return; }
      item(b, "SbcDetailBonus", c.bonuses.length > 1 ? b.edge : null);
      stats(b.stats, 4);
      if (s.reasonDetail === "full") label(box, "SbcNote", b.result);
    });
  }

  function draftCall(advice, s) {
    var partial = (!advice.broker && advice.cards.length !== 3) || advice.cards.some(function (c) { return !c.known; });
    var incomplete = partial || advice.decision === "incomplete";
    var reroll = !!(s.showReroll && advice.reroll && !incomplete);
    var lean = advice.decision === "lean" || advice.closeCall;
    var conditional = advice.decision === "situational";
    var name = advice.pick === null ? "" : advice.cards[advice.pick].name;
    var confidence = advice.confidence && advice.confidence !== "unknown" ? advice.confidence + " confidence" : "";
    var alternative = advice.cards[advice.alternativePosition];
    var detail = s.reasonDetail !== "pick";
    var alt = reroll ? "Or take " + name : partial ? "Incomplete draft" : detail ? confidence : "";
    var reason = advice.decisiveReason || advice.reasons[0] || "";
    var lead = reason, rows = [], chance = "";
    if (s.showReroll && !incomplete && typeof advice.rerollChance === "number") {
      var pct = Math.round(advice.rerollChance * 100);
      chance = "Estimated " + (pct === 0 ? "<1" : pct === 100 ? ">99" : pct) + "% chance of a stronger card in one re-roll.";
    }
    if (advice.caveat) rows.push([advice.bonusImpact === "stable" ? "SbcInfo" : "SbcWarn", advice.caveat]);
    if (reroll) {
      lead = chance || rerollLine(advice.rerollReason);
      if (chance && /expires after this choice/i.test(advice.rerollReason)) lead += " Last choice this round.";
      if (advice.rerollTargets.length) rows.push(["SbcInfo", "Look for " + advice.rerollTargets.join(", ")]);
      if (reason) rows.push(["", name + " · " + reason]);
    } else if (detail && alternative && !partial && (s.reasonDetail === "full" || lean || conditional)) {
      alt += (alt ? " · " : "") + "Or " + alternative.name;
    }
    if (s.reasonDetail === "full" && advice.buildPlan) {
      var plan = advice.buildPlan;
      var change = plan.threats.find(function (t) { return t.indexOf(" now shows ") > 0; });
      var tip = change || plan.threats[0] || (plan.needs[0] ? "Look for " + plan.needs[0].toLowerCase() + "." : "");
      var repeated = tip.match(/healing or lifesteal items|spirit items|weapon items|% (?:bullet|spirit) resist/i);
      if (tip && tip !== lead && (!repeated || lead.indexOf(repeated[0]) < 0)) rows.push([change ? "SbcInfo SbcNewItem" : "SbcInfo", tip]);
      if (!reroll && chance) rows.push(["SbcInfo", "Keep this pick. " + chance]);
    }
    if (!reroll) advice.reasons.forEach(function (t) {
      if (/^Wins \d+%/.test(t) && / won \d+% of games with /.test(lead)) return;
      if (t !== lead && !/^Close call:|^Imbue it on /i.test(t)) rows.push(["", t]);
    });
    return {
      reroll: reroll, tentative: incomplete || lean || conditional || advice.pick === null,
      badge: incomplete ? "Check" : reroll ? "Best here" : conditional ? "Situational" : lean ? "Lean" : "Best pick",
      title: reroll ? "Re-roll" : name || (advice.broker ? advice.title : "Check cards"),
      alt: alt.charAt(0).toUpperCase() + alt.slice(1), lead: detail ? brief(lead, 110) : "",
      rows: rows.slice(0, !detail ? 0 : s.reasonDetail === "compact" ? 1 : 2)
    };
  }

  function showCards(advice, opts, s, call) {
    for (var i = 0; i < opts.length; i++) {
      var p = opts[i];
      var c = advice ? advice.cards[i] : null;
      var edge = c && typeof c.edge === "number" ? c.edge : null;
      var best = !!advice && advice.pick === i;
      flag(p, "SbcBest", best);
      flag(p, "SbcCloseCall", best && call.tentative);
      flag(p, "SbcOther", !!c && !best);
      flag(p, "SbcDim", s.dimOtherCards && !!c && c.known && !best && !call.tentative && !call.reroll);
      flag(p, "SbcPos", edge !== null && edge >= 0.05);
      flag(p, "SbcNeg", edge !== null && edge <= -0.05);
      flag(p, "SbcAnimOff", s.animations === "off");
      flag(p, "SbcAnimReduced", s.animations === "reduced");
      flag(p, "SbcStampA", best && swapParity);
      flag(p, "SbcStampB", best && !swapParity);
      var notes = c ? c.bonuses : [];
      var main = c && c.main;
      var line = main && main.imbue ? imbueLine(main)
        : main && main.special && s.reasonDetail !== "pick" ? main.variant + " · " + main.stats.split(" · ")[0] : "";
      flag(find(p, "SbcCardNotes"), "SbcEmpty", !line && !notes.some(function (b) { return s.reasonDetail !== "pick" || (b && b.imbue); }));
      setText(p, "SbcMainNote", line);
      flag(find(p, "SbcMainNote"), "SbcEmpty", !line);
      flag(find(p, "SbcMainNote"), "SbcNoteImbue", !!(main && main.imbue));
      for (var n = 0; n < 2; n++) {
        var id = n ? "SbcBonusTwo" : "SbcBonusOne", b = notes[n];
        var label = b ? (b.enhanced ? "Enhanced " : "") + b.name + " · " + (b.imbue ? imbueLine(b) : b.stats.split(" · ")[0]) : "Item unread";
        var visible = n < notes.length && (s.reasonDetail !== "pick" || (b && b.imbue));
        setText(p, id, visible ? "Bonus · " + label : "");
        flag(find(p, id), "SbcEmpty", !visible);
        flag(find(p, id), "SbcNoteImbue", !!(b && b.imbue));
      }
      setText(p, "SbcBadgeText", best ? call.badge : "");
      setText(p, "SbcBadgeEdge", !c ? "" : edge !== null ? signed(edge) : c.known ? "" : "?");
    }
  }

  function showBanner(advice, call) {
    setText(root, "SbcItem", call.title);
    setText(root, "SbcAlt", call.alt);
    flag(find(root, "SbcAlt"), "SbcEmpty", !call.alt);
    setText(root, "SbcReason", call.lead);
    flag(find(root, "SbcReason"), "SbcEmpty", !call.lead);
    for (var i = 0; i < CATEGORIES.length; i++) {
      flag(root, "SbcCat_" + CATEGORIES[i], advice.pickCategory === CATEGORIES[i]);
    }
    flag(root, "SbcRerollOn", call.reroll);
    flag(root, "SbcSwapA", swapParity);
    flag(root, "SbcSwapB", !swapParity);
  }

  function showWhy(call) {
    var box = find(root, "SbcReasons");
    if (!box) return;
    empty(box);
    call.rows.forEach(function (r) {
      var row = make("Panel", box, "SbcReasonRow" + (r[0] ? " " + r[0] : ""));
      make("Panel", row, "SbcBullet");
      make("Label", row, "SbcReasonText", brief(r[1], 120));
    });
  }

  function showAbilities(advice, s) {
    var box = find(root, "SbcAbilities"), plan = s.draftAbilityChart ? advice.abilityAdvice : null;
    flag(find(root, "SbcRight"), "SbcEmpty", !plan);
    if (!box) return;
    empty(box);
    if (!plan) { setText(root, "SbcAbilityNext", ""); setText(root, "SbcAbilityNote", ""); return; }
    plan.abilities.forEach(function (a, slot) {
      var row = make("Panel", box, "SbcAbility" + (plan.ranksRead && plan.next && plan.next.slot === slot ? " SbcNextAbility" : ""));
      image(make("Panel", row, "SbcAbilityIcon"), a.icon);
      var body = make("Panel", row, "SbcAbilityBody");
      make("Label", body, "SbcAbilityName", a.name);
      var steps = make("Panel", body, "SbcSteps");
      a.steps.forEach(function (step, tier) {
        var done = tier < a.rank, next = plan.ranksRead && step === plan.done + 1;
        var cell = make("Panel", steps, "SbcStep" + (done ? " SbcStepDone" : next ? " SbcStepNext" : ""));
        make("Label", cell, "", done || !step ? "" : String(step));
      });
    });
    var nextLine = "";
    if (plan.ranksRead && plan.next) {
      nextLine = "Next: " + plan.next.name + " " + ROMAN[plan.next.tier] + " (" + plan.next.cost + " AP)";
      if (plan.next.then && plan.next.then.length) nextLine += " › " + plan.next.then[0];
    }
    setText(root, "SbcAbilityNext", nextLine);
    var note = plan.ranksRead && plan.next && plan.next.reason
      ? brief(plan.next.reason, 84)
      : "Steps 1-12 (tiers cost " + TIER_COSTS.join("/") + " AP).";
    setText(root, "SbcAbilityNote", note);
    flag(find(root, "SbcAbilityNote"), "SbcEmpty", !note);
  }

  function syncDraftUpdate() {
    var box = find(root, "SbcDraftUpdate");
    if (!ok(box)) return;
    var u = typeof SbcStore !== "undefined" && SbcStore.updateInfo ? SbcStore.updateInfo(root) : null;
    var avail = !!(u && u.available);
    flag(box, "SbcEmpty", !avail);
    if (avail) {
      setText(root, "SbcDraftUpdateText", "UPDATE v" + u.latestVersion + " \u00B7 ESC \u2192 STREET BRAWL");
    }
  }

  function show(advice, opts, s) {
    applyVisualSettings(s);
    if (!s.enabled) advice = null;
    var call = advice && draftCall(advice, s);
    showCards(advice, opts, s, call);
    showBonusButtons(advice, s);
    flag(root, "SbcOn", !!advice && s.enabled);
    syncDraftUpdate();
    if (!advice || !s.enabled) return;
    try {
      showBanner(advice, call);
      showWhy(call);
      showAbilities(advice, s);
      showDetails(advice, opts, s);
    } catch (e) {
      $.Msg(TAG + "show failed: " + e);
      setText(root, "SbcReason", "Street Brawl Companion: could not draw advice (" + e + ")");
    }
  }

  function fail(text) {
    flag(root, "SbcOn", true);
    setText(root, "SbcItem", "");
    setText(root, "SbcAlt", "");
    setText(root, "SbcReason", text);
  }

  // ---- draft evaluation loop (runs ONLY while draft is open!) -------------------------------------------------
  function isDraftActive() {
    if (has(root, "Waiting") || has(root, "Finish") || has(root, "ShowLogo") || has(root, "NoDraftsAvailable")) return false;
    var opts = options();
    return opts.length > 0;
  }

  /** Your items: picks tracked here, the HUD's item slots and the purchase feed, then the Broker's. */
  function ownedNames(side) {
    // The HUD shows only some item slots at a time (a bonus item can leave it after the next pick), and Street
    // Brawl has no selling, so an item seen there stays owned for the match unless an upgrade absorbs it.
    // Because it stays, the HUD is trusted again only a moment after it stops following a teammate: the top bar
    // classes can clear a frame before the item slots switch back to our hero.
    var hudOwned = readOwnHudItems();
    if (hudFollowsOther(side) || Date.now() - hudOtherAt < HUD_SETTLE_MS) hudOwned = [];
    for (var h = 0; h < hudOwned.length; h++) {
      var seen = hudOwned[h];
      if (isBrokerItem(seen)) { addBrokerItem(seen); continue; }
      if (hudSeen.indexOf(seen) >= 0 || taken.indexOf(seen) >= 0) continue;
      taken = pruneAbsorbed(taken, seen);
      hudSeen = pruneAbsorbed(hudSeen, seen);
      hudSeen.push(seen);
    }
    var mergedOwned = taken.slice();
    for (var i = 0; i < hudSeen.length; i++) {
      if (mergedOwned.indexOf(hudSeen[i]) < 0) mergedOwned.push(hudSeen[i]);
    }
    var ownFeed = side.hero ? (heroFeedItems[String(side.hero)] || []) : [];
    for (var j = 0; j < ownFeed.length; j++) {
      if (mergedOwned.indexOf(ownFeed[j]) < 0) mergedOwned.push(ownFeed[j]);
    }
    return mergedOwned.concat(brokerOwned);
  }
  /** 5 with the Broker's extra active slot, unless you set a lower limit. */
  function activeLimit(s) { return brokerSeen && s.maxActiveItems === 4 ? 5 : s.maxActiveItems; }

  function readDraftInput(cards, side, bar, round, choice, s) {
    var own = find(root, "DraftPanelContents") || root;
    var rerollLbl = find(own, "ReRollCount");
    var rerolls = ok(rerollLbl)
      ? numberIn([rerollLbl], /(\d+)/)
      : numberIn(labels(own, { CitadelItemDraftOption: 1 }), /(\d+)\s*re-?rolls?\s+remaining/i);
    scanRecentPurchases();
    var mergedOwned = ownedNames(side);
    var enemyItems = feedItemsForHeroes(side.enemies);
    var allyItems = feedItemsForHeroes(side.allies);

    // Throttle full 120-icon top-bar scans during a single draft choice to eliminate frame stutter.
    var stageKey = (round || 0) + ":" + (choice || 0) + ":" + shownNames + ":" + side.enemies.join(",");
    var now = Date.now();
    if (!cachedEnemySummary || stageKey !== cachedSummaryStage || (now - cachedSummaryAt) >= TEAM_SUMMARY_MS) {
      enemyCounts = {};
      cachedEnemySummary = summarizeTeamBuild(side.foes, enemyCounts);
      cachedAllySummary = summarizeTeamBuild(side.friends);
      cachedSummaryStage = stageKey;
      cachedSummaryAt = now;
    }

    return {
      cards: cards,
      heroId: side.hero,
      enemyHeroIds: side.enemies,
      enemySeats: enemySeats(side.enemies, round),
      allyHeroIds: side.allies,
      ownedItemNames: mergedOwned,
      imbuedSlots: typeof SbcCore !== "undefined" && SbcCore.confirmedImbues ? SbcCore.confirmedImbues(root) : {},
      enemyItemNames: enemyItems,
      allyItemNames: allyItems,
      enemyBuildSummary: cachedEnemySummary,
      allyBuildSummary: cachedAllySummary,
      draftAbilityChart: s.draftAbilityChart,
      abilityRanks: s.draftAbilityChart ? readAbilityRanks(side.me) : null,
      abilityPoints: s.draftAbilityChart ? readAbilityPoints() : null,
      round: round,
      choice: choice,
      rerolls: rerolls ? rerolls.value : null,
      maxActiveItems: activeLimit(s),
      holdPick: true
    };
  }

  function showImbueReminder(s) {
    var remind = s.enabled && Date.now() < imbueUntil;
    flag(find(root, "SbcImbue"), "SbcEmpty", !remind);
    if (remind) setText(root, "SbcImbue", imbueReminder);
  }

  /** The Broker uses this same panel with the class "christmas". The class can lag behind the cards, so readable cards decide. */
  function isBrokerDraft(cards) {
    var broker = cards.some(function (c) { return isBrokerItem(c.name); });
    return broker || (has(root, "christmas") && !cards.some(function (c) { return !!resolveCatalogName(c.name); }));
  }

  /** Standard and Ranked play 6v6 and show the Broker in this panel too; the results here are Street Brawl's. */
  function isLargeMatch(side) { return side.enemies.length > 4 || side.allies.length > 3; }

  /** A Broker offer: its hidden CountLabel is stale, and none of the normal draft's tracking, review or memory runs here. */
  function evaluateBroker(opts, cards, s) {
    var input, key;
    if (typeof SbcCore === "undefined" || !SbcCore.adviseBroker) {
      fail("The advice script did not load.");
      return true;
    }
    try {
      var bar = topBar(), side = teams(bar);
      if (isLargeMatch(side)) {
        lastKey = null;
        closePicker();
        markBar(bar, false);
        flag(root, "SbcOn", false);
        show(null, opts, s);
        return true;
      }
      commitCandidate();
      brokerSeen = true;
      var names = cards.map(function (c) { return c.name; });
      if (names.join("|") !== brokerNames) { commitBroker(); brokerNames = names.join("|"); }
      opts.forEach(function (p, i) { if (has(p, "selected") || has(p, "Selected")) brokerCandidate = names[i]; });
      closePicker();
      showImbueReminder(s);
      // The item columns under the top bar would cover his sign and description.
      markBar(bar, false);
      scanRecentPurchases();
      input = {
        cards: names.map(function (name) { return { name: name }; }),
        heroId: side.hero,
        ownedItemNames: ownedNames(side),
        enemyHeroIds: side.enemies,
        enemyItemNames: feedItemsForHeroes(side.enemies),
        imbuedSlots: SbcCore.confirmedImbues ? SbcCore.confirmedImbues(root) : {},
        draftAbilityChart: s.draftAbilityChart,
        abilityRanks: s.draftAbilityChart ? readAbilityRanks(side.me) : null,
        abilityPoints: s.draftAbilityChart ? readAbilityPoints() : null,
        maxActiveItems: activeLimit(s)
      };
      key = "broker" + JSON.stringify({ input: input, ui: [s.enabled, s.reasonDetail, s.dimOtherCards, s.animations, s.uiScale] });
    } catch (e) {
      $.Msg(TAG + "Broker read failed: " + e);
      return true;
    }
    if (key === lastKey) {
      if (lastAdvice) showDetails(lastAdvice, opts, s);
      return true;
    }
    lastKey = key;
    swapParity = !swapParity;
    try { lastAdvice = SbcCore.adviseBroker(input); } catch (e) { $.Msg(TAG + "Broker advice failed: " + e); fail("Advice failed (" + e + ")"); return true; }
    if (s.debugProbe) $.Msg(TAG + "Broker offer " + JSON.stringify(input));
    show(lastAdvice, opts, s);
    return true;
  }

  function evaluateDraft() {
    if (isRetired()) return false;
    var s = settings();
    var startedAt = s.debugProbe ? Date.now() : 0;
    if (has(windowRoot(), "GameStatePostGame") || inHideout(windowRoot())) {
      gState.draft = false;
      markBar(null, false);
      commitCandidate();
      if (hasMatchState()) resetMatchState(null, "");
      flag(root, "SbcOn", false);
      return false;
    }
    // Cards can outlive the draft. Release the scoreboard before any card read or early return.
    var showTopItems = gState.draft && s.enabled && s.showTeamItems;
    if (markedBar && (!showTopItems || scoreboardUp(markedBar, windowRoot()))) markBar(null, false);
    var opts, cards;
    try { opts = options(); cards = opts.map(card); } catch (e) { markBar(null, false); return false; }

    var closed = !opts.length || has(root, "Waiting") || has(root, "Finish") || has(root, "ShowLogo") || has(root, "NoDraftsAvailable");
    if (closed) {
      commitCandidate();
      commitBroker();
      bonusStage = "";
      shownNames = "";
      markBar(markedBar, false);
      if (lastKey !== null) { lastKey = null; show(null, opts, s); }
      return false;
    }

    // Transient frame where cards are still hidden/anticipating/dismissing or ItemName hasn't resolved yet.
    var allHidden = opts.every(function (p) { return has(p, "hidden") || has(p, "anticipation") || has(p, "dismiss"); });
    if (allHidden || cards.some(function (c) { return !c.name; })) {
      // Hide the previous call while the wheel turns, so old advice never sits beside new cards.
      flag(root, "SbcWait", true);
      return true;
    }
    flag(root, "SbcWait", false);
    if (isBrokerDraft(cards)) return evaluateBroker(opts, cards, s);
    commitBroker();

    var input, key, side, w, bar;
    try {
      w = windowRoot();
      bar = topBar();
      side = teams(bar);
      var round = readRound(bar);
      // "CHOICE N OF M": M is 3, more when drafts from earlier rounds are still waiting.
      var countMatch = /(\d+)\s*of\s*(\d+)/i.exec(textOf(find(root, "CountLabel")));
      var pickNo = countMatch ? Number(countMatch[1]) : null;
      var pickOf = countMatch ? Number(countMatch[2]) : null;
      // The advice wants this round's choice (1-3): the queue ends with this round's three drafts.
      var choice = pickNo === null ? null : Math.max(1, Math.min(3, 3 - (pickOf - pickNo)));

      // ORDER MATTERS: detect new match & commit previous draft pick BEFORE reading/merging item lists!
      checkNewMatch(side.hero, side.enemies, round, pickNo);
      var firstDraft = !sawDraftThisMatch;
      sawDraftThisMatch = true;
      var stage = round + ":" + pickNo + "/" + pickOf;
      if (shownStage && stage !== shownStage && pickNo !== null) {
        commitCandidate();
      }
      if (pickNo !== null) shownStage = stage;
      readBonusTooltips(cards, stage);
      trackDraftPick(opts, cards);
      showImbueReminder(s);

      markBar(bar, showTopItems && !scoreboardUp(side.me || bar, w));

      input = readDraftInput(cards, side, bar, round, choice, s);
      key = JSON.stringify({ input: input, ui: [s.enabled, s.showReroll, s.reasonDetail, s.draftAbilityChart, s.dimOtherCards, s.animations, s.uiScale] });
    } catch (e) {
      $.Msg(TAG + "read failed: " + e);
      return true;
    }

    if (key === lastKey) {
      if (lastAdvice) showDetails(lastAdvice, opts, s);
      return true;
    }
    lastKey = key;
    swapParity = !swapParity;
    if (typeof SbcCore === "undefined" || !SbcCore.advise) {
      fail("The advice script did not load.");
      return true;
    }
    var advice = null;
    try { advice = SbcCore.advise(input); } catch (e) { $.Msg(TAG + "advise failed: " + e); fail("Advice failed (" + e + ")"); return true; }
    if (SbcCore.recordDraft) SbcCore.recordDraft(root, input, advice, stage, s);
    if (s.debugProbe) {
      $.Msg(TAG + "items: own=[" + input.ownedItemNames.join(", ") + "] enemyFeed=[" + input.enemyItemNames.join(", ")
        + "] allyFeed=[" + input.allyItemNames.join(", ")
        + "] enemyBar=" + input.enemyBuildSummary.weaponItems + "W/" + input.enemyBuildSummary.spiritItems + "S/" + input.enemyBuildSummary.vitalityItems + "V"
        + " res=" + input.enemyBuildSummary.avgBulletResist + "/" + input.enemyBuildSummary.avgSpiritResist
        + " bonuses=" + JSON.stringify(cards.map(function (c) { return c.bonusNames; }))
        + " draft=R" + input.round + "C" + input.choice + " (" + textOf(find(root, "CountLabel")) + ")");
    }
    lastAdvice = advice;
    show(advice, opts, s);
    if (s.debugProbe && s.enabled) $.Msg(TAG + "replay " + JSON.stringify({
      input: input, client: advice.catalogClient, reset: firstDraft, observedAt: startedAt, elapsedMs: Date.now() - startedAt
    }));
    return true;
  }

  // ---- event-driven schedulers (sleep completely when idle!) --------------------------------------------------
  function scheduleDraft() {
    draftTimer = cancel(draftTimer);
    if (isRetired()) return;
    var active = evaluateDraft();
    if (active || gState.draft) {
      draftTimer = $.Schedule(DRAFT_POLL, scheduleDraft);
    }
  }

  function scheduleTab() {
    tabTimer = cancel(tabTimer);
    if (isRetired()) return;
    updateAbilityHud();
    if (gState.scoreboard || gState.detail) {
      tabTimer = $.Schedule(TAB_POLL, scheduleTab);
    }
  }

  function idleTick() {
    idleTimer = null;
    if (isRetired()) return;
    var w = windowRoot();
    if (!inHideout(w) && !has(w, "GameStatePostGame")) {
      scanRecentPurchases();
      if (!draftTimer && isDraftActive()) scheduleDraft();
      if (!tabTimer) updateAbilityHud();
    } else if (hasMatchState()) {
      commitCandidate();
      resetMatchState(null, "");
      setApNudge(false, "", false, settings().uiScale);
    }
    idleTimer = $.Schedule(IDLE_WATCH, idleTick);
  }

  function onGlobalClass(name, state) {
    if (isRetired()) return;
    var on = !!state;
    if (name === "gItemDraftOpen") { gState.draft = on; scheduleDraft(); }
    else if (name === "gScoreboardOpen") { gState.scoreboard = on; scheduleTab(); if (gState.draft || isDraftActive()) scheduleDraft(); }
    else if (name === "gDetailView") { gState.detail = on; scheduleTab(); }
    else if (name === "gShopOpen") { gState.shop = on; updateAbilityHud(); }
    else if (name === "gStreetBrawl") { gState.brawl = on; }
    else if (name === "InHideout" || name === "connectedToHideout") {
      gState.hideout = on;
      if (on) { commitCandidate(); resetMatchState(null, ""); setApNudge(false, "", false, settings().uiScale); }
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
    SbcStore.onChange(function () {
      if (isRetired()) return;
      lastKey = null;
      lastAbilityKey = null;
      evaluateDraft();
      updateAbilityHud();
    });
    if (SbcStore.onUpdate) {
      SbcStore.onUpdate(function () {
        if (!isRetired()) syncDraftUpdate();
      });
    }
    SbcStore.load(root, function () {
      if (isRetired()) return;
      lastKey = null;
      lastAbilityKey = null;
      evaluateDraft();
      updateAbilityHud();
    });
  }

  $.Msg(TAG + "HUD ready; pick logic " + (typeof SbcCore === "undefined" ? "MISSING" : "loaded (client " + SbcCore.catalogClient + ")"));
  syncDraftUpdate();
  scheduleDraft();
  updateAbilityHud();
  idleTimer = $.Schedule(IDLE_WATCH, idleTick);
})();
