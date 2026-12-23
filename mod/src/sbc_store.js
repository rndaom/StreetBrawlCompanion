// Street Brawl Companion settings store for Panorama.
// Keeps settings in two layers:
//   1. Instant session memory on the top-level HUD panel (Attribute "SbcSettingsSession") so every panel
//      stays in sync immediately and works 100% offline.
//   2. Cross-restart persistence via a tiny static GitHub Pages localStorage helper (docs/store.html)
//      opened invisibly in a 2x2 CitadelHTMLPanel (same pattern as CompLock HUD++).
var SbcStore = (function () {
  "use strict";

  var URL = "https://rndaom.github.io/StreetBrawlCompanion/store.html";
  var KEY = "settings";
  var SESSION_ATTR = "SbcSettingsSession";
  var UPDATE_ATTR = "SbcUpdateSession";
  var UPDATE_TTL_MS = 30 * 60 * 1000;
  var REPO_PREFIX = "https://github.com/rndaom/StreetBrawlCompanion";
  var DEFAULT_RELEASE_URL = REPO_PREFIX + "/releases/latest";
  var TIMEOUT = 8;
  var RETRY = 60;
  var IDLE = 3;

  var panel = null, ready = false, queue = [], pending = null, nextId = 1;
  var timer = null, loading = null, idle = null, held = false;
  var listeners = [], updateListeners = [], current = null, remoteLoaded = false, remoteError = "";
  var updateState = null;

  function ok(p) { return !!(p && (!p.IsValid || p.IsValid())); }
  function cancel(h) { if (h) { try { $.CancelScheduled(h); } catch (e) {} } return null; }

  function topOf(p) {
    var cur = p, guard = 0, last = p;
    while (ok(cur) && guard++ < 40) {
      last = cur;
      try {
        var par = cur.GetParent();
        if (!ok(par)) break;
        cur = par;
      } catch (e) { break; }
    }
    return last;
  }

  function normalize(raw) {
    if (typeof SbcCore !== "undefined" && SbcCore.normalizeModSettings) {
      return SbcCore.normalizeModSettings(raw);
    }
    var def = {
      v: 1, t: 0, enabled: true, maxActiveItems: 4, showReroll: true, reasonDetail: "full",
      showTeamItems: true, matchReview: false, tabAbilityGuide: true, apReminder: true, draftAbilityChart: false,
      dimOtherCards: true, animations: "full", uiScale: 100, debugProbe: false
    };
    if (!raw || typeof raw !== "object") return def;
    var out = {};
    for (var k in def) out[k] = Object.prototype.hasOwnProperty.call(raw, k) ? raw[k] : def[k];
    return out;
  }

  function readSession(from) {
    var top = topOf(from || $.GetContextPanel());
    if (!ok(top)) return null;
    var raw = "";
    try { raw = top.GetAttributeString(SESSION_ATTR, ""); } catch (e) {}
    if (!raw) return null;
    try { return normalize(JSON.parse(raw)); } catch (e) { return null; }
  }

  function writeSession(from, s) {
    var top = topOf(from || $.GetContextPanel());
    if (!ok(top)) return;
    try { top.SetAttributeString(SESSION_ATTR, JSON.stringify(s)); } catch (e) {}
  }

  function notify() {
    var snap = normalize(current);
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](snap); } catch (e) {}
    }
  }

  function parseSemver(v) {
    var s = String(v || "").replace(/^\s*[vV]/, "").split(/[-+]/)[0];
    var parts = s ? s.split(".") : [];
    var out = [0, 0, 0];
    for (var i = 0; i < 3; i++) {
      var n = parseInt(parts[i], 10);
      out[i] = isFinite(n) && n >= 0 ? n : 0;
    }
    return out;
  }

  function isNewerUpdate(remoteVer, remoteClient, localVer, localClient) {
    var r = parseSemver(remoteVer);
    var l = parseSemver(localVer);
    for (var i = 0; i < 3; i++) {
      if (r[i] > l[i]) return true;
      if (r[i] < l[i]) return false;
    }
    var rc = parseInt(String(remoteClient || ""), 10);
    var lc = parseInt(String(localClient || ""), 10);
    if (isFinite(rc) && isFinite(lc) && rc > 0 && lc > 0) {
      return rc > lc;
    }
    return false;
  }

  function safeReleaseUrl(u) {
    return typeof u === "string" && u.indexOf(REPO_PREFIX) === 0 ? u : DEFAULT_RELEASE_URL;
  }

  function localBuildInfo() {
    var ver = typeof SbcCore !== "undefined" && SbcCore.modVersion ? String(SbcCore.modVersion) : "0.0.0";
    var cli = typeof SbcCore !== "undefined" && SbcCore.catalogClient ? String(SbcCore.catalogClient) : "0";
    return { version: ver, client: cli };
  }

  function blankUpdateState() {
    var loc = localBuildInfo();
    return {
      available: false,
      checked: false,
      checkedAt: 0,
      currentVersion: loc.version,
      currentClient: loc.client,
      latestVersion: "",
      latestClient: "",
      releaseUrl: DEFAULT_RELEASE_URL,
      notes: "",
      error: ""
    };
  }

  function copyUpdate(u) {
    var base = blankUpdateState();
    if (!u || typeof u !== "object") return base;
    return {
      available: !!u.available,
      checked: !!u.checked,
      checkedAt: Number(u.checkedAt) || 0,
      currentVersion: String(u.currentVersion || base.currentVersion),
      currentClient: String(u.currentClient || base.currentClient),
      latestVersion: String(u.latestVersion || ""),
      latestClient: String(u.latestClient || ""),
      releaseUrl: safeReleaseUrl(u.releaseUrl),
      notes: String(u.notes || ""),
      error: String(u.error || "")
    };
  }

  function readUpdateSession(from) {
    var top = topOf(from || $.GetContextPanel());
    if (!ok(top)) return null;
    var raw = "";
    try { raw = top.GetAttributeString(UPDATE_ATTR, ""); } catch (e) {}
    if (!raw) return null;
    try { return copyUpdate(JSON.parse(raw)); } catch (e) { return null; }
  }

  function writeUpdateSession(from, u) {
    var top = topOf(from || $.GetContextPanel());
    if (!ok(top)) return;
    try { top.SetAttributeString(UPDATE_ATTR, JSON.stringify(u)); } catch (e) {}
  }

  function notifyUpdate() {
    var snap = copyUpdate(updateState);
    for (var i = 0; i < updateListeners.length; i++) {
      try { updateListeners[i](snap); } catch (e) {}
    }
  }

  function closeHtml() {
    idle = cancel(idle);
    loading = cancel(loading);
    if (ok(panel)) { try { panel.DeleteAsync(0); } catch (e) {} }
    panel = null;
    ready = false;
  }

  function finish(err, value) {
    var req = pending;
    pending = null;
    timer = cancel(timer);
    if (req && req.cb) { try { req.cb(err, value); } catch (e) {} }
    if (err && !ready) {
      while (queue.length) {
        var q = queue.shift();
        if (q.cb) { try { q.cb(err, null); } catch (e) {} }
      }
      closeHtml();
      return;
    }
    drain();
  }

  function drain() {
    if (!ready || pending) return;
    if (!queue.length) {
      idle = cancel(idle);
      if (!held) {
        idle = $.Schedule(IDLE, function () { idle = null; if (!pending && !queue.length && !held) closeHtml(); });
      }
      return;
    }
    idle = cancel(idle);
    pending = queue.shift();
    timer = $.Schedule(TIMEOUT, function () { timer = null; finish("timeout", null); });
    try {
      panel.SetURL(URL + "#" + encodeURIComponent(JSON.stringify({ id: pending.id, op: pending.op, key: pending.key || KEY, value: pending.value })));
    } catch (e) {
      finish(String(e), null);
    }
  }

  function onTitle(p, title) {
    if (p !== panel || typeof title !== "string") return;
    if (title.indexOf("SBC_READY") === 0) {
      loading = cancel(loading);
      ready = true;
      drain();
    } else if (title.indexOf("SBC_ERROR") === 0) {
      loading = cancel(loading);
      ready = false;
      finish(title, null);
    } else if (title.indexOf("SBC:") === 0 && pending) {
      var res;
      try { res = JSON.parse(title.slice(4)); } catch (e) { return; }
      if (res.id === pending.id) finish(res.error || null, res.value);
    }
  }

  function openHtml(parent) {
    if (ok(panel)) return;
    if (!URL || !ok(parent)) return;
    try {
      panel = $.CreatePanel("CitadelHTMLPanel", parent, "SbcStoreHtml");
      panel.hittest = false;
      panel.acceptsfocus = false;
      panel.style.ignoreParentFlow = "true";
      panel.style.width = "2px";
      panel.style.height = "2px";
      panel.style.opacity = "0.01";
      ready = false;
      $.RegisterEventHandler("HTMLTitle", panel, onTitle);
      panel.SetURL(URL);
      loading = $.Schedule(TIMEOUT, function () { loading = null; if (!ready) finish("offline", null); });
    } catch (e) {
      panel = null;
      finish(String(e), null);
    }
  }

  function request(parent, op, value, cb, keyOverride) {
    if (!URL) { if (cb) cb("disabled", null); return; }
    queue.push({ id: nextId++, op: op, key: keyOverride || KEY, value: value, cb: cb });
    openHtml(parent);
    drain();
  }

  function get(from) {
    if (!current) {
      current = readSession(from) || normalize(null);
    }
    return normalize(current);
  }

  function set(from, patch, persistCb) {
    var next = normalize(current || readSession(from));
    for (var k in patch) {
      if (patch.hasOwnProperty(k)) next[k] = patch[k];
    }
    next = normalize(next);
    next.t = Date.now();
    current = next;
    writeSession(from, next);
    notify();
    request(from || $.GetContextPanel(), "set", JSON.stringify(next), function (err) {
      remoteError = err ? String(err) : "";
      if (persistCb) persistCb(err || null, next);
    });
    return next;
  }

  function reset(from, persistCb) {
    var def = normalize(null);
    def.t = Date.now();
    current = def;
    writeSession(from, def);
    notify();
    request(from || $.GetContextPanel(), "set", JSON.stringify(def), function (err) {
      remoteError = err ? String(err) : "";
      if (persistCb) persistCb(err || null, def);
    });
    return def;
  }

  function updateInfo(from) {
    if (!updateState) {
      updateState = readUpdateSession(from) || blankUpdateState();
    }
    return copyUpdate(updateState);
  }

  function checkUpdate(from, cb, force) {
    var ctx = from || $.GetContextPanel();
    var cached = updateState || readUpdateSession(ctx);
    var loc = localBuildInfo();
    if (!force && cached && cached.checked && (Date.now() - cached.checkedAt) < UPDATE_TTL_MS) {
      cached.currentVersion = loc.version;
      cached.currentClient = loc.client;
      cached.available = isNewerUpdate(cached.latestVersion, cached.latestClient, loc.version, loc.client);
      updateState = copyUpdate(cached);
      notifyUpdate();
      if (cb) cb(null, copyUpdate(updateState));
      return;
    }
    request(ctx, "checkUpdate", null, function (err, value) {
      var locNow = localBuildInfo();
      if (err || !value || typeof value !== "object") {
        var prev = updateInfo(ctx);
        prev.error = err ? String(err) : "invalid";
        updateState = prev;
        writeUpdateSession(ctx, prev);
        notifyUpdate();
        if (cb) cb(prev.error, copyUpdate(prev));
        return;
      }
      var nextVer = String(value.version || "");
      var nextCli = String(value.clientVersion || "");
      var next = {
        available: isNewerUpdate(nextVer, nextCli, locNow.version, locNow.client),
        checked: true,
        checkedAt: Date.now(),
        currentVersion: locNow.version,
        currentClient: locNow.client,
        latestVersion: nextVer,
        latestClient: nextCli,
        releaseUrl: safeReleaseUrl(value.releaseUrl),
        notes: String(value.notes || ""),
        error: ""
      };
      updateState = copyUpdate(next);
      writeUpdateSession(ctx, updateState);
      notifyUpdate();
      if (cb) cb(null, copyUpdate(updateState));
    }, "update");
  }

  function load(from, cb) {
    var ses = readSession(from);
    if (ses) current = ses;
    else if (!current) current = normalize(null);
    request(from || $.GetContextPanel(), "get", null, function (err, value) {
      if (err) {
        remoteError = String(err);
        if (cb) cb(err, get(from));
        // The page was unreachable; look for an update again once the connection had time to come up.
        if (err !== "disabled") $.Schedule(RETRY, function () { checkUpdate(from); });
        return;
      }
      remoteLoaded = true;
      remoteError = "";
      if (value) {
        try {
          var parsed = normalize(JSON.parse(value));
          if (!current || parsed.t >= (current.t || 0)) {
            current = parsed;
            writeSession(from, parsed);
            notify();
          }
        } catch (e) {}
      }
      if (cb) cb(null, get(from));
      checkUpdate(from);
    });
  }

  function hold(on) {
    held = !!on;
    idle = cancel(idle);
    if (!held && !pending && !queue.length) closeHtml();
  }

  function onChange(fn) {
    if (typeof fn === "function") listeners.push(fn);
  }

  function onUpdate(fn) {
    if (typeof fn === "function") updateListeners.push(fn);
  }

  function status() {
    return { loaded: remoteLoaded, error: remoteError };
  }

  return {
    get: get,
    set: set,
    reset: reset,
    load: load,
    hold: hold,
    onChange: onChange,
    status: status,
    normalize: normalize,
    checkUpdate: checkUpdate,
    updateInfo: updateInfo,
    onUpdate: onUpdate,
    isNewerUpdate: isNewerUpdate
  };
})();
