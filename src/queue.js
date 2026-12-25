// Spotify retains control of playback. No audio, ads, network or auth data are accessed.
MW.queue = (() => {
  const limit = 5;
  const settleMs = 15000;
  const owned = new Map();
  let last = [];
  let chain = Promise.resolve();

  function spotify() { return globalThis.Spicetify; }
  function rawUri(item) {
    const t = item?.contextTrack ?? item?.track ?? item;
    return typeof t === "string" ? t : t?.uri ?? "";
  }
  function song(uri) { return typeof uri === "string" && /^spotify:track:[0-9A-Za-z]{22}$/.test(uri); }
  function snapshot() {
    const S = spotify();
    const data = S?.Player?.data;
    let q;
    try { q = S?.Queue; } catch { /* Client is starting or has changed shape. */ }
    const lists = [q?.nextTracks, q?.queued, q?.nextUp, data?.nextItems].filter(Array.isArray);
    const ahead = new Set();
    for (const rows of lists) for (const row of rows) {
      const uri = rawUri(row);
      if (uri) ahead.add(uri);
    }
    const item = data?.item?.uri ? data.item : q?.track?.contextTrack ?? q?.track?.track ?? q?.track ?? null;
    const uri = rawUri(item);
    const now = Date.now();
    for (const [id, entry] of owned) {
      if (id === uri) owned.delete(id);
      else if (ahead.has(id)) entry.seen = true;
      else if (entry.seen || now - entry.t > settleMs) owned.delete(id);
    }
    return { item, uri, data, ahead, readable: lists.length > 0 };
  }
  function current() {
    const { item, uri } = snapshot();
    if (!song(uri)) return null;
    return MW.sources?.normalize?.(item, "current") || null;
  }
  function excluded() {
    const s = snapshot();
    return new Set([...s.ahead, ...(s.uri ? [s.uri] : []), ...owned.keys()]);
  }
  function pending() { snapshot(); return new Set(owned.keys()); }
  function serialized(job) {
    const result = chain.then(job);
    chain = result.catch(() => {});
    return result;
  }
  function pick(rows, s) {
    const skip = new Set([...s.ahead, s.uri, ...owned.keys()]);
    const result = [];
    const room = limit - owned.size;
    for (const t of Array.isArray(rows) ? rows : []) {
      if (result.length >= room) break;
      const id = rawUri(t);
      if (!song(id) || skip.has(id)) continue;
      skip.add(id);
      result.push(id);
    }
    return result;
  }
  function restrictedSkip(s) {
    const m = s.item?.metadata || {};
    const marker = [s.item?.type, s.item?.mediaType, m.media_type].some(v => String(v).toLowerCase() === "ad");
    const r = s.data?.restrictions;
    return !song(s.uri) || marker || m.is_advertisement === "true" || m.is_advertisement === true ||
      r?.canSkipNext === false || Boolean(r?.disallowSkippingNextReasons?.length);
  }
  async function append(ids) {
    if (!ids.length) return [];
    const S = spotify();
    const ctx = ids.map(uri => ({ uri }));
    // Select before invoking. Retrying after a failure could enqueue twice.
    const add = typeof S?.addToQueue === "function" ? S.addToQueue.bind(S) :
      typeof S?.Platform?.PlayerAPI?.addToQueue === "function" ?
        S.Platform.PlayerAPI.addToQueue.bind(S.Platform.PlayerAPI) : null;
    if (!add) throw new Error("This Spotify version does not provide a queue API.");
    const res = add(ctx);
    if (res && typeof res.then === "function") {
      await res;
    } else if (!ids.every(id => snapshot().ahead.has(id))) {
      // Some versions expose a wrapper even before its host queue is ready.
      throw new Error("Spotify did not confirm the queue addition. Check the queue before trying again.");
    }
    const now = Date.now();
    for (const id of ids) owned.set(id, { t: now, seen: false });
    return ids;
  }
  function submit(rows, launch) {
    return serialized(async () => {
      last = [];
      const s = snapshot(), P = spotify()?.Player;
      if (!P || !s.readable) throw new Error("The Spotify queue is not available yet. Open Spotify and try again.");
      const ids = pick(rows, s);
      if (!ids.length) return 0;
      if (launch && !s.uri && !s.ahead.size && !owned.size) {
        // Idle and empty only. playUri may replace the context, so never use it on a live queue.
        if (typeof P.playUri !== "function") throw new Error("Spotify does not support launching a track.");
        const first = ids.shift();
        await P.playUri(first);
        last = [first];
        // Remember immediate start until the client publishes its new current item.
        owned.set(first, { t: Date.now(), seen: false });
      }
      const added = await append(ids);
      last = [...last, ...added];
      // Paused track is kept in position. Do not attempt to resume a restricted item.
      if (launch && s.uri && s.data?.isPaused === true && s.data?.restrictions?.canResume !== false &&
          !s.data?.restrictions?.disallowResumingReasons?.length && typeof P.play === "function") {
        await P.play();
      }
      return last.length;
    });
  }
  function next() {
    return serialized(async () => {
      const s = snapshot(), P = spotify()?.Player;
      if (restrictedSkip(s) || typeof P?.next !== "function") {
        throw new Error("This item cannot be skipped right now in Spotify.");
      }
      await P.next();
    });
  }
  return { current, excluded, pending, get lastAdded() { return last.slice(); },
    enqueue: tracks => submit(tracks, false), start: tracks => submit(tracks, true), next };
})();
