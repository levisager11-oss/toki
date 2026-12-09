/* Toki save support v17. Put this in the game's HTML <head>, before the game's own scripts.
   Inside Toki, it keeps a copy of everything the game stores in localStorage, so progress
   survives closing the app (iPhone deletes storage of games shown inside other sites) and
   follows logged-in players to other devices. Outside Toki it does nothing.
   High scores: call toki.score(points) when a round ends (for times: milliseconds).
   toki.score(points, "id") sends it to another of the game's lists instead (ids as set on Toki).
   Achievements: call toki.achievement("id") when the player earns one (ids as set on Toki).
   Stats: call toki.event("name") at moments the developer wants counted (like "level-3" or
   "won"); the game's stats page on Toki shows how many players got there. Letters, digits,
   "_", "-" and "." only, at most 32. Toki counts each once per player and day.
   Multiplayer: call toki.room(code) when the player is in a room others can join with that
   code (toki.room(null) when they leave it), so they can invite their Toki friends.
   toki.onHost(fn): Toki calls fn when the player invites friends before a room is open; open a
   room for them in it (and call toki.room(code) as always), so they don't have to.
   toki.onName(fn): Toki calls fn with the name the player goes by (their Toki name, or one they
   chose in Toki), now if it knows it and again when it changes; use it in rooms instead of asking.
   toki.name has it too (null until Toki said).
   AI: toki.ai(messages, { system, model, json, maxTokens, ai }) asks Toki's AI, as freely as an
   API (nothing to set up on Toki), and gives a Promise of its answer. messages is the player's
   message as text, or the conversation as [{ role: "user" | "assistant", content }], ending with
   the player's. system: who the AI is and what it should know (send the same text every time for
   the same character: Toki caches it). model: one of the models Toki offers (see "My games" on
   Toki); without it, Toki's default. json: true, or a JSON Schema, for an answer the game reads:
   the Promise then gives the parsed JSON instead of text. ai: a name for who talks (e.g.
   "caller"), only so the developer sees the cost per character. Toki's own rules always come first.
   If it can't answer, the Promise fails with an Error whose code is "not_in_toki", "login" (the
   player isn't logged in), "off", "rate_limited" (too many messages this hour), "limit_reached"
   (the game's AI budget is used up), "bad_json" (the answer wasn't JSON; error.text has it),
   "bad_schema" (json isn't a JSON Schema object, or is over 4000 characters),
   "busy" or "error": show the game's own text then.
   toki.onAi(fn): Toki calls fn with "ready", "login" or "off", now and when it changes;
   toki.aiState has it too (null until Toki said).
   Creations: things players make in the game (a level, a castle, a drawing), published on Toki
   for others to open in the game. Turn them on in the game's form on Toki ("creations": true in
   toki.json). Each call gives a Promise:
   toki.share({ name, data, picture, remixOf }) publishes one and gives { id }. name: 1 to 40
   characters. data: the game's own text to rebuild it (at most 100 000 characters). picture: a
   data URL (image/jpeg or image/webp, at most 300 KB; Toki makes it smaller). remixOf: the id it
   was built on, or null.
   toki.creations({ list, after, limit }) gives { items, next }: list "new" (everyone's newest),
   "friends" or "mine"; after: the next of the page before (or null); limit: 1 to 24. Each item is
   { id, name, by, picture, remixOf, at, mine }: by is the maker's Toki name, picture an address,
   at an ISO time, mine whether the player made it.
   toki.creation(id) gives one with its data. toki.unshare(id) takes the player's own down (true).
   toki.report(id) opens Toki's report window over the game (true if the player reported it).
   toki.onCreation(fn): Toki calls fn(id) when the game was opened to show a creation (now if it
   already was); open it with toki.creation(id).
   toki.onShare(fn): Toki calls fn with "ready", "login" or "off", now and when it changes;
   toki.shareState has it too (null until Toki said). Without an account, "new" still works.
   If something can't be done, the Promise fails with an Error whose code is "not_in_toki",
   "login", "off", "too_big", "limit" (too many today, or in this game: take one down), "name"
   (not allowed), "gone" (taken down), "busy" or "error".
   On phones inside Toki, swipes and quick taps in the game don't scroll or zoom the Toki page
   around it (only where the game itself has nothing to scroll). While the game fills the
   screen, Toki's page can't move anyway, so taps are left alone there.
   Playtime: Toki only counts time while someone plays, so this tells it (now and then) that
   there were keys, clicks, touches or a controller in the game. Nothing to call. */
(function () {
  // Games hosted on Toki get this script added for them; a second copy in the game does nothing.
  if (window.__tokiSave) return;
  window.__tokiSave = 1;
  var top = window.parent;
  var inToki = top !== window;
  var origin = location.ancestorOrigins && location.ancestorOrigins[0];
  if (!origin) {
    // Browsers that don't name the page around the game: where the game was opened from. Once
    // the game goes to another of its own pages that is the game itself, so the first answer
    // is kept for the visit; messages to the game's own address would reach nobody.
    var from = "", KEEP = "__toki_from";
    try { from = document.referrer ? new URL(document.referrer).origin : ""; } catch (e) { /* not an address */ }
    if (from && from === location.origin) from = "";
    try {
      if (from) window.sessionStorage.setItem(KEEP, from);
      else from = window.sessionStorage.getItem(KEEP) || "";
    } catch (e) { /* no storage */ }
    origin = from || "*";
  }
  window.toki = window.toki || {};
  window.toki.score = function (n, board) {
    if (!inToki || typeof n !== "number" || !isFinite(n)) return;
    var m = { toki: 1, type: "score", data: n };
    if ((typeof board === "string" || typeof board === "number") && String(board)) m.board = String(board).slice(0, 32);
    top.postMessage(m, origin);
  };
  window.toki.achievement = function (id) {
    if (inToki && (typeof id === "string" || typeof id === "number") && String(id)) top.postMessage({ toki: 1, type: "achievement", data: String(id).slice(0, 32) }, origin);
  };
  window.toki.event = function (name) {
    if (inToki && (typeof name === "string" || typeof name === "number") && String(name)) top.postMessage({ toki: 1, type: "event", data: String(name).slice(0, 32) }, origin);
  };
  window.toki.room = function (code) {
    if (inToki) top.postMessage({ toki: 1, type: "room", data: code == null || code === "" ? null : String(code) }, origin);
  };
  var hostFn = null;
  window.toki.onHost = function (fn) {
    hostFn = typeof fn === "function" ? fn : null;
    if (inToki) top.postMessage({ toki: 1, type: "host", data: !!hostFn }, origin);
  };
  var nameFns = [];
  window.toki.name = null;
  window.toki.onName = function (fn) {
    if (typeof fn !== "function") return;
    nameFns.push(fn);
    if (inToki) top.postMessage({ toki: 1, type: "names", data: true }, origin);
    if (window.toki.name) try { fn(window.toki.name); } catch (err) { /* the game's own error */ }
  };
  var aiFns = [], aiWait = {}, aiNext = 0;
  window.toki.aiState = inToki ? null : "off";
  window.toki.ai = function (messages, opts) {
    return new Promise(function (resolve, reject) {
      var fail = function (code, text) { var err = new Error("toki.ai: " + code); err.code = code; if (text) err.text = text; reject(err); };
      if (!inToki) return fail("not_in_toki");
      opts = opts || {};
      var id = ++aiNext;
      var json = opts.json === true || (!!opts.json && typeof opts.json === "object" && !Array.isArray(opts.json));
      aiWait[id] = { resolve: resolve, fail: fail, json: json };
      try {
        top.postMessage({ toki: 1, type: "ai", id: id, data: {
          messages: messages,
          system: typeof opts.system === "string" ? opts.system : "",
          maxTokens: typeof opts.maxTokens === "number" ? opts.maxTokens : 0,
          ai: typeof opts.ai === "string" ? opts.ai : "",
          model: typeof opts.model === "string" ? opts.model : "",
          json: json ? (opts.json === true ? true : JSON.parse(JSON.stringify(opts.json))) : false
        } }, origin);
      } catch (err) { delete aiWait[id]; return fail("error"); }
      // An older Toki doesn't answer.
      setTimeout(function () { if (aiWait[id]) { delete aiWait[id]; fail("busy"); } }, 90000);
    });
  };
  window.toki.onAi = function (fn) {
    if (typeof fn !== "function") return;
    aiFns.push(fn);
    if (inToki) top.postMessage({ toki: 1, type: "ai-state" }, origin);
    if (window.toki.aiState) try { fn(window.toki.aiState); } catch (err) { /* the game's own error */ }
  };
  // Creations: each call waits for Toki's answer. Toki says right away that it heard the call (an
  // older Toki doesn't), then answers when it's done; a report waits for the player.
  var shareFns = [], openFns = [], madeWait = {}, madeNext = 0, opened = null;
  window.toki.shareState = inToki ? null : "off";
  var ID = /^[A-Za-z0-9]{1,20}$/;
  function made(op, data, bad) {
    return new Promise(function (resolve, reject) {
      var fail = function (code) { var err = new Error("toki." + op + ": " + code); err.code = code; reject(err); };
      if (!inToki) return fail("not_in_toki");
      if (bad) return fail(bad);
      var id = ++madeNext;
      madeWait[id] = { resolve: resolve, fail: fail, op: op, heard: false };
      try {
        top.postMessage({ toki: 1, type: "creations", id: id, op: op, data: data }, origin);
      } catch (err) { delete madeWait[id]; return fail("error"); }
      setTimeout(function () { var w = madeWait[id]; if (w && !w.heard) { delete madeWait[id]; w.fail("busy"); } }, 15000);
    });
  }
  window.toki.share = function (c) {
    c = c || {};
    var name = typeof c.name === "string" ? c.name.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim() : "";
    var pic = typeof c.picture === "string" ? c.picture : "";
    var head = /^data:image\/(jpeg|webp);base64,/.exec(pic);
    var bad = !name || name.length > 40 ? "name"
      : typeof c.data !== "string" || !head ? "error"
      : c.data.length > 100000 || (pic.length - head[0].length) * 3 / 4 > 300 * 1024 ? "too_big" : "";
    return made("share", bad ? null : { name: name, data: c.data, picture: pic, remixOf: typeof c.remixOf === "string" && ID.test(c.remixOf) ? c.remixOf : null }, bad);
  };
  window.toki.creations = function (o) {
    o = o || {};
    var list = o.list == null ? "new" : o.list;
    var limit = typeof o.limit === "number" && isFinite(o.limit) ? Math.max(1, Math.min(24, Math.floor(o.limit))) : 12;
    return made("list", { list: list, after: typeof o.after === "string" ? o.after : null, limit: limit },
      /^(new|friends|mine)$/.test(list) ? "" : "error");
  };
  window.toki.creation = function (id) { return made("get", { id: String(id) }, ID.test(id) ? "" : "gone"); };
  window.toki.unshare = function (id) { return made("unshare", { id: String(id) }, ID.test(id) ? "" : "gone"); };
  window.toki.report = function (id) { return made("report", { id: String(id) }, ID.test(id) ? "" : "gone"); };
  window.toki.onCreation = function (fn) {
    if (typeof fn !== "function") return;
    openFns.push(fn);
    if (inToki) top.postMessage({ toki: 1, type: "creation-open" }, origin);
    if (opened) try { fn(opened); } catch (err) { /* the game's own error */ }
  };
  window.toki.onShare = function (fn) {
    if (typeof fn !== "function") return;
    shareFns.push(fn);
    if (inToki) top.postMessage({ toki: 1, type: "share-state" }, origin);
    if (window.toki.shareState) try { fn(window.toki.shareState); } catch (err) { /* the game's own error */ }
  };
  if (!inToki) return;
  // Playtime only counts while someone plays: say that this game reports input, then that
  // there was some (at most every 20 seconds). A game left open with nobody at it stops counting.
  var seen = 0;
  function active() {
    var t = Date.now();
    if (t - seen < 20000) return;
    seen = t;
    top.postMessage({ toki: 1, type: "active" }, origin);
  }
  top.postMessage({ toki: 1, type: "inputs" }, origin);
  ["keydown", "pointerdown", "pointermove", "touchstart", "wheel"].forEach(function (name) {
    window.addEventListener(name, active, { passive: true, capture: true });
  });
  // Controllers send no events while held: once one is there, look at it every 2 seconds.
  var pads = null;
  window.addEventListener("gamepadconnected", function () {
    active();
    if (pads) return;
    pads = setInterval(function () {
      var list = [];
      try { list = navigator.getGamepads() || []; } catch (e) { /* not allowed here */ }
      for (var i = 0; i < list.length; i++) {
        var pad = list[i];
        if (!pad) continue;
        for (var b = 0; b < pad.buttons.length; b++) if (pad.buttons[b].pressed) return active();
        for (var a = 0; a < pad.axes.length; a++) if (Math.abs(pad.axes[a]) > 0.3) return active();
      }
    }, 2000);
  });
  // Toki says when the game fills the screen (real fullscreen, or filling it on phones).
  var filled = false;
  // Phones (iPhone above all) pass a swipe or a fast double tap in a game up to the Toki page,
  // which then scrolls or zooms away from the game mid-play. Stop that, except where the game
  // itself has something to scroll. Games keep their own touch-action: this one has no weight.
  if ("ontouchstart" in window) {
    var css = document.createElement("style");
    css.textContent = ":where(html){touch-action:manipulation}";
    (document.head || document.documentElement).appendChild(css);
    var scrolls = function (el) {
      for (; el && el.nodeType === 1; el = el.parentNode) {
        var st = getComputedStyle(el);
        if ((/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 1) ||
            (/(auto|scroll)/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 1)) return true;
      }
      var root = document.scrollingElement || document.documentElement;
      var shut = function (n) { return n && /hidden|clip/.test(getComputedStyle(n).overflow); };
      if (shut(document.documentElement) || shut(document.body)) return false;
      return root.scrollHeight > window.innerHeight + 1 || root.scrollWidth > window.innerWidth + 1;
    };
    // iPhones drop the tap when a finger's first tiny movement is stopped. While the game fills
    // the screen the page behind it can't scroll, so one finger is left alone there.
    var free = true;
    document.addEventListener("touchstart", function (e) {
      free = e.touches.length < 2 && scrolls(e.target);
    }, { passive: true, capture: true });
    document.addEventListener("touchmove", function (e) {
      if (((!free && !filled) || e.touches.length > 1) && e.cancelable) e.preventDefault();
    }, { passive: false, capture: true });
    document.addEventListener("gesturestart", function (e) { e.preventDefault(); }, { passive: false });
  }
  window.addEventListener("message", function (e) {
    var m = e.data;
    if (e.source !== top || !m || m.toki !== 1) return;
    if (m.type === "host" && hostFn) {
      try { hostFn(); } catch (err) { /* the game's own error: the player can still open a room by hand */ }
    }
    if (m.type === "fill") filled = m.data === true;
    if (m.type === "ai" && aiWait[m.id]) {
      var w = aiWait[m.id];
      delete aiWait[m.id];
      if (typeof m.text !== "string") w.fail(typeof m.error === "string" ? m.error : "error");
      else if (!w.json) w.resolve(m.text);
      else if (m.hasJson) w.resolve(m.json);
      else w.fail("bad_json", m.text);
    }
    if (m.type === "ai-state" && /^(ready|login|off)$/.test(m.data) && m.data !== window.toki.aiState) {
      window.toki.aiState = m.data;
      for (var j = 0; j < aiFns.length; j++) try { aiFns[j](m.data); } catch (err) { /* the game's own error */ }
    }
    if (m.type === "creations" && madeWait[m.id]) {
      var c = madeWait[m.id];
      if (m.wait) {
        // Toki heard it: now wait for the answer (a report as long as the player takes).
        c.heard = true;
        if (c.op !== "report") setTimeout(function () { if (madeWait[m.id] === c) { delete madeWait[m.id]; c.fail("busy"); } }, 120000);
      } else {
        delete madeWait[m.id];
        if ("result" in m) c.resolve(m.result);
        else c.fail(typeof m.error === "string" ? m.error : "error");
      }
    }
    if (m.type === "share-state" && /^(ready|login|off)$/.test(m.data) && m.data !== window.toki.shareState) {
      window.toki.shareState = m.data;
      for (var s = 0; s < shareFns.length; s++) try { shareFns[s](m.data); } catch (err) { /* the game's own error */ }
    }
    if (m.type === "creation-open" && typeof m.data === "string" && ID.test(m.data) && (m.data !== opened || m.again)) {
      opened = m.data;
      for (var o = 0; o < openFns.length; o++) try { openFns[o](m.data); } catch (err) { /* the game's own error */ }
    }
    if (m.type === "name" && typeof m.data === "string") {
      var n = m.data.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 20);
      if (!n || n === window.toki.name) return;
      window.toki.name = n;
      for (var i = 0; i < nameFns.length; i++) try { nameFns[i](n); } catch (err) { /* the game's own error */ }
    }
  });
  var ls, MARK = "__toki_t";
  try { ls = window.localStorage; ls.getItem(MARK); } catch (e) { return; }
  var P = Storage.prototype, raw = { set: P.setItem, clear: P.clear };
  var ready = false, answered = false, restoring = false, timer = null;

  function send(type, data) { top.postMessage({ toki: 1, type: type, data: data }, origin); }
  function keys() {
    var out = {};
    for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (k !== MARK) out[k] = ls.getItem(k); }
    return out;
  }
  function flush() {
    clearTimeout(timer); timer = null;
    var t = Date.now();
    raw.set.call(ls, MARK, String(t));
    send("store", { keys: keys(), t: t });
  }
  // Games often save while the app is closing: send that right away.
  function later() { if (document.hidden) return flush(); clearTimeout(timer); timer = setTimeout(flush, 400); }

  ["setItem", "removeItem", "clear"].forEach(function (name) {
    var fn = P[name];
    P[name] = function () {
      // Putting Toki's save back: the game may still save its old state before the reload.
      if (this === ls && restoring) return;
      var r = fn.apply(this, arguments);
      if (this === ls && ready) later();
      return r;
    };
  });

  window.addEventListener("message", function (e) {
    var m = e.data;
    if (e.source !== top || !m || m.toki !== 1 || m.type !== "save" || answered) return;
    answered = true;
    var save = m.data, mine = Number(ls.getItem(MARK)) || 0;
    if (save && save.keys && save.t > mine) {
      // Toki has newer progress: put it back and restart the game once.
      raw.clear.call(ls);
      for (var k in save.keys) raw.set.call(ls, k, save.keys[k]);
      raw.set.call(ls, MARK, String(save.t));
      restoring = true;
      location.reload();
      return;
    }
    ready = true;
    var has = false;
    for (var key in keys()) { has = true; break; }
    if (has && (!save || mine > save.t)) later();
  });
  // No answer (an older Toki): after a while, keep the game working as before.
  setTimeout(function () { ready = true; }, 10000);
  window.addEventListener("pagehide", function () { if (timer) flush(); });
  document.addEventListener("visibilitychange", function () { if (document.hidden && timer) flush(); });
  send("hello");
})();
