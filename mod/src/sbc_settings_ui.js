// Street Brawl Companion settings: one extra line in the Escape menu that opens one page in the style of the
// game's own settings. The page is loaded into #EscapeMenu with BLoadLayout("layout/sbc_settings.xml") and the
// line is added by script, so hud_escape_menu.vxml_c stays free for CompLock HUD++.
var SbcSettingsMenu = (function () {
  "use strict";

  var root = $.GetContextPanel();
  var host = null, escMenu = null, hudRoot = null;
  var shown = false, syncing = false, menuHadFocus = false;
  var watchTimer = null, attachTimer = null, fadeTimer = null, copyTimer = null;

  var CHOICES = { maxActiveItems: [0, 1, 2, 3, 4], uiScale: [85, 90, 95, 100, 105, 110, 115, 120] };
  // Rows that do nothing while Recommend items is off.
  var NEEDS_ITEMS = { maxActiveItems: true, showReason: true, showReroll: true };
  var TIPS = { maxActiveItems: "The most items with a button to press it will recommend." };
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // Escape menu, from the game's hud_escape_menu.vcss: Swap Hero sits 280px above the bottom, a line is 32px high.
  var HERO_MARGIN = 280, LINE_HEIGHT = 32;

  function ok(p) { return !!(p && (!p.IsValid || p.IsValid())); }
  function cancel(h) { if (h) { try { $.CancelScheduled(h); } catch (e) {} } return null; }
  function flag(p, c, on) { try { if (ok(p) && p.BHasClass(c) !== !!on) p.SetHasClass(c, !!on); } catch (e) {} }
  function find(id) { return ok(host) ? host.FindChildTraverse(id) : null; }
  function byClass(p, c) { return ok(p) ? p.FindChildrenWithClassTraverse(c) : []; }
  function on(p, event, fn) { if (ok(p)) p.SetPanelEvent(event, fn); }
  function send() { try { $.DispatchEvent.apply($, arguments); } catch (e) {} }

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

  function hasFocus(p) {
    try { return ok(p) && (p.BHasKeyFocus() || p.BHasDescendantKeyFocus()); } catch (e) { return false; }
  }

  function apply(key, value) {
    var patch = {};
    patch[key] = value;
    SbcStore.set(root, patch);
  }

  // ---- Rows ----
  function lightGroup(index) {
    byClass(host, "SettingsSubsectionContainer").forEach(function (g, i) { flag(g, "ActiveSection", i === index); });
  }

  function wireGroup(group, index) {
    var light = function () { lightGroup(index); };
    on(group, "onmouseover", light);
    byClass(group, "SettingsRow").forEach(function (row) { wireRow(row, row.id.replace("SbcRow_", ""), light); });
  }

  function wireRow(row, key, light) {
    var tip = TIPS[key];
    on(row, "onmouseover", function () {
      light();
      if (tip) send("UIShowTextTooltipStyled", row, tip, "SettingsMenuTooltip");
    });
    if (tip) on(row, "onmouseout", function () { send("UIHideTextTooltip", row); });
    on(byClass(row, "SettingsRowResetButton")[0], "onactivate", function () { apply(key, SbcStore.normalize(null)[key]); });
    on(byClass(row, "SbcToggle")[0], "onactivate", function () { apply(key, !SbcStore.get(root)[key]); });
    choicesOf(row).forEach(function (button, i) {
      on(button, "onactivate", function () { if (!syncing) apply(key, CHOICES[key][i]); });
    });
    var slider = row.FindChildTraverse("Slider");
    if (ok(slider)) wireSlider(row, slider);
  }

  function choicesOf(row) {
    var box = byClass(row, "SbcChoices")[0], out = [];
    for (var i = 0; ok(box) && i < box.GetChildCount(); i++) out.push(box.GetChild(i));
    return out;
  }

  function wireSlider(row, slider) {
    var works = false;
    syncing = true;
    try {
      slider.min = 85;
      slider.max = 120;
      slider.increment = 5;
      slider.SetValueNoEvents(100);
      works = Math.abs(slider.value - 100) < 1;
    } catch (e) {}
    syncing = false;
    flag(row, "SbcNoSlider", !works);
    if (works) on(slider, "onvaluechanged", readSlider);
  }

  function sliderStep(slider) { return Math.round(slider.value / 5) * 5; }

  function readSlider() {
    var row = find("SbcRow_uiScale"), slider = ok(row) ? row.FindChildTraverse("Slider") : null;
    if (syncing || !ok(slider) || row.BHasClass("SbcNoSlider")) return;
    var v = sliderStep(slider);
    if (!(v >= 85 && v <= 120)) return;
    if (v !== SbcStore.get(root).uiScale) apply("uiScale", v);
    if (slider.mousedown === false && slider.value !== v) slider.SetValueNoEvents(v);
  }

  function sync() {
    if (!ok(host)) return;
    var s = SbcStore.get(root), defaults = SbcStore.normalize(null);
    syncing = true;
    byClass(host, "SettingsRow").forEach(function (row) {
      var key = row.id.replace("SbcRow_", ""), value = s[key];
      var changed = value !== defaults[key], off = !!NEEDS_ITEMS[key] && !s.recommendItems;
      flag(row, "SettingsRowModified", changed);
      flag(row, "NotDefaultValue", changed);
      flag(row, "SbcOn", value === true);
      flag(row, "SbcOff", off);
      row.hittest = !off;
      row.hittestchildren = !off;
      choicesOf(row).forEach(function (button, i) {
        if (CHOICES[key][i] !== value) return;
        try { button.SetSelected(true); } catch (e) { try { button.checked = true; } catch (e2) {} }
      });
      var number = byClass(row, "SbcSizeValue")[0], slider = row.FindChildTraverse("Slider");
      if (ok(number)) number.text = value + "%";
      if (ok(slider) && !row.BHasClass("SbcNoSlider") && sliderStep(slider) !== value) slider.SetValueNoEvents(value);
    });
    syncing = false;
  }

  // ---- Version, statistics date and update ----
  function statsDate() {
    var iso = typeof SbcCore !== "undefined" ? /^\d{4}-(\d\d)-(\d\d)/.exec(String(SbcCore.statsThrough || "")) : null;
    var month = iso && MONTHS[Number(iso[1]) - 1];
    return month ? month + " " + Number(iso[2]) : "";
  }

  function line(id, text) {
    var p = find(id);
    if (ok(p)) p.text = text;
    flag(p, "SbcEmpty", !text);
  }

  function syncAbout() {
    if (!ok(host)) return;
    var info = SbcStore.updateInfo(root), date = statsDate();
    var version = typeof SbcCore !== "undefined" && SbcCore.modVersion ? String(SbcCore.modVersion) : "";
    line("SbcVersion", version ? "Version " + version : "");
    line("SbcStats", date ? "Stats through " + date : "");
    // A new release can also be the same version rebuilt for a newer game client.
    line("SbcUpdateText", info.latestVersion && info.latestVersion !== version ? "Version " + info.latestVersion + " available" : "Update available");
    flag(find("SbcUpdate"), "SbcEmpty", !info.available);
  }

  // ---- Page ----
  function ensurePage() {
    if (ok(host)) return true;
    var menu = findEscapeMenu();
    if (!ok(menu)) return false;
    var old = menu.FindChildTraverse("SbcSettingsHost");
    if (ok(old)) { try { old.DeleteAsync(0); } catch (e) {} }

    var page = $.CreatePanel("Panel", menu, "SbcSettingsHost");
    page.hittest = false;
    try { page.BLoadLayout("file://{resources}/layout/sbc_settings.xml", false, false); } catch (e) {}
    if (!ok(page.FindChildTraverse("SbcSettingsPage"))) {
      $.Msg("[SBC] settings layout load failed");
      try { page.DeleteAsync(0); } catch (e) {}
      return false;
    }
    host = page;
    on(host, "oncancel", close);
    on(find("SbcBackdrop"), "onactivate", close);
    on(find("SbcBack"), "onactivate", close);
    // Takes the clicks beside the controls, which would otherwise reach the backdrop and close the page.
    on(find("SbcSettingsPage"), "onactivate", function () {});
    on(find("SbcResetAll"), "onactivate", function () { SbcStore.reset(root); });
    on(find("SbcUpdateOpen"), "onactivate", function () { send("ExternalBrowserGoToURL", SbcStore.updateInfo(root).releaseUrl); });
    on(find("SbcUpdateCopy"), "onactivate", function () {
      send("CopyStringToClipboard", SbcStore.updateInfo(root).releaseUrl, "");
      var label = find("SbcUpdateCopyLabel");
      label.text = "Copied";
      copyTimer = cancel(copyTimer);
      copyTimer = $.Schedule(2, function () { copyTimer = null; if (ok(label)) label.text = "Copy link"; });
    });
    byClass(host, "SettingsSubsectionContainer").forEach(wireGroup);
    return true;
  }

  function fade(open) {
    flag(host, "SbcOpen", open);
    flag(find("SettingsBody"), "ShowSettings", open);
  }

  function watch() {
    watchTimer = null;
    if (!shown) return;
    if (!escOpen()) { close(); return; }
    readSlider();
    watchTimer = $.Schedule(0.12, watch);
  }

  function open() {
    if (shown || !escOpen() || !ensurePage()) return;
    shown = true;
    SbcStore.hold(true);
    sync();
    syncAbout();
    lightGroup(0);
    fadeTimer = cancel(fadeTimer);
    flag(host, "SbcClosed", false);
    // One frame later, so the page is there to fade in from its closed look.
    fadeTimer = $.Schedule(0, function () { fadeTimer = null; fade(true); });
    dressScreen(true);
    // Escape reaches the panel with the key focus first, so the page takes it over from the menu.
    menuHadFocus = hasFocus(escMenu);
    if (menuHadFocus) { try { host.SetAcceptsFocus(true); host.SetFocus(); } catch (e) {} }
    watchTimer = cancel(watchTimer);
    watchTimer = $.Schedule(0.12, watch);
  }

  function close() {
    if (!shown) return;
    shown = false;
    watchTimer = cancel(watchTimer);
    send("UIHideTextTooltip", find("SbcRow_maxActiveItems"));
    if (menuHadFocus && escOpen()) { try { escMenu.SetFocus(); } catch (e) {} }
    else if (hasFocus(host)) send("DropInputFocus", host);
    try { host.SetAcceptsFocus(false); } catch (e) {}
    dressScreen(false);
    fade(false);
    // Collapsed only after the fade, or the page would vanish at once.
    fadeTimer = cancel(fadeTimer);
    fadeTimer = $.Schedule(0.2, function () { fadeTimer = null; flag(host, "SbcClosed", true); });
    SbcStore.hold(false);
  }

  /** The party portraits are drawn above the Escape menu and the game's name beside its logo; the game's own
      settings hide both. */
  function dressScreen(open) {
    try {
      var party = hudRoot.FindChildTraverse("CitadelPartyContainer");
      if (ok(party)) { if (open) party.style.zIndex = "-1"; else if (party.ClearPropertyFromCode) party.ClearPropertyFromCode("z-index"); else party.style.zIndex = "0"; }
      var top = hudRoot;
      for (var p = top; ok(p); p = p.GetParent()) top = p;
      flag(top.FindChildTraverse("ClientStatus"), "SettingsVisible", open);
    } catch (e) {}
  }

  // ---- The line in the Escape menu ----
  function childWith(parent, id) {
    for (var i = 0; i < parent.GetChildCount(); i++) {
      if (ok(parent.GetChild(i).FindChildTraverse(id))) return parent.GetChild(i);
    }
    return null;
  }

  // The lines grow upwards from the bottom of the menu, so every line the game does not have itself (this one,
  // CompLock's) pushes the first of them into Swap Hero: move what is above up by as much.
  function raiseMenu(menu, sub) {
    var extra = 0, i;
    for (i = 0; i < sub.GetChildCount(); i++) {
      var line = sub.GetChild(i);
      if (line.FindChildTraverse("PlayerFeedback") || line.FindChildTraverse("settings") || !byClass(line, "nav_menu_item").length) continue;
      extra += line.actuallayoutheight > 0 ? Math.round(line.actuallayoutheight / (line.actualuiscale_y || 1)) : LINE_HEIGHT;
    }
    var column = sub.GetParent();
    for (i = 0; i < column.GetChildCount(); i++) {
      var item = column.GetChild(i);
      if (item.id === "changehero") item.style.marginBottom = (HERO_MARGIN + extra) + "px";
      else if (item.BHasClass("primary")) item.style.transform = "translateY( " + -extra + "px )";
    }
  }

  function injectButton() {
    var menu = findEscapeMenu();
    var sub = ok(menu) ? menu.FindChildTraverse("SubOptions") : null;
    if (!ok(sub)) return false;
    var button = sub.FindChildTraverse("SbcMenuButton");
    if (!ok(button)) {
      var row = $.CreatePanel("Panel", sub, "SbcMenuRow");
      button = $.CreatePanel("Button", row, "SbcMenuButton");
      button.AddClass("nav_menu_item");
      button.AddClass("minor");
      var label = $.CreatePanel("Label", button, "");
      label.AddClass("menuButtonLabel");
      label.text = "STREET BRAWL";
      label.hittest = false;
      var settings = childWith(sub, "settings");
      if (settings) sub.MoveChildBefore(row, settings);
    }
    button.SetPanelEvent("onactivate", open);
    raiseMenu(menu, sub);
    return true;
  }

  function ensureAttached() {
    attachTimer = null;
    if (!injectButton()) attachTimer = $.Schedule(1.5, ensureAttached);
  }

  if (typeof SbcStore === "undefined") return { open: function () {}, close: function () {} };
  SbcStore.onChange(function () { if (shown) sync(); });
  SbcStore.onUpdate(syncAbout);

  try {
    $.RegisterForUnhandledEvent("GlobalClassChanged", function (name) {
      if (name !== "ShowEscapeMenu") return;
      if (escOpen()) injectButton(); else close();
    });
  } catch (e) {}

  ensureAttached();

  return { open: open, close: close };
})();
