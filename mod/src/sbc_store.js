// Street Brawl Companion settings store for Panorama.
// Keeps settings in two layers:
//   1. Instant session memory on the top-level HUD panel (Attribute "SbcSettingsSession") so every panel
//      stays in sync immediately and works 100% offline.
//   2. Cross-restart persistence via a tiny static GitHub Pages localStorage helper (docs/store.html)
//      opened invisibly in a 2x2 CitadelHTMLPanel (same pattern as CompLock HUD++).
var SbcStore = (function () {
  "use strict";

  var URL = "https://rndaom.github.io/deadlock-street-brawl-companion/store.html";
  var KEY = "settings";
  var SESSION_ATTR = "SbcSettingsSession";
  var TIMEOUT = 8;
  var IDLE = 3;

  var panel = null, ready = false, queue = [], pending = null, nextId = 1;
  var timer = null, loading = null, idle = null, held = false;
  var listeners = [], current = null, remoteLoaded = false, remoteError = "";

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
      showTeamItems: true, tabAbilityGuide: true, apReminder: true, draftAbilityChart: false,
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
      panel.SetURL(URL + "#" + encodeURIComponent(JSON.stringify({ id: pending.id, op: pending.op, key: KEY, value: pending.value })));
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

  function request(parent, op, value, cb) {
    if (!URL) { if (cb) cb("disabled", null); return; }
    queue.push({ id: nextId++, op: op, value: value, cb: cb });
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

  function load(from, cb) {
    var ses = readSession(from);
    if (ses) current = ses;
    else if (!current) current = normalize(null);
    request(from || $.GetContextPanel(), "get", null, function (err, value) {
      if (err) {
        remoteError = String(err);
        if (cb) cb(err, get(from));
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
    normalize: normalize
  };
})();
