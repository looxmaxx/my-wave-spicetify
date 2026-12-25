// My Wave: local, explainable ranking. Inputs are never modified.
// This module works on candidate metadata only; it never obtains or plays audio.
MW.rank = (() => {
  const DAY = 86400000;
  const finite = (v, d = 0) => Number.isFinite(v) ? v : d;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const norm = v => typeof v === "string" ? v.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ") : "";
  const trackUri = x => typeof x === "string" && /^spotify:track:[0-9A-Za-z]{22}$/.test(x);
  const own = (o,k) => o && k && Object.prototype.hasOwnProperty.call(o,k) ? o[k] : undefined;
  const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
  const stamp = v => {
    if (typeof v === "string") { const n = Date.parse(v); return Number.isFinite(n) ? n : 0; }
    return finite(v);
  };
  const sourceKnown = t => /^(liked|saved|library|top|recent|history|current)(?:$|[-_ :])/.test(norm(t.source));
  // Discovery-only mode treats any saved, listened, or user-queued source
  // as known. A recommendation mix has its own explicit, distinct source tag.
  const strictKnownSource = t => {
    const tag=norm(t.source).replace(/[ _:\-]+/g,"-");
    if(tag==="playlist-discovery") return false;
    return sourceKnown(t) || /^(context|queue|queued|playlist|user-playlist|userplaylist|own-playlist|ownplaylist|local-playlist|personal-playlist|collection|recently-played)(?:$|-)/.test(tag);
  };
  const uriOf = item => typeof item === "string" ? item : item && item.uri;
  // FNV-1a seed hash and Mulberry32: reproducible tests and optional seeded sessions.
  // In normal use each batch starts with fresh ambient randomness.
  function seededRandom(seed) {
    let h = 2166136261;
    const str = String(seed);
    for (let i=0; i<str.length; ++i) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return () => {
      h = (h + 0x6D2B79F5) | 0;
      let t = Math.imul(h ^ h >>> 15, 1 | h);
      t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const sourceWeight = Object.freeze({
    liked:10, saved:9, library:9, top:8, current:7, history:6, recent:6,
    queue:5, context:4, artist:3, discovery:2
  });
  const metadataFields=["name","artist","artistUri","album","image","durationMs"];
  const sourcePriority = t => (t.liked ? 20 : 0) + (own(sourceWeight,norm(t.source)) || 0);
  const richness = t => metadataFields.reduce((n,k)=>n+(t[k]?1:0),0);
  const fingerprint = t => JSON.stringify([norm(t.source), Boolean(t.liked), ...metadataFields.map(k=>String(t[k] ?? ""))]);
  function collapse(rows) {
    // Deterministic duplicate resolution: favorite status and info cannot depend
    // on whether an API returned its copy first or last.
    const sorted=rows.slice().sort((a,b)=> sourcePriority(b)-sourcePriority(a)
      || richness(b)-richness(a) || cmp(fingerprint(a),fingerprint(b)));
    const t={...sorted[0],liked:sorted.some(r=>r.liked===true)};
    for (const row of sorted) {
      for (const k of metadataFields) if(!t[k] && row[k]) t[k]=row[k];
    }
    return t;
  }
  function shuffle(xs,random) {
    for (let i=xs.length-1; i>0; --i) {
      const j=Math.floor(random()*(i+1));
      [xs[i],xs[j]]=[xs[j],xs[i]];
    }
    return xs;
  }
  const reasonFor = r => {
    if (r.group === "new") return r.source === "playlist-discovery" ? "New artist from your Spotify mix" : "Discover a new artist";
    if (r.group === "related") return "New track from a familiar artist";
    if (r.disliked) return "Lower-priority library track";
    if (r.liked) return "Favorite from your library";
    if (r.plays > 0 || r.score > 0) return "A track you enjoyed before";
    if (sourceKnown(r.t)) return "From your listening history or library";
    if (r.source === "queue" || r.source === "context") return "Related to your current listening";
    if (r.source.includes("playlist")) return "A find from a playlist";
    return "Matches your taste";
  };
  return function rank(candidates, profile = {}, settings = {}, excludedUris = [], count = 12) {
    if (!Array.isArray(candidates)) return [];
    const limit = clamp(Math.floor(finite(count, 0)), 0, 100);
    if (!limit) return [];
    profile = profile || {}; settings = settings || {};
    const discovery = clamp(finite(settings.discovery, .30), 0, 1);
    const strictDiscovery = discovery >= .999;
    const temperature = clamp(finite(settings.temperature,.95), .35, 3);
    const now = finite(settings.now, Date.now());
    const rng = typeof settings.random === "function" ? settings.random
      : (settings.seed != null ? seededRandom(settings.seed) : Math.random);
    const random = () => clamp(finite(rng(), .5), 0, 1-Number.EPSILON);
    const excluded = new Set();
    // Hard exclusions protect from immediate loops, current/queued collisions,
    // and every recent play in the bounded profile history. Never silently relax.
    for (const xs of [excludedUris,profile.recent]) {
      if (!xs || typeof xs === "string" || typeof xs[Symbol.iterator] !== "function") continue;
      for (const item of xs) { const uri=uriOf(item); if(uri) excluded.add(uri); }
    }
    const groups = new Map(), familiarArtists = new Set(), knownArtistNames = new Set(), strictKnownUris = new Set();
    const artistKey = t => t.artistUri || norm(t.artist) || t.uri;
    for (const t of candidates) {
      if (!t || !trackUri(t.uri)) continue;
      const existing = own(profile.tracks,t.uri), record = existing || {};
      // Remember a known duplicate even if a source also returns it as "new".
      // A local track record is sufficient evidence of prior interaction.
      if (strictDiscovery && (t.known===true || Boolean(t.liked) || existing!==undefined || strictKnownSource(t)))
        strictKnownUris.add(t.uri);
      if (!record.banned && (t.liked || record.liked || finite(record.score)>0 || finite(record.plays)>0 || sourceKnown(t)
        || (strictDiscovery && (t.known===true || strictKnownSource(t))))) {
        familiarArtists.add(artistKey(t));
        if (norm(t.artist)) knownArtistNames.add(norm(t.artist));
      }
      if (record.banned || excluded.has(t.uri)) continue;
      if (!groups.has(t.uri)) groups.set(t.uri,[]);
      groups.get(t.uri).push(t);
    }
    const pool = [];
    // A stable URI order means a seed produces the same result in reverse
    // Liked Songs order, API order, or shuffled source arrival order.
    for (const uri of [...groups.keys()].sort(cmp)) {
      if (strictDiscovery && strictKnownUris.has(uri)) continue;
      const t = collapse(groups.get(uri)), ts = own(profile.tracks,t.uri) || {};
      const key = artistKey(t);
      const as = own(profile.artists,key) || own(profile.artists,norm(t.artist)) || {};
      const score = clamp(finite(ts.score), -30, 30);
      const plays = Math.max(0,finite(ts.plays)), skips = Math.max(0,finite(ts.skips));
      const disliked = ts.vote === -1;
      const liked = !disliked && Boolean(t.liked || ts.liked), source = norm(t.source);
      const knownTrack = disliked || liked || Boolean(t.liked) || sourceKnown(t) || plays > 0 || score !== 0 || skips > 0 || !!stamp(ts.lastPlayed);
      const affinity = clamp(finite(as.score),-24,24);
      const familiarArtist = familiarArtists.has(key) || knownArtistNames.has(norm(t.artist)) || affinity !== 0 || !!stamp(as.lastPlayed)
        || source==="artist";
      // Defence in depth: nothing in this branch may be a known track.
      if (strictDiscovery && knownTrack) continue;
      const group = knownTrack ? "familiar" : familiarArtist ? "related" : "new";
      const age = stamp(ts.lastPlayed) ? Math.max(0,(now - stamp(ts.lastPlayed))/DAY) : Infinity;
      const artistAge = stamp(as.lastPlayed) ? Math.max(0,(now - stamp(as.lastPlayed))/DAY) : Infinity;
      // Enjoyment improves matching; repeated listens or skips reduce the chance
      // of exact replay. Unheard tracks by known artists have the strongest
      // positive prior in the familiar part of the distribution.
      const priority = (disliked ? -1.8 : liked ? .42 : 0) + 1.0*Math.tanh(score/5)
        - .4*Math.min(3,Math.log1p(plays)) - 1.45*Math.tanh(skips/2)
        + .82*Math.tanh(affinity/5) + (group==="related" ? 1.3 : group==="new" ? .25 : -.25)
        - 2.1*Math.exp(-age/4) - .35*Math.exp(-artistAge/.35);
      // Normalize artist identity across a mix of URI-bearing and name-only rows
      // to avoid recommending the same artist under inconsistent metadata keys.
      const diversityKey = norm(t.artist) || key;
      pool.push({t,key:diversityKey,album:norm(t.album),group,score,affinity,plays,liked,disliked,source,priority});
    }
    const target=Math.min(limit,pool.length);
    if(!target) return [];
    // Fixed batch composition when available: 30% new artists by default.
    // Among remaining slots, favor fresh tracks from familiar artists over
    // exact favorites (~70/30). Fall back only when a bucket is too sparse.
    const sizes={new:0,related:0,familiar:0};
    for(const r of pool) sizes[r.group]++;
    // 100% means new SONGS, not exclusively artists never heard before.
    // Keep discovery relevant by blending unfamiliar songs of familiar artists
    // with unfamiliar artists; the strict prefilter makes every slot unknown.
    const newFraction = strictDiscovery ? .45 : discovery;
    const newCount=clamp(Math.round(target*newFraction), Math.max(0,target-sizes.related-sizes.familiar), Math.min(target,sizes.new));
    const nearCount=target-newCount;
    const relatedCount=clamp(Math.round(nearCount*.72),Math.max(0,nearCount-sizes.familiar),Math.min(nearCount,sizes.related));
    // Stratified random placement provides a discovery early in the actual
    // playback queue, rather than accidentally clustering new artists at the
    // end of a 10–12 track batch. First discovery is guaranteed within five.
    const slots=Array(target).fill("");
    for(let i=0;i<newCount;i++) {
      const start=Math.floor(i*target/newCount), end=Math.floor((i+1)*target/newCount);
      const upper = i===0 ? Math.min(end,5) : end;
      slots[start+Math.floor(random()*(upper-start))]="new";
    }
    const nearSlots=shuffle([
      ...Array(relatedCount).fill("related"),
      ...Array(nearCount-relatedCount).fill("familiar")
    ],random);
    for(let i=0,j=0;i<target;i++) if(!slots[i]) slots[i]=nearSlots[j++];
    const result = [], artistCounts = new Map(), albumCounts = new Map(), history = [];
    for (const slot of slots) {
      let eligible=pool.filter(r=>r.group===slot);
      if (!eligible.length) eligible=pool.slice();
      if (!eligible.length) break;
      // Avoid the two most recent artists if another suitable artist is available.
      const balanced=eligible.filter(r=>!history.slice(0,2).includes(r.key));
      if(balanced.length) eligible=balanced;
      else {
        const notLast=eligible.filter(r=>r.key!==history[0]);
        if(notLast.length) eligible=notLast;
      }
      const ratings=eligible.map(r => {
        const repeated=history.indexOf(r.key);
        const sameAlbum=r.album ? albumCounts.get(r.key+"\u0000"+r.album)||0 : 0;
        return r.priority - .8*(artistCounts.get(r.key)||0) - .65*sameAlbum
          - (repeated<0 ? 0 : [2.4,1.35,.55][repeated]);
      });
      const max=ratings.reduce((m,v)=>Math.max(m,v),-Infinity);
      const weights=ratings.map(v=>Math.exp((v-max)/temperature));
      const sum=weights.reduce((a,b)=>a+b,0);
      // A fresh weighted roulette draw per slot, not sorting by library order
      // or by a static score. No replacement: chosen item leaves the pool.
      let roll=random()*sum, selected=eligible.length-1;
      for(let i=0; i<eligible.length; i++) {
        roll-=weights[i];
        if(roll<0) { selected=i; break; }
      }
      const r=eligible[selected], albumKey=r.key+"\u0000"+r.album;
      pool.splice(pool.indexOf(r),1);
      artistCounts.set(r.key,(artistCounts.get(r.key)||0)+1);
      if(r.album) albumCounts.set(albumKey,(albumCounts.get(albumKey)||0)+1);
      history.unshift(r.key); if(history.length>3) history.length=3;
      result.push({...r.t, reason:reasonFor(r)});
    }
    return result;
  };
})();
