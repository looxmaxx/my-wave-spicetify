// Spotify retains control of playback. No audio, ads, network or auth data are accessed.
MW.queue = (() => {
  const limit = 5;
  const settleMs = 15000;
  const hostTimeoutMs = 10000;
  const owned = new Map();
  // An ambiguous host response must not cause an automatic duplicate. Keep each
  // unconfirmed URI out of this session's recommendations until Spotify reports it.
  const quarantine = new Set();
  let last = [], lastStatus = "idle";
  let chain = Promise.resolve();

  function spotify() { return globalThis.Spicetify; }
  function rawUri(item) {
    let t = item;
    for (let i = 0; i < 3 && t; i++) {
      if (typeof t === "string") return t;
      if (typeof t.uri === "string") return t.uri;
      t = t.contextTrack ?? t.track;
    }
    return "";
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
    const candidate = rawUri(data?.item) ? data.item : q?.track ?? q?.current ?? q?.currentTrack ?? null;
    const item = candidate?.contextTrack ?? candidate?.track ?? candidate;
    const uri = rawUri(item);
    const now = Date.now();
    for (const id of quarantine) {
      if (id === uri) quarantine.delete(id);
      else if (ahead.has(id)) {
        owned.set(id, { t: now, seen: true });
        quarantine.delete(id);
      }
    }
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
    return new Set([...s.ahead, ...(s.uri ? [s.uri] : []), ...owned.keys(), ...quarantine]);
  }
  function pending() { snapshot(); return new Set(owned.keys()); }
  function serialized(job) {
    const result = chain.then(job);
    chain = result.catch(() => {});
    return result;
  }
  // Uncancelable host commands may still complete after this deadline: do not
  // retry them. The caller may inspect Spotify's actual state afterwards.
  async function bounded(fn, label) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Spotify did not confirm ${label} in time. Check the player.`)), hostTimeoutMs);
        })
      ]);
    } finally { clearTimeout(timer); }
  }
  function pick(rows, s) {
    const skip = new Set([...s.ahead, s.uri, ...owned.keys(), ...quarantine]);
    const result = [];
    const room = Math.max(0, limit - owned.size);
    for (const t of Array.isArray(rows) ? rows : []) {
      if (result.length >= room) break;
      const id = rawUri(t);
      if (!song(id) || skip.has(id)) continue;
      skip.add(id);
      result.push(id);
    }
    return result;
  }
  function isMusic(s) {
    const m = s.item?.metadata || {};
    const marker = [s.item?.type, s.item?.mediaType, m.media_type].some(v => String(v).toLowerCase() === "ad");
    return song(s.uri) && !marker && m.is_advertisement !== "true" && m.is_advertisement !== true;
  }
  function restrictedSkip(s) {
    const r = s.data?.restrictions;
    return !isMusic(s) || r?.canSkipNext === false || Boolean(r?.disallowSkippingNextReasons?.length);
  }
  function paused(s, P) {
    if (typeof s.data?.isPaused === "boolean") return s.data.isPaused;
    try { return typeof P?.isPlaying === "function" && P.isPlaying() === false; }
    catch { return false; }
  }
  async function resumeIfPaused(s, P) {
    if (!isMusic(s) || !paused(s, P) || s.data?.restrictions?.canResume === false ||
        s.data?.restrictions?.disallowResumingReasons?.length) return false;
    const api = spotify()?.Platform?.PlayerAPI;
    const resume = typeof api?.resume === "function" ? api.resume.bind(api) :
      typeof P?.play === "function" ? P.play.bind(P) : null;
    if (!resume) return false;
    try { await bounded(resume, "resuming playback"); }
    catch (_) { throw new Error("Spotify could not confirm that playback resumed. Check the player."); }
    return true;
  }
  async function observe(ids, ms = 1500) {
    const until = Date.now() + ms;
    do {
      const s = snapshot();
      if (ids.every(id => id === s.uri || s.ahead.has(id))) return true;
      if (Date.now() >= until) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (true);
    return false;
  }
  async function append(ids) {
    if (!ids.length) return [];
    const S = spotify();
    const ctx = ids.map(uri => ({ uri }));
    // Choose before invoking. Retrying after an ambiguous failure could enqueue twice.
    const api = S?.Platform?.PlayerAPI;
    const add = typeof api?.addToQueue === "function" ? api.addToQueue.bind(api) :
      typeof S?.addToQueue === "function" ? S.addToQueue.bind(S) : null;
    if (!add) throw new Error("This Spotify version does not provide a queue API.");
    for (const id of ids) quarantine.add(id);
    try {
      let confirmedByPromise = false;
      await bounded(async () => {
        const res = add(ctx);
        confirmedByPromise = Boolean(res && typeof res.then === "function");
        await res;
      }, "adding tracks");
      if (!confirmedByPromise && !(await observe(ids))) {
        throw new Error("Unconfirmed queue write");
      }
    } catch (_) {
      // May have succeeded in part or may settle later. Read-only reconciliation
      // is safe; never resubmit these URIs after an ambiguous result.
      snapshot();
      throw new Error("Spotify did not confirm the queue addition. Check the queue before trying again.");
    }
    const now = Date.now();
    for (const id of ids) {
      quarantine.delete(id);
      if (!owned.has(id)) owned.set(id, { t: now, seen: false });
    }
    return ids;
  }
  function submit(rows, launch) {
    return serialized(async () => {
      last = []; lastStatus = "idle";
      const s = snapshot(), P = spotify()?.Player;
      if (!P || !s.readable) throw new Error("The Spotify queue is not available yet. Play a track in Spotify and try again.");
      const ids = pick(rows, s);
      if (!ids.length) {
        if (owned.size >= limit) lastStatus = "full";
        else if ((Array.isArray(rows) ? rows : []).some(t => quarantine.has(rawUri(t)))) lastStatus = "quarantined";
        else lastStatus = "no-candidates";
        if (launch && await resumeIfPaused(s, P) && lastStatus !== "full") lastStatus = "resumed";
        return 0;
      }
      if (launch && !s.uri && !s.ahead.size && !owned.size && !quarantine.size) {
        // Idle and empty only. playUri may replace the context; never use it on a live queue.
        if (typeof P.playUri !== "function") throw new Error("Spotify does not support launching a track.");
        const first = ids.shift();
        quarantine.add(first);
        try { await bounded(() => P.playUri(first), "starting playback"); }
        catch (_) { snapshot(); throw new Error("Spotify could not confirm that playback started. Check the player."); }
        last = [first]; lastStatus = "added";
        quarantine.delete(first);
        owned.set(first, { t: Date.now(), seen: false });
      }
      const added = await append(ids);
      last = [...last, ...added];
      if (last.length) lastStatus = "added";
      // Re-read state before resuming rather than using stale paused metadata.
      if (launch && s.uri) await resumeIfPaused(snapshot(), P);
      return last.length;
    });
  }
  function next() {
    return serialized(async () => {
      const s = snapshot(), P = spotify()?.Player;
      if (restrictedSkip(s) || typeof P?.next !== "function") {
        throw new Error("This item cannot be skipped right now in Spotify.");
      }
      try { await bounded(() => P.next(), "skipping to the next track"); }
      catch (_) { throw new Error("Spotify did not confirm the skip. Check the player."); }
    });
  }
  return { current, excluded, pending, get lastAdded() { return last.slice(); },
    get lastStatus() { return lastStatus; },
    enqueue: tracks => submit(tracks, false), start: tracks => submit(tracks, true), next };
})();
