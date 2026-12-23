// Street Brawl Companion in-game Escape-menu settings panel.
// Injects a native Deadlock button ("STREET BRAWL") into #EscapeMenu -> #SubOptions and opens a
// sleek left-docked Deadlock settings drawer via BLoadLayout("file://{resources}/layout/sbc_settings.xml").
// Never patches hud_escape_menu.vxml_c, so it coexists cleanly with CompLock HUD++.
var SbcSettingsMenu = (function () {
  "use strict";

  var root = $.GetContextPanel();
  var host = null, panel = null, escMenu = null, hudRoot = null;
  var shown = false, watchTimer = null, attachTimer = null, saveStatus = null;
  var copyResetTimer = null, menuBadge = null, menuButton = null;
  var activeTab = "draft";
  var controls = {};

  var TABS = [
    { id: "draft", label: "Draft" },
    { id: "ability", label: "Abilities" },
    { id: "look", label: "Look" },
    { id: "match", label: "Match" }
  ];

  var ROWS = {
    match: [
      { type: "toggle", key: "matchReview", title: "Draft History", desc: "Keep picks in this window until the next match. Turning off clears history." }
    ],
    draft: [
      { type: "toggle", key: "enabled", title: "Enable Companion", desc: "Master switch for all Street Brawl Companion overlays." },
      { type: "segment", key: "maxActiveItems", title: "Max Active Items", desc: "Cap how many active items (buttons to press) are recommended.",
        options: [[0, "0"], [1, "1"], [2, "2"], [3, "3"], [4, "Any"]] },
      { type: "toggle", key: "showReroll", title: "Re-roll Callouts", desc: "Highlight when re-rolling beats all three cards." },
      { type: "segment", key: "reasonDetail", title: "Advice Detail", desc: "How much explanation to show beside the cards.",
        options: [["full", "Full"], ["compact", "Compact"], ["pick", "Pick Only"]] },
      { type: "toggle", key: "showTeamItems", title: "Everyone's Items", desc: "Show all players' item rows under the top bar while drafting." }
    ],
    ability: [
      { type: "toggle", key: "tabAbilityGuide", title: "Tab Upgrade Highlight", desc: "Highlight the next ability and tier pill when holding Tab." },
      { type: "toggle", key: "apReminder", title: "Unspent AP Reminder", desc: "Name the next upgrade above your ability bar while AP is unspent." },
      { type: "toggle", key: "draftAbilityChart", title: "Draft Ability Chart", desc: "Also show the 4x3 ability upgrade chart during drafts." }
    ],
    look: [
      { type: "toggle", key: "dimOtherCards", title: "Dim Other Cards", desc: "Step back passed-over cards so the best pick stands out." },
      { type: "segment", key: "animations", title: "Animations", desc: "Motion level for card stamps, entrances, and pulses.",
        options: [["full", "Full"], ["reduced", "Reduced"], ["off", "Off"]] },
      { type: "segment", key: "uiScale", title: "UI Scale", desc: "Resize companion text and badges on screen.",
        options: [[85, "85%"], [95, "95%"], [100, "100%"], [110, "110%"], [120, "120%"]] },
      { type: "toggle", key: "debugProbe", title: "Console Diagnostics", desc: "Print item-tracking reads to console ([SBC])." }
    ]
  };

  function ok(p) { return !!(p && (!p.IsValid || p.IsValid())); }
  function cancel(h) { if (h) { try { $.CancelScheduled(h); } catch (e) {} } return null; }
  function flag(p, c, on) { try { if (ok(p) && p.BHasClass(c) !== !!on) p.SetHasClass(c, !!on); } catch (e) {} }

  function findHud() {
    if (ok(hudRoot)) return hudRoot;
    var p = root, guard = 0, last = root;
    while (ok(p) && guard++ < 40) {
      last = p;
      if (p.FindChildTraverse && p.FindChildTraverse("EscapeMenu")) { hudRoot = p; return p; }
      try { p = p.GetParent(); } catch (e) { break; }
    }
    hudRoot = last;
    return last;
  }

  function findEscapeMenu() {
    if (ok(escMenu)) return escMenu;
    var h = findHud();
    if (!ok(h)) return null;
    try { escMenu = h.FindChildTraverse("EscapeMenu"); } catch (e) { escMenu = null; }
    return ok(escMenu) ? escMenu : null;
  }

  function escOpen() {
    var h = findHud();
    if (ok(h) && h.BHasClass("ShowEscapeMenu")) return true;
    var m = findEscapeMenu();
    for (var p = m; ok(p); ) {
      if (p.BHasClass("ShowEscapeMenu")) return true;
      try { p = p.GetParent(); } catch (e) { break; }
    }
    return false;
  }

  function make(type, parent, id, cls) {
    var p = $.CreatePanel(type, parent, id || "");
    if (cls) {
      var list = cls.split(" ");
      for (var i = 0; i < list.length; i++) if (list[i]) p.AddClass(list[i]);
    }
    return p;
  }

  function setStatus(text, isWarn) {
    if (!ok(saveStatus)) return;
    saveStatus.text = text;
    flag(saveStatus, "SbcStatusWarn", !!isWarn);
    if (ok(panel)) flag(panel.FindChildTraverse("SbcSettingsFoot"), "SbcStatusWarn", !!isWarn);
  }

  function applyPatch(patch) {
    if (typeof SbcStore === "undefined") return;
    setStatus("Saving...", false);
    SbcStore.set(root, patch, function (err) {
      if (err) setStatus("Saved for this session", true);
      else setStatus("Saved", false);
    });
    syncControls();
  }

  function syncControls() {
    if (typeof SbcStore === "undefined") return;
    var s = SbcStore.get(root);
    for (var key in controls) {
      if (controls.hasOwnProperty(key)) controls[key](s);
    }
    if (ok(panel)) {
      for (var i = 0; i < TABS.length; i++) {
        var tid = TABS[i].id;
        var tBtn = panel.FindChildTraverse("SbcTabBtn_" + tid);
        var tBody = panel.FindChildTraverse("SbcTabBody_" + tid);
        flag(tBtn, "SbcSelected", activeTab === tid);
        flag(tBody, "SbcTabActive", activeTab === tid);
      }
      if (!s.matchReview && typeof SbcCore !== "undefined") SbcCore.clearHistory(root);
      if (activeTab === "match") showMatch(s);
      flag(panel, "SbcMasterOff", !s.enabled);
      flag(panel, "SbcAnimReduced", s.animations === "reduced");
      flag(panel, "SbcAnimOff", s.animations === "off");
    }
  }

  function showMatch(settings) {
    var box = panel.FindChildTraverse("SbcMatchDetails");
    if (!ok(box)) return;
    box.RemoveAndDeleteChildren();
    function row(title, lines) {
      var r = make("Panel", box, "", "SbcSetRow");
      make("Label", r, "", "SbcSetRowTitle").text = title;
      lines.forEach(function (line) {
        if (line) make("Label", r, "", "SbcSetRowDesc").text = line;
      });
      return r;
    }
    var match = typeof SbcCore !== "undefined" && SbcCore.matchReview(root);
    if (!settings.enabled || !match) {
      row(settings.enabled ? "No draft yet" : "Companion disabled", []);
      return;
    }
    var plan = match.plan;
    row(match.hero + " · " + (match.complete ? "Last match" : plan.direction), [
      match.complete ? plan.direction : "",
      plan.strengths.length ? "Strong · " + plan.strengths.join(", ") : "",
      plan.needs.length ? "Needs · " + plan.needs.join(", ") : "",
      !match.complete && plan.targets.length ? "Look for · " + plan.targets.join(", ") : ""
    ].concat(plan.threats));
    if (!match.complete) match.imbues.forEach(function (name) {
      var slot = match.slots[name];
      var r = row(name + " · " + (match.abilities[slot] || "Unconfirmed"), ["Select the ability you imbued."]);
      var buttons = make("Panel", r, "", "SbcSegment");
      ["Unset", "1", "2", "3", "4"].forEach(function (label, index) {
        var b = make("Button", buttons, "", "SbcSegBtn");
        var text = make("Label", b, "", "SbcSegLabel");
        text.text = label;
        text.hittest = false;
        flag(b, "SbcSelected", (slot === undefined ? -1 : slot) === index - 1);
        b.SetPanelEvent("onactivate", function () {
          SbcCore.confirmImbue(root, name, index - 1);
          showMatch(settings);
        });
      });
    });
    if (settings.matchReview) match.entries.slice().reverse().forEach(function (e) {
      var stage = e.stage.split(":");
      row("Round " + (stage[0] === "null" ? "?" : stage[0]) + " · " + (e.selected || (match.complete ? "Pick unread" : "Offer")), [
        e.offers.join(" / "), e.warning,
        "Suggested · " + e.recommended + (e.alternative ? "   /   Alternative · " + e.alternative : ""),
        e.reason, e.direction + (e.owned.length ? " · " + e.owned.join(", ") : "")
      ].concat(e.threats));
    });
  }

  function buildRow(parent, spec) {
    var row = make("Panel", parent, "", "SbcSetRow" + (spec.key !== "enabled" ? " SbcChildRow" : " SbcMasterRow"));
    var head = make("Panel", row, "", "SbcSetRowHead");
    var textCol = make("Panel", head, "", "SbcSetRowText");
    var title = make("Label", textCol, "", "SbcSetRowTitle");
    title.text = spec.title;
    title.hittest = false;
    var desc = make("Label", textCol, "", "SbcSetRowDesc");
    desc.text = spec.desc;
    desc.hittest = false;

    if (spec.type === "toggle") {
      var btn = make("Button", head, "", "SbcToggle");
      var onText = make("Label", btn, "", "SbcToggleState SbcToggleOnText");
      onText.text = "On";
      onText.hittest = false;
      var offText = make("Label", btn, "", "SbcToggleState SbcToggleOffText");
      offText.text = "Off";
      offText.hittest = false;
      var knob = make("Panel", btn, "", "SbcToggleThumb");
      knob.hittest = false;
      btn.SetPanelEvent("onactivate", function () {
        var cur = SbcStore.get(root);
        var p = {}; p[spec.key] = !cur[spec.key];
        applyPatch(p);
      });
      controls[spec.key] = function (s) {
        flag(btn, "SbcOn", !!s[spec.key]);
      };
    } else if (spec.type === "segment") {
      var seg = make("Panel", row, "", "SbcSegment");
      var segBtns = [];
      for (var i = 0; i < spec.options.length; i++) {
        (function (opt) {
          var b = make("Button", seg, "", "SbcSegBtn");
          var l = make("Label", b, "", "SbcSegLabel");
          l.text = opt[1];
          l.hittest = false;
          b.SetPanelEvent("onactivate", function () {
            var p = {}; p[spec.key] = opt[0];
            applyPatch(p);
          });
          segBtns.push([opt[0], b]);
        })(spec.options[i]);
      }
      controls[spec.key] = function (s) {
        for (var j = 0; j < segBtns.length; j++) {
          flag(segBtns[j][1], "SbcSelected", s[spec.key] === segBtns[j][0]);
        }
      };
    }
  }

  function syncUpdate() {
    var info = typeof SbcStore !== "undefined" && SbcStore.updateInfo ? SbcStore.updateInfo(root) : null;
    var avail = !!(info && info.available);
    if (ok(menuBadge)) {
      menuBadge.text = "UPDATE";
      menuBadge.style.visibility = avail ? "visible" : "collapse";
    }
    if (!ok(panel)) return;
    var ver = panel.FindChildTraverse("SbcSettingsVersion");
    if (ok(ver)) {
      var curVer = (info && info.currentVersion) || (typeof SbcCore !== "undefined" && SbcCore.modVersion) || "";
      if (curVer) {
        ver.text = "v" + curVer;
      }
    }
    flag(panel, "SbcHasUpdate", avail);
    if (avail) {
      var title = panel.FindChildTraverse("SbcUpdateTitle");
      if (ok(title)) {
        title.text = "UPDATE AVAILABLE \u00B7 v" + info.latestVersion
          + (info.latestClient && info.latestClient !== info.currentClient ? " \u00B7 CLIENT " + info.latestClient : "");
      }
      var desc = panel.FindChildTraverse("SbcUpdateDesc");
      if (ok(desc)) {
        desc.text = "Installed v" + info.currentVersion + " \u2014 auto-updater didn't apply it yet."
          + (info.notes ? " " + info.notes : "");
      }
    }
  }

  function ensurePanel() {
    if (ok(panel) && ok(host)) return true;
    var menu = findEscapeMenu();
    if (!ok(menu)) return false;

    var existing = menu.FindChildTraverse("SbcSettingsHost");
    if (ok(existing)) { try { existing.DeleteAsync(0); } catch (e) {} }

    host = make("Panel", menu, "SbcSettingsHost", "");
    try { host.hittest = false; } catch (e) {}
    try {
      host.BLoadLayout("file://{resources}/layout/sbc_settings.xml", false, false);
    } catch (e) {
      $.Msg("[SBC] settings layout load failed: " + e);
    }
    panel = host.FindChildTraverse("SbcSettingsPanel");
    if (!ok(panel)) return false;
    controls = {};

    // The drawer's own handler stops clicks on its blank space here, so they never reach the
    // click-outside backdrop behind it.
    panel.SetPanelEvent("onactivate", function () {});
    var backdrop = host.FindChildTraverse("SbcBackdrop");
    if (ok(backdrop)) {
      backdrop.SetPanelEvent("onactivate", function () { close(); });
    }
    var closeBtn = panel.FindChildTraverse("SbcSettingsClose");
    if (ok(closeBtn)) {
      closeBtn.SetPanelEvent("onactivate", function () { close(); });
    }
    var resetBtn = panel.FindChildTraverse("SbcSettingsReset");
    if (ok(resetBtn)) {
      resetBtn.SetPanelEvent("onactivate", function () {
        setStatus("Resetting...", false);
        SbcStore.reset(root, function (err) {
          setStatus(err ? "Reset for this session" : "Reset to defaults", !!err);
        });
        syncControls();
      });
    }
    saveStatus = panel.FindChildTraverse("SbcSettingsStatus");

    var openUpdateBtn = panel.FindChildTraverse("SbcUpdateOpen");
    if (ok(openUpdateBtn)) {
      openUpdateBtn.SetPanelEvent("onactivate", function () {
        var info = typeof SbcStore !== "undefined" && SbcStore.updateInfo ? SbcStore.updateInfo(root) : null;
        var url = (info && info.releaseUrl) || "https://github.com/rndaom/StreetBrawlCompanion/releases/latest";
        try { $.DispatchEvent("ExternalBrowserGoToURL", url); } catch (e) {}
        setStatus("Opened GitHub Releases", false);
      });
    }
    var copyUpdateBtn = panel.FindChildTraverse("SbcUpdateCopy");
    if (ok(copyUpdateBtn)) {
      copyUpdateBtn.SetPanelEvent("onactivate", function () {
        var info = typeof SbcStore !== "undefined" && SbcStore.updateInfo ? SbcStore.updateInfo(root) : null;
        var url = (info && info.releaseUrl) || "https://github.com/rndaom/StreetBrawlCompanion/releases/latest";
        try { $.DispatchEvent("CopyStringToClipboard", url, ""); } catch (e) {}
        var copyLbl = panel.FindChildTraverse("SbcUpdateCopyLabel");
        if (ok(copyLbl)) {
          copyLbl.text = "Copied!";
          copyResetTimer = cancel(copyResetTimer);
          copyResetTimer = $.Schedule(2.0, function () {
            copyResetTimer = null;
            if (ok(copyLbl)) copyLbl.text = "Copy link";
          });
        }
        setStatus("Release link copied", false);
      });
    }

    var tabBar = panel.FindChildTraverse("SbcSettingsTabs");
    var bodyHost = panel.FindChildTraverse("SbcSettingsBodies");
    if (ok(tabBar) && ok(bodyHost)) {
      try { tabBar.RemoveAndDeleteChildren(); bodyHost.RemoveAndDeleteChildren(); } catch (e) {}
      for (var i = 0; i < TABS.length; i++) {
        (function (t) {
          var tb = make("Button", tabBar, "SbcTabBtn_" + t.id, "SbcTabBtn");
          var tl = make("Label", tb, "", "SbcTabLabel");
          tl.text = t.label;
          tl.hittest = false;
          tb.SetPanelEvent("onactivate", function () {
            activeTab = t.id;
            syncControls();
          });
          var body = make("Panel", bodyHost, "SbcTabBody_" + t.id, "SbcTabBody");
          var list = ROWS[t.id] || [];
          for (var j = 0; j < list.length; j++) buildRow(body, list[j]);
          if (t.id === "match") make("Panel", body, "SbcMatchDetails", "");
        })(TABS[i]);
      }
    }
    syncControls();
    syncUpdate();
    return true;
  }

  function watchEsc() {
    watchTimer = null;
    if (!shown) return;
    if (!escOpen()) { close(); return; }
    watchTimer = $.Schedule(0.12, watchEsc);
  }

  function open() {
    if (!escOpen()) return;
    if (!ensurePanel()) return;
    shown = true;
    if (typeof SbcStore !== "undefined") {
      SbcStore.hold(true);
      var st = SbcStore.status();
      setStatus(st.loaded ? "Saved across restarts" : st.error ? "Saved until you quit" : "Ready", false);
    }
    syncControls();
    syncUpdate();
    flag(host, "SbcOpen", true);
    flag(panel, "SbcOpen", true);
    watchTimer = cancel(watchTimer);
    watchTimer = $.Schedule(0.12, watchEsc);
  }

  function close() {
    shown = false;
    watchTimer = cancel(watchTimer);
    if (ok(host)) flag(host, "SbcOpen", false);
    if (ok(panel)) flag(panel, "SbcOpen", false);
    if (typeof SbcStore !== "undefined") SbcStore.hold(false);
  }

  function toggle() {
    if (shown) close(); else open();
  }

  // #SubOptions is anchored to the bottom of the menu and grows upward as rows are added, so the extra
  // COMPLOCK and STREET BRAWL rows push SUBMIT FEEDBACK up into SWAP HERO (#changehero). Start from a
  // lowered baseline, then measure the real layout and drop it further until it clears SWAP HERO by
  // SUB_GAP, never closer than SUB_GAP to ESC RESUME (#EscapeButton).
  var SUB_BASE = 94, SUB_GAP = 16, QUIT_GAP = 10;
  var subMargin = SUB_BASE, quitGap = QUIT_GAP, fitTimer = null, fitTries = 0;

  function boxOf(p) {
    try {
      if (!ok(p) || !p.GetPositionWithinWindow) return null;
      var pos = p.GetPositionWithinWindow();
      var h = p.actuallayoutheight, sc = p.actualuiscale_y || 1;
      if (!pos || !isFinite(pos.y) || !(h > 0)) return null;
      return { top: pos.y / sc, bottom: (pos.y + h) / sc };
    } catch (e) { return null; }
  }

  function fitSubOptions() {
    fitTimer = null;
    var menu = findEscapeMenu();
    var sub = ok(menu) ? menu.FindChildTraverse("SubOptions") : null;
    if (!ok(sub)) return;
    var subBox = boxOf(sub), hero = boxOf(menu.FindChildTraverse("changehero"));
    if (!subBox || !hero) {
      if (fitTries++ < 10) fitTimer = $.Schedule(0.1, fitSubOptions);
      return;
    }
    var overlap = Math.ceil(hero.bottom + SUB_GAP - subBox.top);
    if (overlap <= 0) return;
    var esc = boxOf(menu.FindChildTraverse("EscapeButton"));
    var room = esc ? Math.floor(esc.top - SUB_GAP - subBox.bottom) : subMargin - 48;
    var drop = Math.max(0, Math.min(overlap, room, subMargin));
    if (drop > 0) {
      subMargin -= drop;
      sub.style.marginBottom = subMargin + "px";
    }
    var rest = overlap - drop;
    var quit = menu.FindChildTraverse("quit");
    if (rest > 0 && ok(quit) && quitGap > 0) {
      quitGap = Math.max(0, quitGap - rest);
      quit.style.marginTop = quitGap + "px";
    }
  }

  function scheduleFit() {
    fitTimer = cancel(fitTimer);
    if (!escOpen()) return;
    fitTries = 0;
    fitTimer = $.Schedule(0.05, fitSubOptions);
  }

  function injectButton() {
    var menu = findEscapeMenu();
    if (!ok(menu)) return false;
    var sub = menu.FindChildTraverse("SubOptions");
    if (!ok(sub)) return false;

    sub.style.marginBottom = subMargin + "px";
    var fb = sub.FindChildrenWithClassTraverse ? sub.FindChildrenWithClassTraverse("FeedbackRow")[0] : null;
    if (ok(fb)) fb.style.marginTop = "0px";
    var quit = menu.FindChildTraverse("quit");
    if (ok(quit)) quit.style.marginTop = quitGap + "px";
    scheduleFit();

    if (ok(sub.FindChildTraverse("SbcMenuRow"))) {
      menuButton = sub.FindChildTraverse("SbcMenuButton");
      menuBadge = sub.FindChildTraverse("SbcMenuUpdateBadge");
      syncUpdate();
      return true;
    }

    var row = make("Panel", sub, "SbcMenuRow", "SbcMenuRow");
    row.style.flowChildren = "right";
    row.style.overflow = "noclip";
    var btn = make("Button", row, "SbcMenuButton", "nav_menu_item minor");
    menuButton = btn;
    btn.SetPanelEvent("onactivate", toggle);
    btn.SetPanelEvent("onmouseover", function () {
      var info = typeof SbcStore !== "undefined" && SbcStore.updateInfo ? SbcStore.updateInfo(root) : null;
      var tip = info && info.available
        ? "Street Brawl Companion \u2014 Update v" + info.latestVersion + " available"
        : "Street Brawl Companion settings";
      try { $.DispatchEvent("CitadelUIShowTextTooltip", btn, tip); } catch (e) {}
    });
    btn.SetPanelEvent("onmouseout", function () {
      try { $.DispatchEvent("CitadelUIHideTextTooltip", btn); } catch (e) {}
    });
    var lbl = make("Label", btn, "SbcMenuButtonLabel", "menuButtonLabel");
    lbl.text = "STREET BRAWL";
    lbl.hittest = false;

    var badge = make("Label", row, "SbcMenuUpdateBadge", "");
    badge.text = "UPDATE";
    badge.hittest = false;
    badge.style.visibility = "collapse";
    badge.style.verticalAlign = "center";
    badge.style.marginLeft = "8px";
    badge.style.padding = "2px 6px 1px 6px";
    badge.style.borderRadius = "2px";
    badge.style.border = "1px solid #FFB13D99";
    badge.style.backgroundColor = "#2A1E0EE6";
    badge.style.color = "#FFB13D";
    badge.style.fontSize = "11px";
    badge.style.letterSpacing = "1.5px";
    menuBadge = badge;
    syncUpdate();

    var settingsRow = null;
    try {
      var n = sub.GetChildCount();
      for (var i = 0; i < n; i++) {
        var c = sub.GetChild(i);
        if (ok(c) && c.BHasClass && c.BHasClass("SettingsRow")) { settingsRow = c; break; }
      }
      if (ok(settingsRow) && sub.MoveChildBefore) sub.MoveChildBefore(row, settingsRow);
    } catch (e) {}
    return true;
  }

  function ensureAttached() {
    attachTimer = null;
    if (!injectButton()) {
      attachTimer = $.Schedule(1.5, ensureAttached);
    }
  }

  if (typeof SbcStore !== "undefined") {
    SbcStore.onChange(function () { if (shown) syncControls(); });
    if (SbcStore.onUpdate) SbcStore.onUpdate(syncUpdate);
  }

  try {
    $.RegisterForUnhandledEvent("GlobalClassChanged", function (name) {
      if (name === "ShowEscapeMenu") {
        injectButton();
      }
    });
  } catch (e) {}

  ensureAttached();

  return { open: open, close: close, toggle: toggle, injectButton: injectButton };
})();
