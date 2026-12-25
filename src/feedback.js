/* Local, opt-in listening profile. Host: Spicetify desktop. No network requests. */
MW.feedback = (() => {
  "use strict";
  const KEY = "mywave:feedback:v1";
  const MAX_TRACKS = 1000, MAX_ARTISTS = 400, MAX_RECENT = 30;
  const uriOK = x => typeof x === "string" && /^spotify:track:[0-9a-zA-Z]{22}$/.test(x);
  const num = x => Number.isFinite(x) ? x : 0;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, num(n)));
  const score = n => clamp(n, -12, 12);
  const dict = () => Object.create(null);
  const empty = () => ({ tracks: dict(), artists: dict(), recent: [] });
  const artistKey = t => String(t.artistUri || t.artist || "").trim().toLowerCase();
  const safeKey = k => typeof k === "string" && k.length > 0 && k.length <= 180 &&
    !["__proto__", "constructor", "prototype"].includes(k);
  const safe = (f, fallback) => { try { const v = f(); return v ?? fallback; } catch (_) { return fallback; } };
  // Artist URI IDs are case sensitive. Only lowercase the name fallback.
  const artistId = t => /^spotify:artist:[0-9a-zA-Z]{22}$/.test(t.artistUri || "") ? t.artistUri : artistKey({artist:t.artist});
  const api = () => safe(() => globalThis.Spicetify.Platform.LocalStorageAPI, null);
  let profile = empty(), loaded = false, active = false, player = null, session = null;
  let scope = "", bound = [];
  const scopeOf = s => safe(() => String(s.namespace || ""), "");
  const cleanTrack = r => ({
    score: score(r.score), plays: Math.floor(clamp(r.plays,0,1000000)),
    skips: Math.floor(clamp(r.skips,0,1000000)), lastPlayed: clamp(r.lastPlayed,0,Date.now()),
    liked: r.liked === true, banned: r.banned === true,
    vote: r.vote === 1 || r.vote === -1 ? r.vote : r.liked === true ? 1 : 0,
    touched: clamp(r.touched,0,Date.now())
  });
  function prune(map, max, pin) {
    const keys = Object.keys(map);
    if (keys.length <= max) return;
    keys.sort((a,b) => (pin(map[b])-pin(map[a])) ||
      (Math.max(num(map[b].lastPlayed),num(map[b].touched)) - Math.max(num(map[a].lastPlayed),num(map[a].touched))));
    for (const k of keys.slice(max)) delete map[k];
  }
  function trim() {
    prune(profile.tracks,MAX_TRACKS,r => r.banned ? 2 : r.vote ? 1 : 0);
    prune(profile.artists,MAX_ARTISTS,()=>0);
    profile.recent = [...new Set(profile.recent.filter(uriOK))].slice(0,MAX_RECENT);
  }
  function load() {
    const store = api(), namespace = scopeOf(store);
    if (loaded && namespace === scope) return profile;
    session = null; scope = namespace; loaded = true; profile = empty();
    // Prefer user-namespaced storage. If unavailable, use RAM rather than share taste across accounts.
    if (!store) return profile;
    const read = safe(() => store.getItem(KEY), null);
    const data = typeof read === "string" && read.length < 1200000 ? safe(()=>JSON.parse(read),null) : read;
    if (!data || typeof data !== "object" || data.version !== 1) return profile;
    if (data.tracks && typeof data.tracks === "object")
      for (const [k,r] of Object.entries(data.tracks).slice(0,MAX_TRACKS*2))
        if (uriOK(k) && r && typeof r === "object") profile.tracks[k] = cleanTrack(r);
    if (data.artists && typeof data.artists === "object")
      for (const [k,r] of Object.entries(data.artists).slice(0,MAX_ARTISTS*2))
        if (safeKey(k) && r && typeof r === "object") profile.artists[k] = {score:score(r.score),lastPlayed:clamp(r.lastPlayed,0,Date.now())};
    if (Array.isArray(data.recent)) profile.recent = data.recent.slice(0,MAX_RECENT*2);
    trim(); return profile;
  }
  function save() {
    load(); trim(); const store = api();
    if (store) safe(() => store.setItem(KEY,{version:1, ...profile}), null);
  }
  function getTrack(t) {
    return profile.tracks[t.uri] || (profile.tracks[t.uri] = cleanTrack({}));
  }
  function artistDelta(t,d) {
    const k = artistId(t); if (!safeKey(k)) return;
    const row = profile.artists[k] || (profile.artists[k] = {score:0,lastPlayed:0});
    row.score = score(row.score+d); row.lastPlayed = Date.now();
  }
  function touch(t) {
    const row = getTrack(t); row.lastPlayed = row.touched = Date.now();
    profile.recent = [t.uri,...profile.recent.filter(u => u!==t.uri)].slice(0,MAX_RECENT);
    return row;
  }
  function vote(t, kind) {
    if (!t || !uriOK(t.uri) || !["like","dislike","ban"].includes(kind)) return;
    load(); const row = getTrack(t), previous = row.vote;
    const next = kind === "like" ? 1 : kind === "dislike" ? -1 : 0;
    if (next === previous && row.banned === (kind==="ban")) return;
    row.vote = next; row.liked = next === 1; row.banned = kind === "ban";
    row.score = score(row.score + 4*(next-previous)); row.touched = Date.now();
    if (next!==previous) artistDelta(t,1.5*(next-previous));
    save();
  }
  function canonical(item) {
    if (!uriOK(item?.uri)) return null;
    const t = safe(() => MW.sources.normalize(item,"playing"), null);
    if (t && t.uri===item.uri) return t;
    const m=item.metadata || {};
    return {uri:item.uri, name:m.title || item.name || "", artist:m.artist_name || item.artists?.[0]?.name || "",
      artistUri:m.artist_uri || item.artists?.[0]?.uri || "", durationMs: Number(m.duration || item.duration_ms) || 0};
  }
  const nowMono = () => safe(()=>performance.now(),Date.now());
  function finish(changed) {
    const s = session; session = null;
    if (!s || !changed || !s.noted || s.complete || !s.running || s.uncertain || !s.duration) return;
    // A transition is only a weak skip signal. Ignore previews, stops, pauses, seeks, long telemetry gaps.
    if (nowMono()-s.tick <= 6000 && s.heard < Math.min(28000,s.duration*.25) && s.pos < s.duration*.35) {
      const row = touch(s.track); row.skips = Math.min(1000000,row.skips+1);
      row.score = score(row.score-1); artistDelta(s.track,-.3); save();
    }
  }
  function observe() {
    if (!active || !player) return;
    load();
    const item = safe(()=>player.data.item,null);
    const uri = item?.uri;
    // Ads, episodes, device switches and missing state do not signal a skip.
    if (!uriOK(uri)) { finish(false); return; }
    const p = safe(()=>player.getProgress(),NaN);
    if (!Number.isFinite(p) || p < 0) { if (session) session.uncertain=true; return; }
    const playing = safe(()=>player.isPlaying(),false) === true;
    const ts = nowMono();
    if (!session || session.track.uri !== uri) {
      finish(true); const track=canonical(item); if (!track) return;
      session={track, pos:p, tick:ts, duration: Number(safe(()=>player.getDuration(),0)) || track.durationMs || 0,
        running:playing, heard:0, noted:false, complete:false, uncertain:p>3000};
      return;
    }
    const s = session, dt = ts-s.tick, dp = p-s.pos;
    // Credit only progression corroborated by elapsed time; a seek to the end must not earn a full listen.
    if (s.running && playing && dt>=0 && dt<=6000 && dp>=0 && dp<=dt+900) {
      s.heard += Math.min(dp,dt+100);
    } else if (dp < -1000 || dp > Math.max(1500,dt+900) || dt > 6000) s.uncertain=true;
    s.pos=p; s.tick=ts; s.running=playing;
    if (!s.duration) s.duration=Number(safe(()=>player.getDuration(),0)) || 0;
    if (!s.noted && s.heard>=3000) {touch(s.track); s.noted=true; save();}
    if (!s.complete && s.duration>0 && s.heard>=Math.max(5000,s.duration*.80)) {
      const row=touch(s.track); row.plays=Math.min(1000000,row.plays+1); row.score=score(row.score+1.5);
      artistDelta(s.track,.5); s.complete=true; save();
    }
  }
  const handle = () => {safe(observe,null);};
  function start() {
    if (active) return;
    const p=safe(()=>globalThis.Spicetify.Player,null);
    if (!p || typeof p.addEventListener!=="function" || typeof p.removeEventListener!=="function") return;
    load(); player=p; active=true;
    try {
      for (const event of ["songchange","onplaypause","onprogress"]) {p.addEventListener(event,handle); bound.push(event);}
      handle();
    } catch (_) {stop();}
  }
  function stop() {
    active=false;
    for(const event of bound) safe(()=>player.removeEventListener(event,handle),null);
    bound=[]; player=null; session=null;
  }
  function reset() {
    load(); profile=empty(); session=null;
    const store=api();
    if (store && !safe(()=>{store.clearItem(KEY);return true;},false)) save();
    return profile;
  }
  return {load,save,get:load,start,stop,vote,reset};
})();
