/**
 * tileBridge injects the Vitality bridge into every sealed tile at mount.
 *
 * A tile is a sandboxed srcDoc iframe: opaque origin, no network, and no
 * localStorage (it throws). The ONLY way a tile persists is by calling
 * window.Vitality.save/load, which this shim defines by postMessaging the host
 * (useTileHost) and matching each reply by id. Tiles stay pure feature code;
 * the bridge lives and upgrades here in one place.
 */

const SHIM = `<script>
(function () {
  var pending = {}, seq = 0;
  var spotifyConnectedHandlers = [];
  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || m.source !== 'vitality-host') return;
    // Unsolicited host->tile push (not a reply to any pending call): fires once
    // an OAuth popup the host opened on our behalf has closed, so the tile can
    // re-check connection status. Handled before the pending-id lookup below
    // since it carries no id.
    if (m.type === 'spotify:connected') {
      spotifyConnectedHandlers.forEach(function (fn) { try { fn(); } catch (err) {} });
      return;
    }
    var p = pending[m.id];
    if (!p) return;
    delete pending[m.id];
    if (m.type === 'load:result') p.resolve(m.data);
    else if (m.type === 'save:ok') p.resolve(true);
    else if (m.type === 'save:error') p.reject(new Error(m.reason || 'save_failed'));
    else if (m.type === 'tiktok:result') p.resolve(m.count);
    else if (m.type === 'tiktok:error') p.reject(new Error(m.reason || 'tiktok_failed'));
    else if (m.type === 'read:result') p.resolve(m.data);
    else if (m.type === 'read:error') p.reject(new Error(m.reason || 'read_failed'));
    else if (m.type === 'write:ok') p.resolve(true);
    else if (m.type === 'write:error') p.reject(new Error(m.reason || 'write_failed'));
    else if (m.type === 'youtube:result') p.resolve(m.count);
    else if (m.type === 'youtube:error') p.reject(new Error(m.reason || 'youtube_failed'));
    else if (m.type === 'stock:result') p.resolve(m.price);
    else if (m.type === 'stock:error') p.reject(new Error(m.reason || 'stock_failed'));
    else if (m.type === 'spotify:result') p.resolve(m.data);
    else if (m.type === 'spotify:error') p.reject(new Error(m.reason || 'spotify_failed'));
    else if (m.type === 'mentor:result') p.resolve(m.data);
    else if (m.type === 'mentor:error') p.reject(new Error(m.reason || 'mentor_failed'));
    else if (m.type === 'meal:result') p.resolve(m.data);
    else if (m.type === 'meal:error') p.reject(new Error(m.reason || 'meal_failed'));
  });
  function call(type, extra) {
    return new Promise(function (resolve, reject) {
      var id = 'v' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      var msg = { source: 'vitality-tile', type: type, id: id };
      if (extra) for (var k in extra) msg[k] = extra[k];
      parent.postMessage(msg, '*');
      // backstop: never let a tile hang if a reply is somehow lost. A meal
      // photo analysis (vision model + database lookups) legitimately takes
      // longer than every other call, so it gets its own, longer window.
      setTimeout(function () {
        if (!pending[id]) return;
        delete pending[id];
        if (type === 'load') resolve([]);
        else if (type === 'read') resolve(null);
        else reject(new Error('vitality_timeout'));
      }, type === 'meal' ? 75000 : 8000);
    });
  }
  function callWrite(slot, key, value) {
    return new Promise(function (resolve, reject) {
      var id = 'v' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ source: 'vitality-tile', type: 'write', id: id, slot: slot, key: key, value: value }, '*');
      setTimeout(function () {
        if (!pending[id]) return;
        delete pending[id];
        reject(new Error('vitality_timeout'));
      }, 8000);
    });
  }
  window.Vitality = {
    save: function (data) { return call('save', { data: data }); },
    load: function () { return call('load', {}); },
    tiktok: function (handle) { return call('tiktok', { handle: handle }); },
    youtube: function (handle) { return call('youtube', { handle: handle }); },
    stock: function (symbol) { return call('stock', { symbol: symbol }); },
    read: function (slot) { return call('read', { slot: slot }); },
    write: function (slot, key, value) { return callWrite(slot, key, value); },
    // Gobind's live chat, proxied the same way as youtube/stock — a sealed
    // tile has no network, so the host makes the actual call to
    // /api/mentor/chat and hands back { reply, mood }.
    mentor: function (message, context, history, goalTitle) {
      return call('mentor', { message: message, context: context, history: history, goalTitle: goalTitle });
    },
    // Meal photo analysis (Fuel's Macros tab), proxied to /api/analyze —
    // payload is { image: {data, mediaType}, labelImage?, note?, transcript? }
    // and resolves to a MealAnalysis (lib/nutrition/types.ts).
    analyzeMeal: function (payload) { return call('meal', { payload: payload }); },
        report: function (stream) {
      parent.postMessage({ source: 'vitality-tile', type: 'report', stream: stream }, '*');
    },
    // One consolidated method for every Spotify action, mirroring youtube/stock's
    // proxy shape but avoiding a bespoke bridge method per action (play, pause,
    // next, previous, volume, shuffle, repeat, devices, transfer, status,
    // disconnect). 'connect' is special: it opens a real OAuth popup the host
    // manages, which can take as long as the user takes on Spotify's login
    // screen, so it's one-way (no pending promise, no 8s timeout) rather than a
    // call() that could time out mid-login. Completion arrives later via
    // onSpotifyConnected.
    spotify: function (action, extra) {
      if (action === 'connect') {
        parent.postMessage({ source: 'vitality-tile', type: 'spotify', action: 'connect' }, '*');
        return;
      }
      var msg = { action: action };
      if (extra) for (var k in extra) msg[k] = extra[k];
      return call('spotify', msg);
    },
    onSpotifyConnected: function (fn) { spotifyConnectedHandlers.push(fn); }
  };
})();
</script>`

/** Prepend the bridge shim so window.Vitality exists inside the sealed tile. */
export function withBridge(html: string): string {
  if (html.includes('<head>')) return html.replace('<head>', '<head>' + SHIM)
  if (html.includes('<body>')) return html.replace('<body>', '<body>' + SHIM)
  return SHIM + html
}
