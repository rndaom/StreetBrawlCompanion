// Street Brawl Companion — event-driven in-game HUD runtime.
// Runs inside citadel_item_draft_panel (which stays mounted inside HudCore for the entire match & Hideout).
// Responsibilities:
//   1. Instant (<30ms) Street Brawl draft advice via GlobalClassChanged + StyleClassesChanged (zero idle polling in combat).
//   2. Multi-source item tracking for yourself, your teammates, and enemies (draft tracking + own HUD active/passive rows
//      + #RecentPurchasesContainer + passive scoreboard tooltips + top-bar category/tier & live resist profiles).
//   3. Native Tab ability upgrade highlights right on #hud_signature's ability columns & #AbilityUnlock1..3 tier pills,
//      plus an optional unspent-AP reminder above #APContainer.
//   4. Live settings integration with SbcStore / Escape-menu SbcSettingsMenu.
// Read-only with respect to gameplay: sends zero match inputs and talks to no gameplay server.
(function () {
  "use strict";
  var TAG = "[SBC] ";
  var DRAFT_POLL = 0.06;     // fast fallback ONLY while a draft is open
  var TAB_POLL = 0.10;       // fast update ONLY while Tab is held (instant jump after clicking an upgrade)
  var IDLE_WATCH = 1.2;      // lightweight background check ONLY for unspent AP reminder / new-match cleanup
  var AP_NUDGE_MS = 20000;   // auto-hide AP reminder after 20s at the same AP count
  var CATEGORIES = ["weapon", "vitality", "spirit"];
  var ROMAN = ["", "I", "II", "III", "IV", "V"];
  var SCALES = [85, 95, 100, 110, 120];

  var root = $.GetContextPanel();
  var hudCache = null, topBarCache = null, roundLabel = null, apNudgeHost = null;
  var draftTimer = null, tabTimer = null, idleTimer = null;
  var lastKey = null, lastAbilityKey = null, swapParity = false;

  // Global state tracked via GlobalClassChanged (0 ms latency).
  var gState = {
    draft: false, scoreboard: false, detail: false, shop: false, brawl: false, hideout: false
  };

  // Match-scoped tracking state.
  var taken = [], takenHero = null, lastStage = 0, lastEnemySig = "";
  var sawSelected = false, candidate = null, shownNames = "", shownStage = "";
  var heroFeedItems = {};     // heroId (string) -> string[] of exact resolved item names
  var recentListHooked = null;
  var lastApValue = 0, apStandingSince = 0;

  // Inline style fallback bookkeeping for CompLock-safe top-bar item display during draft.
  var styledPlayers = [];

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

  function settings() {
    if (typeof SbcStore !== "undefined" && SbcStore.get) return SbcStore.get(root);
    return {
      enabled: true, maxActiveItems: 4, showReroll: true, reasonDetail: "full", showTeamItems: true,
      tabAbilityGuide: true, apReminder: true, draftAbilityChart: false, dimOtherCards: true,
      animations: "full", uiScale: 100, debugProbe: false
    };
  }

  function hud() {
    if (ok(hudCache)) return hudCache;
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

  function inHideout(h) {
    return gState.hideout || has(h, "InHideout") || has(h, "connectedToHideout");
  }

  function scoreboardUp(from, top) {
    if (gState.scoreboard || gState.detail) return true;
    var guard = 0;
    try {
      for (var p = from; ok(p) && guard++ < 40; p = p.GetParent()) {
        if (has(p, "wants_scoreboard") || has(p, "gScoreboardOpen") || has(p, "gDetailView")) return true;
        if (p === top) break;
      }
    } catch (e) {}
    return false;
  }

  // ---- reading heroes, round, cards & resists -----------------------------------------------------------------
  function options() {
    var box = find(root, "OptionsContainer");
    return box ? kids(box) : [];
  }
  function card(p) {
    return {
      name: textOf(find(p, "ItemName")),
      enhanced: has(p, "isEnhanced"),
      legendary: has(p, "isLegendary"),
      rare: has(p, "isRare"),
      bonus: has(p, "hasBonus1") || has(p, "hasBonus2")
    };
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
  function resolveCatalogName(raw) {
    if (!raw || typeof SbcCore === "undefined" || !SbcCore.resolveItem) return null;
    var hit = SbcCore.resolveItem(raw);
    return hit ? hit.name : null;
  }

  /** Record an item observed on a hero (from #RecentPurchasesContainer or passive tooltips). */
  function recordHeroItem(heroId, rawName) {
    if (!heroId || !rawName) return;
    var canonical = resolveCatalogName(rawName);
    if (!canonical) return;
    var k = String(heroId);
    if (!heroFeedItems[k]) heroFeedItems[k] = [];
    if (heroFeedItems[k].indexOf(canonical) < 0) heroFeedItems[k].push(canonical);
  }

  /** Scan #CitadelHudHeroShop -> #RecentPurchasesContainer for all players' purchases (same feed HUD++ watches). */
  function scanRecentPurchases() {
    var h = hud();
    var shop = find(h, "CitadelHudHeroShop");
    if (!ok(shop)) return 0;
    var list = find(shop, "RecentPurchasesContainer");
    if (!ok(list)) return 0;
    if (recentListHooked !== list) {
      recentListHooked = list;
      try { $.RegisterEventHandler("PanelLoaded", list, scanRecentPurchases); } catch (e) {}
      try { $.RegisterEventHandler("StyleClassesChanged", list, scanRecentPurchases); } catch (e) {}
    }
    var added = 0;
    var rows = kids(list);
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      try { if (r.GetAttributeString("SbcBuySeen", "") === "1") continue; } catch (e) {}
      var nameEl = byClass(r, "recentModPurchaseName")[0];
      var itemName = textOf(nameEl);
      var heroImg = find(r, "RecentPurchaseHeroImage");
      var hid = 0;
      try { hid = ok(heroImg) && typeof heroImg.heroid === "number" ? heroImg.heroid : 0; } catch (e) {}
      if (itemName && hid > 0) {
        try { r.SetAttributeString("SbcBuySeen", "1"); } catch (e) {}
        recordHeroItem(hid, itemName);
        added++;
      }
    }
    return added;
  }

  /** Read your own equipped active & passive item names from #hud_passive_items and #ActiveAbilitiesMenu. */
  function readOwnHudItems() {
    var h = hud(), out = [];
    var containers = [find(h, "hud_passive_items"), find(h, "ActiveAbilitiesMenu")];
    for (var c = 0; c < containers.length; c++) {
      if (!ok(containers[c])) continue;
      var icons = byType(containers[c], "CitadelAbilityIcon");
      for (var i = 0; i < icons.length; i++) {
        var nm = byClass(icons[i], "ability_name")[0];
        var canonical = resolveCatalogName(textOf(nm)) || resolveCatalogName(icons[i].id || "");
        if (canonical && out.indexOf(canonical) < 0) out.push(canonical);
      }
    }
    return out;
  }

  /** Read revealed item category counts and live resists from a team's top-bar player panels. */
  function summarizeTeamBuild(playerPanels) {
    var weapon = 0, spirit = 0, vitality = 0;
    var bResSum = 0, bResN = 0, sResSum = 0, sResN = 0;
    for (var i = 0; i < playerPanels.length; i++) {
      var p = playerPanels[i];
      var mods = find(p, "PlayerModsContainer");
      if (ok(mods)) {
        var icons = byType(mods, "CitadelModIcon");
        for (var j = 0; j < icons.length; j++) {
          var ic = icons[j];
          if (has(ic, "isTier0") || has(ic, "unowned") || has(ic, "Locked")) continue;
          var single = find(ic, "modIconContainer");
          if (single && has(single, "unowned")) continue;
          var hidden = find(ic, "ItemHidden");
          if (ok(hidden) && hidden.visible && !has(ic, "hasAbility")) continue;
          if (has(ic, "isWeapon")) weapon++;
          else if (has(ic, "isTech")) spirit++;
          else if (has(ic, "isArmor")) vitality++;
        }
      }
      var details = find(p, "PlayerStatDetails");
      if (ok(details)) {
        var br = find(details, "Stat_BulletResist");
        var sr = find(details, "Stat_SpiritResist");
        var bm = /(\d{1,3})\s*%/.exec(textOf(br ? byClass(br, "statNumberSm")[0] : null));
        var sm = /(\d{1,3})\s*%/.exec(textOf(sr ? byClass(sr, "statNumberSm")[0] : null));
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

  /** Passively record a hovered item's name when the player checks an enemy/ally item tooltip on Tab. */
  function captureHoveredTooltip(side) {
    var h = hud();
    var tips = find(h, "TooltipManager");
    if (!ok(tips)) return;
    var hoveredPlayer = null;
    var all = side.foes.concat(side.friends);
    for (var i = 0; i < all.length; i++) {
      if (has(all[i], "SpectateHover") || has(all[i], "hover")) { hoveredPlayer = all[i]; break; }
    }
    if (!hoveredPlayer) return;
    var hid = heroOf(hoveredPlayer);
    if (!hid) return;
    var nameLbl = find(tips, "ItemName") || byClass(tips, "modName")[0];
    var txt = textOf(nameLbl);
    if (txt) recordHeroItem(hid, txt);
  }

  /** Track draft card selections accurately without committing on transient empty labels. */
  function trackDraftPick(opts, cards) {
    var names = cards.map(function (c) { return c.name; }).join("|");
    if (names !== shownNames) { candidate = null; shownNames = names; }
    for (var i = 0; i < opts.length; i++) {
      if (cards[i] && cards[i].name && (has(opts[i], "selected") || has(opts[i], "Selected"))) {
        candidate = cards[i].name;
        sawSelected = true;
      }
    }
  }
  function commitCandidate() {
    if (!candidate) return;
    // Remove absorbed upgrade components when buying an upgrade card.
    if (typeof SbcCore !== "undefined" && SbcCore.absorbedNames) {
      var absorbed = SbcCore.absorbedNames(candidate, taken);
      if (absorbed && absorbed.length) {
        taken = taken.filter(function (name) { return absorbed.indexOf(name) < 0; });
      }
    }
    if (taken.indexOf(candidate) < 0) taken.push(candidate);
    candidate = null;
  }
  function resetMatchState(heroId, enemySig) {
    taken = [];
    heroFeedItems = {};
    sawSelected = false;
    candidate = null;
    shownNames = "";
    shownStage = "";
    lastStage = 0;
    lastKey = null;
    lastAbilityKey = null;
    lastApValue = 0;
    apStandingSince = 0;
    takenHero = heroId;
    lastEnemySig = enemySig;
    if (typeof SbcCore !== "undefined" && SbcCore.resetMatch) SbcCore.resetMatch();
  }
  function checkNewMatch(input) {
    var stage = (input.round || 0) * 10 + (input.choice || 0);
    var enemySig = (input.enemyHeroIds || []).slice().sort().join(",");
    var heroChanged = input.heroId && takenHero !== null && input.heroId !== takenHero;
    var roundReset = stage > 0 && stage < lastStage && input.round === 1;
    var rosterChanged = enemySig && lastEnemySig && enemySig !== lastEnemySig && (input.round === 1 || !taken.length);
    if (heroChanged || roundReset || rosterChanged) {
      resetMatchState(input.heroId, enemySig);
    } else {
      if (input.heroId) takenHero = input.heroId;
      if (enemySig) lastEnemySig = enemySig;
    }
    if (stage) lastStage = stage;
  }

  // ---- reading live ability ranks & AP + native Tab ability upgrade guidance ----------------------------------
  function signatureButtons() {
    var h = hud();
    var sig = find(h, "hud_signature");
    if (!ok(sig)) return [];
    var holder = find(sig, "abilities") || sig;
    var ch = kids(holder);
    var out = [];
    for (var i = 0; i < ch.length; i++) {
      if (ch[i].paneltype === "CitadelHudAbilityButton" || ch[i].paneltype === "CitadelAbilityIcon" || find(ch[i], "AbilityUpgradePips")) {
        out.push(ch[i]);
      }
    }
    return out.length === 4 ? out : [];
  }

  function readRanksFromSignature(btns) {
    if (btns.length !== 4) return null;
    var out = [];
    for (var i = 0; i < 4; i++) {
      var b = btns[i];
      var u1 = find(b, "AbilityUnlock1"), u2 = find(b, "AbilityUnlock2"), u3 = find(b, "AbilityUnlock3");
      if (u1 && u2 && u3) {
        var r = (has(u1, "hasAbilityUpgrade") ? 1 : 0) + (has(u2, "hasAbilityUpgrade") ? 1 : 0) + (has(u3, "hasAbilityUpgrade") ? 1 : 0);
        out.push(r);
        continue;
      }
      var p1 = find(b, "Pip1"), p2 = find(b, "Pip2"), p3 = find(b, "Pip3");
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
    var sig = readRanksFromSignature(signatureButtons());
    return sig || readRanksFromTopBar(me);
  }

  function readAbilityPoints() {
    var h = hud();
    var box = find(h, "APContainer");
    if (!ok(box)) return null;
    var lbl = byClass(box, "APCurrencyAmount")[0];
    var m = /^(\d{1,2})$/.exec(textOf(lbl));
    return m ? Number(m[1]) : null;
  }

  function ensureApNudge() {
    if (ok(apNudgeHost)) return apNudgeHost;
    var h = hud();
    var container = find(h, "AbilitiesContainer");
    if (!ok(container)) return null;
    var existing = find(container, "SbcApNudgeHost");
    if (ok(existing)) { apNudgeHost = existing; return apNudgeHost; }
    apNudgeHost = $.CreatePanel("Panel", container, "SbcApNudgeHost");
    try { apNudgeHost.hittest = false; apNudgeHost.hittestchildren = false; } catch (e) {}
    try { apNudgeHost.BLoadLayout("file://{resources}/layout/sbc_ap_nudge.xml", false, false); } catch (e) {}
    return apNudgeHost;
  }

  function clearAbilityMarks(btns) {
    for (var i = 0; i < btns.length; i++) {
      flag(btns[i], "SbcUpgradeNext", false);
      flag(btns[i], "SbcUpgradeCanAfford", false);
      flag(btns[i], "SbcUpgradeSave", false);
      for (var t = 1; t <= 3; t++) {
        var pill = find(btns[i], "AbilityUnlock" + t);
        flag(pill, "SbcTierNext", false);
        flag(pill, "SbcTierSave", false);
      }
      var mark = find(btns[i], "SbcAbilityMark");
      flag(mark, "SbcVisible", false);
    }
  }

  function setApNudge(visible, text, afford) {
    if (!visible && !ok(apNudgeHost)) return;
    var host = ensureApNudge();
    if (!ok(host)) return;
    var pill = find(host, "SbcApNudge") || host;
    flag(host, "SbcShow", !!visible);
    flag(pill, "SbcShow", !!visible);
    flag(pill, "SbcAfford", !!afford);
    var lbl = find(host, "SbcApNudgeText");
    if (ok(lbl) && typeof text === "string" && lbl.text !== text) lbl.text = text;
  }

  function updateAbilityHud() {
    var s = settings();
    var h = hud();
    var btns = signatureButtons();
    if (!s.enabled || inHideout(h) || typeof SbcCore === "undefined" || !SbcCore.abilityAdvice) {
      clearAbilityMarks(btns);
      setApNudge(false, "", false);
      return;
    }
    var bar = topBar();
    var side = teams(bar);
    if (!side.hero) {
      clearAbilityMarks(btns);
      setApNudge(false, "", false);
      return;
    }
    var ranks = readAbilityRanks(side.me);
    var ap = readAbilityPoints();
    var tabOpen = scoreboardUp(side.me || bar || root, h);
    var draftActive = isDraftActive();

    // Track how long the current AP amount has been standing for auto-hiding the AP reminder.
    var now = Date.now();
    if (ap && ap > 0) {
      if (ap !== lastApValue) { lastApValue = ap; apStandingSince = now; }
    } else {
      lastApValue = 0;
      apStandingSince = 0;
    }

    var abKey = [side.hero, ranks ? ranks.join(",") : "-", ap === null ? "-" : ap, tabOpen ? 1 : 0, draftActive ? 1 : 0, s.tabAbilityGuide ? 1 : 0, s.apReminder ? 1 : 0, s.animations].join("|");
    var nudgeExpired = apStandingSince > 0 && (now - apStandingSince) > AP_NUDGE_MS;
    if (abKey === lastAbilityKey && (!ap || nudgeExpired)) {
      if (nudgeExpired) setApNudge(false, "", false);
      return;
    }
    lastAbilityKey = abKey;

    var plan = SbcCore.abilityAdvice(side.hero, ranks, ap);
    if (!plan || !plan.ranksRead || !plan.next) {
      clearAbilityMarks(btns);
      setApNudge(false, "", false);
      return;
    }

    var next = plan.next;
    // 1. Native Tab upgrade highlights on #hud_signature
    if (s.tabAbilityGuide && tabOpen && btns.length === 4) {
      for (var i = 0; i < 4; i++) {
        var isTarget = i === next.slot;
        var b = btns[i];
        flag(b, "SbcUpgradeNext", isTarget);
        flag(b, "SbcUpgradeCanAfford", isTarget && next.canAfford);
        flag(b, "SbcUpgradeSave", isTarget && ap !== null && ap > 0 && !next.canAfford);
        flag(b, "SbcAnimOff", s.animations === "off");
        flag(b, "SbcAnimReduced", s.animations === "reduced");
        for (var t = 1; t <= 3; t++) {
          var pill = find(b, "AbilityUnlock" + t);
          var isTier = isTarget && t === next.tier;
          flag(pill, "SbcTierNext", isTier && (next.canAfford || !ap));
          flag(pill, "SbcTierSave", isTier && ap !== null && ap > 0 && !next.canAfford);
        }
        var mark = find(b, "SbcAbilityMark");
        var markLbl = find(b, "SbcAbilityMarkText");
        if (ok(mark)) {
          flag(mark, "SbcVisible", isTarget);
          flag(mark, "SbcAfford", next.canAfford);
          flag(mark, "SbcSave", ap !== null && ap > 0 && !next.canAfford);
          if (ok(markLbl) && isTarget) {
            markLbl.text = next.canAfford ? ("NEXT · " + next.cost + " AP")
              : (ap !== null && ap > 0 ? ("SAVE · +" + next.needMoreAp + " AP") : ("NEXT · TIER " + ROMAN[next.tier]));
          }
        }
      }
      if (tabOpen) captureHoveredTooltip(side);
    } else {
      clearAbilityMarks(btns);
    }

    // 2. Compact unspent-AP reminder outside drafts & Tab
    var showNudge = s.apReminder && !tabOpen && !draftActive && !gState.shop && ap !== null && ap > 0 && !nudgeExpired;
    if (showNudge && next.canAfford) {
      setApNudge(true, "HOLD TAB  ·  UPGRADE " + next.name.toUpperCase() + " " + ROMAN[next.tier] + " (" + next.cost + " AP)", true);
    } else if (showNudge && !next.canAfford && (now - apStandingSince) < 4000) {
      setApNudge(true, "SAVE " + ap + " AP  ·  " + next.name.toUpperCase() + " " + ROMAN[next.tier] + " NEEDS " + next.cost + " AP", false);
    } else {
      setApNudge(false, "", false);
    }
  }

  // ---- CompLock-safe top-bar item display during draft --------------------------------------------------------
  var markedBar = null;
  function clearInlineTopBar() {
    for (var i = 0; i < styledPlayers.length; i++) {
      var st = styledPlayers[i];
      if (ok(st.nw)) { st.nw.style.opacity = null; st.nw.style.height = null; }
      if (ok(st.mods)) { st.mods.style.marginTop = null; st.mods.style.uiScale = null; }
      for (var j = 0; j < st.hidden.length; j++) {
        if (ok(st.hidden[j])) st.hidden[j].style.visibility = null;
      }
    }
    styledPlayers = [];
  }
  function markBar(bar, on) {
    if (markedBar && markedBar !== bar) flag(markedBar, "SbcDraft", false);
    markedBar = ok(bar) ? bar : null;
    flag(markedBar, "SbcDraft", on);
    if (!on) {
      clearInlineTopBar();
      return;
    }
    if (styledPlayers.length || !ok(bar)) return;
    // Belt-and-suspenders: also open each player's item rows cleanly inline so CompLock HUD++'s
    // pak01 citadel_hud_top_bar_player.vxml_c never blocks showing everyone's items during drafts.
    var players = byType(bar, "CitadelHudTopBarPlayer");
    for (var i = 0; i < players.length; i++) {
      var p = players[i];
      var nw = find(p, "PlayerNameNWContainer");
      var mods = find(p, "PlayerModsContainer");
      if (!ok(nw) || !ok(mods)) continue;
      var hideList = [];
      var info = byClass(nw, "PlayerInfoContainer")[0];
      var det = find(nw, "PlayerStatDetails");
      var ab = find(nw, "PlayerAbilitiesContainer");
      if (ok(info)) { info.style.visibility = "collapse"; hideList.push(info); }
      if (ok(det)) { det.style.visibility = "collapse"; hideList.push(det); }
      if (ok(ab)) { ab.style.visibility = "collapse"; hideList.push(ab); }
      nw.style.opacity = "1";
      nw.style.height = "fit-children";
      mods.style.marginTop = "44px";
      mods.style.uiScale = "76%";
      styledPlayers.push({ nw: nw, mods: mods, hidden: hideList });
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
    var cut = text.slice(0, max - 3), at = cut.lastIndexOf(" ");
    return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "") + "...";
  }
  function rerollLine(text) { return text.replace(/^\d+ rerolls? left\.\s*/i, "").replace(/\s*Reroll \(lost at round end\)\.?$/i, ""); }
  function signed(n) { return (n > 0 ? "+" : n < 0 ? "-" : "") + Math.abs(n).toFixed(1); }

  function applyVisualSettings(s) {
    flag(root, "SbcDisabled", !s.enabled);
    flag(root, "SbcAnimReduced", s.animations === "reduced");
    flag(root, "SbcAnimOff", s.animations === "off");
    flag(root, "SbcDetailCompact", s.reasonDetail === "compact");
    flag(root, "SbcDetailPick", s.reasonDetail === "pick");
    for (var i = 0; i < SCALES.length; i++) {
      flag(root, "SbcScale" + SCALES[i], s.uiScale === SCALES[i]);
    }
  }

  function showCards(advice, opts, s) {
    var wantReroll = !!(advice && advice.reroll && s.showReroll);
    for (var i = 0; i < opts.length; i++) {
      var p = opts[i];
      var c = advice ? advice.cards[i] : null;
      var edge = c && typeof c.edge === "number" ? c.edge : null;
      var best = !!advice && advice.pick === i;
      flag(p, "SbcBest", best);
      flag(p, "SbcOther", !!c && !best);
      flag(p, "SbcDim", s.dimOtherCards && !!c && !best && !wantReroll);
      flag(p, "SbcPos", edge !== null && edge >= 0.05);
      flag(p, "SbcNeg", edge !== null && edge <= -0.05);
      flag(p, "SbcAnimOff", s.animations === "off");
      flag(p, "SbcAnimReduced", s.animations === "reduced");
      // Alternate pulse class so Panorama replays the stamp-in animation on rerolls/new choices.
      flag(p, "SbcStampA", best && swapParity);
      flag(p, "SbcStampB", best && !swapParity);
      setText(p, "SbcBadgeText", wantReroll ? "Best here" : "Best pick");
      setText(p, "SbcBadgeEdge", !c ? "" : edge !== null ? signed(edge) : c.known ? "" : "?");
    }
  }

  function showBanner(advice, s) {
    var wantReroll = !!(advice.reroll && s.showReroll);
    var name = advice.pick === null ? "" : advice.cards[advice.pick].name;
    var verb = name && advice.title.indexOf(name) >= 0 ? advice.title.replace(name, "").replace(/[\s:]+$/, "").trim() : advice.title;
    setText(root, "SbcVerb", wantReroll ? "Best move" : verb || "Pick");
    setText(root, "SbcItem", wantReroll ? "Re-roll" : name);
    var alt = wantReroll && name ? "or take " + name : "";
    setText(root, "SbcAlt", alt);
    flag(find(root, "SbcAlt"), "SbcEmpty", !alt);
    var lead = wantReroll && advice.rerollReason ? rerollLine(advice.rerollReason) : (advice.reasons[0] || "");
    setText(root, "SbcReason", s.reasonDetail === "pick" ? "" : brief(lead, 128));
    flag(find(root, "SbcReason"), "SbcEmpty", s.reasonDetail === "pick" || !lead);
    for (var i = 0; i < CATEGORIES.length; i++) {
      flag(root, "SbcCat_" + CATEGORIES[i], advice.pickCategory === CATEGORIES[i]);
    }
    flag(root, "SbcRerollOn", wantReroll);
    flag(root, "SbcSwapA", swapParity);
    flag(root, "SbcSwapB", !swapParity);
  }

  function showWhy(advice, s) {
    var box = find(root, "SbcReasons");
    if (!box) return;
    empty(box);
    if (s.reasonDetail === "pick") return;
    var wantReroll = !!(advice.reroll && s.showReroll);
    // Filter out duplicate "Imbue it on ..." reason line when advice.imbue carries it separately.
    var rawReasons = advice.reasons.slice(wantReroll ? 0 : 1, 5).filter(function (t) {
      return !(advice.imbue && /^Imbue it on /i.test(t));
    });
    var rows = rawReasons.map(function (t) { return ["", t]; });
    if (advice.imbue) rows.push(["SbcInfo", advice.imbue]);
    if (!wantReroll && s.showReroll && advice.rerollReason) rows.push(["SbcInfo", advice.rerollReason]);
    if (advice.caveat) rows.push(["SbcWarn", advice.caveat]);
    var limit = s.reasonDetail === "compact" ? 1 : 3;
    rows.slice(0, limit).forEach(function (r) {
      var row = make("Panel", box, "SbcReasonRow" + (r[0] ? " " + r[0] : ""));
      make("Panel", row, "SbcBullet");
      make("Label", row, "SbcReasonText", brief(r[1], 98));
    });
  }

  function showBuild(advice, s) {
    var sec = find(root, "SbcBuildSection");
    var box = find(root, "SbcBuild");
    if (sec) flag(sec, "SbcEmpty", s.reasonDetail === "pick");
    if (!box) return;
    empty(box);
    if (s.reasonDetail === "pick") return;
    advice.build.forEach(function (item) {
      image(make("Panel", box, "SbcTile SbcCat_" + item.category), item.icon);
    });
    var note = !advice.build.length ? (sawSelected ? "" : "Fills in as you take cards.") : "";
    setText(root, "SbcBuildNote", note);
    flag(find(root, "SbcBuildNote"), "SbcEmpty", !note);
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
    var next = plan.ranksRead && plan.next ? "Next: " + plan.next.name + " (" + plan.next.cost + " AP)" : "";
    setText(root, "SbcAbilityNext", next);
    var note = plan.ranksRead ? "" : "Numbers are the order to take each tier.";
    setText(root, "SbcAbilityNote", note);
    flag(find(root, "SbcAbilityNote"), "SbcEmpty", !note);
  }

  function show(advice, opts, s) {
    applyVisualSettings(s);
    showCards(advice, opts, s);
    flag(root, "SbcOn", !!advice && s.enabled);
    if (!advice || !s.enabled) return;
    try {
      showBanner(advice, s);
      showWhy(advice, s);
      showBuild(advice, s);
      showAbilities(advice, s);
    } catch (e) {
      $.Msg(TAG + "show failed: " + e);
      setText(root, "SbcReason", "Street Brawl Companion: could not draw advice (" + e + ")");
    }
  }

  function fail(text) {
    flag(root, "SbcOn", true);
    setText(root, "SbcVerb", "Street Brawl Companion");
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

  function readDraftInput(cards, side, bar, s) {
    var own = find(root, "DraftPanelContents") || root;
    var choice = /(\d)\s*of\s*3/i.exec(textOf(find(root, "CountLabel")));
    var rerolls = numberIn(labels(own, { CitadelItemDraftOption: 1 }), /(\d+)\s*re-?rolls?\s+remaining/i);
    scanRecentPurchases();
    var hudOwned = readOwnHudItems();
    var mergedOwned = taken.slice();
    for (var i = 0; i < hudOwned.length; i++) {
      if (mergedOwned.indexOf(hudOwned[i]) < 0) mergedOwned.push(hudOwned[i]);
    }
    var ownFeed = side.hero ? (heroFeedItems[String(side.hero)] || []) : [];
    for (var j = 0; j < ownFeed.length; j++) {
      if (mergedOwned.indexOf(ownFeed[j]) < 0) mergedOwned.push(ownFeed[j]);
    }
    var enemyItems = feedItemsForHeroes(side.enemies);
    var allyItems = feedItemsForHeroes(side.allies);
    var enemySummary = summarizeTeamBuild(side.foes);
    var allySummary = summarizeTeamBuild(side.friends);
    return {
      cards: cards,
      heroId: side.hero,
      enemyHeroIds: side.enemies,
      allyHeroIds: side.allies,
      ownedItemNames: mergedOwned,
      enemyItemNames: enemyItems,
      allyItemNames: allyItems,
      enemyBuildSummary: enemySummary,
      allyBuildSummary: allySummary,
      abilityRanks: readAbilityRanks(side.me),
      abilityPoints: readAbilityPoints(),
      round: readRound(bar),
      choice: choice ? Number(choice[1]) : null,
      rerolls: rerolls ? rerolls.value : null,
      maxActiveItems: s.maxActiveItems,
      holdPick: true
    };
  }

  function evaluateDraft() {
    var s = settings();
    var opts, cards;
    try { opts = options(); cards = opts.map(card); } catch (e) { return false; }

    var closed = !opts.length || has(root, "Waiting") || has(root, "Finish") || has(root, "ShowLogo") || has(root, "NoDraftsAvailable");
    if (closed) {
      commitCandidate();
      shownNames = "";
      markBar(markedBar, false);
      if (lastKey !== null) { lastKey = null; show(null, opts, s); }
      return false;
    }

    // Transient frame where a card's ItemName hasn't resolved yet: do NOT commitCandidate()!
    if (cards.some(function (c) { return !c.name; })) {
      return true;
    }

    var input, key, side, h, bar;
    try {
      h = hud();
      bar = topBar();
      side = teams(bar);
      input = readDraftInput(cards, side, bar, s);
      var showTopItems = s.enabled && s.showTeamItems && !scoreboardUp(side.me || bar, h);
      markBar(bar, showTopItems);

      var stage = input.round + ":" + input.choice;
      if (shownStage && stage !== shownStage && input.choice !== null) {
        commitCandidate();
      }
      if (input.choice !== null) shownStage = stage;
      trackDraftPick(opts, cards);
      checkNewMatch(input);
      // Refresh ownedItemNames in case commitCandidate or checkNewMatch updated `taken`.
      var merged = taken.slice();
      for (var i = 0; i < input.ownedItemNames.length; i++) {
        if (merged.indexOf(input.ownedItemNames[i]) < 0) merged.push(input.ownedItemNames[i]);
      }
      input.ownedItemNames = merged;
      key = JSON.stringify({ input: input, ui: [s.enabled, s.showReroll, s.reasonDetail, s.draftAbilityChart, s.dimOtherCards, s.animations, s.uiScale] });
    } catch (e) {
      $.Msg(TAG + "read failed: " + e);
      return true;
    }

    if (key === lastKey) return true;
    lastKey = key;
    swapParity = !swapParity;
    if (typeof SbcCore === "undefined" || !SbcCore.advise) {
      fail("The advice script did not load.");
      return true;
    }
    var advice = null;
    try { advice = SbcCore.advise(input); } catch (e) { $.Msg(TAG + "advise failed: " + e); fail("Advice failed (" + e + ")"); return true; }
    if (s.debugProbe) {
      $.Msg(TAG + "items: own=" + input.ownedItemNames.length + " enemyFeed=" + input.enemyItemNames.length
        + " allyFeed=" + input.allyItemNames.length
        + " enemyBar=" + input.enemyBuildSummary.weaponItems + "W/" + input.enemyBuildSummary.spiritItems + "S/" + input.enemyBuildSummary.vitalityItems + "V"
        + " res=" + input.enemyBuildSummary.avgBulletResist + "/" + input.enemyBuildSummary.avgSpiritResist);
    }
    show(advice, opts, s);
    return true;
  }

  // ---- event-driven schedulers (sleep completely when idle!) --------------------------------------------------
  function scheduleDraft() {
    draftTimer = cancel(draftTimer);
    var active = evaluateDraft();
    if (active || gState.draft) {
      draftTimer = $.Schedule(DRAFT_POLL, scheduleDraft);
    }
  }

  function scheduleTab() {
    tabTimer = cancel(tabTimer);
    updateAbilityHud();
    if (gState.scoreboard || gState.detail) {
      tabTimer = $.Schedule(TAB_POLL, scheduleTab);
    }
  }

  function idleTick() {
    idleTimer = null;
    var h = hud();
    if (!inHideout(h)) {
      scanRecentPurchases();
      // If a draft opened without firing GlobalClassChanged (safety net), wake the fast loop immediately.
      if (!draftTimer && isDraftActive()) scheduleDraft();
      if (!tabTimer) updateAbilityHud();
    } else if (taken.length || lastStage) {
      resetMatchState(null, "");
      setApNudge(false, "", false);
    }
    idleTimer = $.Schedule(IDLE_WATCH, idleTick);
  }

  function onGlobalClass(name, state) {
    var on = !!state;
    if (name === "gItemDraftOpen") { gState.draft = on; scheduleDraft(); }
    else if (name === "gScoreboardOpen") { gState.scoreboard = on; scheduleTab(); if (gState.draft || isDraftActive()) scheduleDraft(); }
    else if (name === "gDetailView") { gState.detail = on; scheduleTab(); }
    else if (name === "gShopOpen") { gState.shop = on; updateAbilityHud(); }
    else if (name === "gStreetBrawl") { gState.brawl = on; }
    else if (name === "InHideout" || name === "connectedToHideout") {
      gState.hideout = on;
      if (on) { resetMatchState(null, ""); setApNudge(false, "", false); }
    }
  }

  // Hook Panorama events for 0 ms wakeup.
  try { $.RegisterForUnhandledEvent("GlobalClassChanged", onGlobalClass); } catch (e) {}
  try { $.RegisterEventHandler("StyleClassesChanged", root, function () { scheduleDraft(); }); } catch (e) {}
  var optBox = find(root, "OptionsContainer");
  if (ok(optBox)) {
    try { $.RegisterEventHandler("StyleClassesChanged", optBox, function () { scheduleDraft(); }); } catch (e) {}
    try { $.RegisterEventHandler("PanelLoaded", optBox, function () { scheduleDraft(); }); } catch (e) {}
  }

  // Live settings updates from Escape menu + load saved settings at HUD start.
  if (typeof SbcStore !== "undefined") {
    SbcStore.onChange(function () {
      lastKey = null;
      lastAbilityKey = null;
      evaluateDraft();
      updateAbilityHud();
    });
    SbcStore.load(root, function () {
      lastKey = null;
      lastAbilityKey = null;
      evaluateDraft();
      updateAbilityHud();
    });
  }

  $.Msg(TAG + "HUD ready; pick logic " + (typeof SbcCore === "undefined" ? "MISSING" : "loaded (client " + SbcCore.catalogClient + ")"));
  // Run one initial sync (also supports headless Node test harnesses that call $.Schedule once).
  scheduleDraft();
  updateAbilityHud();
  idleTimer = $.Schedule(IDLE_WATCH, idleTick);
})();
