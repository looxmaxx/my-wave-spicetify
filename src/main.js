// MyWave controller — only active after an explicit start.
MW.app = (() => {
  const KEY = "mywave:settings:v1";
  let discovery = 0.30;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    if (typeof saved.discovery === "number" && Number.isFinite(saved.discovery))
      discovery = Math.max(0, Math.min(1, saved.discovery));
  } catch (_) {}
  let active = false, loading = false, generation = 0, message = "", error = "";
  let upcoming = [], pending = new Map(), lastCurrent = "";
  let busy = null, lastFill = 0, autoTimer = null, startRequested = false, startRequestId = 0, queuePhase = false, feedbackUnavailable = false;
  const settings = () => ({discovery});
  const shownPending = () => Array.from(pending.values()).filter(x=>discovery<.999 || x.strictGeneration===generation).map(x=>x.track);
  function current() { try { return MW.queue.current(); } catch (_) { return null; } }
  function safeFeedbackStop() { try { MW.feedback.stop(); } catch (_) {} }
  function status() {
    const cur = current();
    let profileCount = 0, repeatOne = false; try { repeatOne = Spicetify.Player.getRepeat?.() === 2; } catch (_) {}
    try { profileCount = Object.keys(MW.feedback.get().tracks || {}).length; } catch (_) {}
    const progress = loading && discovery>=.999 && !queuePhase ? MW.sources.strictStatus : null;
    const visibleMessage = startRequested ? "Start requested. Waiting for the current library check. " + (progress || "") : (progress || message);
    try { MW.ui.update({active, loading, message:visibleMessage, error, discovery, current:cur, upcoming:upcoming.slice(0,10), profileCount, repeatOne, startRequested}); } catch (e) { console.warn("[MyWave UI] Update failed"); }
  }
  function notify(text) { try { Spicetify.showNotification(text); } catch (_) {} }
  function getExcluded() {
    const excluded = new Set(MW.queue.excluded() || []);
    const cur = current();
    if(cur) excluded.add(cur.uri);
    for(const uri of pending.keys()) excluded.add(uri);
    return excluded;
  }
  function syncPending() {
    const cur = current();
    if (cur && cur.uri !== lastCurrent) {
      pending.delete(cur.uri); upcoming=upcoming.filter(row=>row.uri!==cur.uri);
      lastCurrent = cur.uri;
    }
    // The queue adapter tracks ownership and handles lagging Spotify queue snapshots.
    if (typeof MW.queue.pending === "function") {
      const owned = MW.queue.pending();
      for (const uri of pending.keys()) if (!owned.has(uri)) pending.delete(uri);
    }
  }
  async function fill(mode) {
    if (busy) return busy;
    const token = generation, cfg = settings();
    lastFill=Date.now(); loading = true; queuePhase=false; error = ""; message = cfg.discovery>=.999?"Checking your saved songs and playlists…":"Finding tracks for your taste…"; status();
    const work = (async () => {
      try {
        const profile = MW.feedback.get();
        const candidates = await MW.sources.collect(profile, cfg);
        if(token !== generation) return false;
        syncPending();
        const ranked = MW.rank(candidates, profile, cfg, getExcluded(), 15);
        if (!ranked.length) {
          upcoming = shownPending();
          message = cfg.discovery >= .999 ? (MW.sources.strictStatus || "No verified new tracks found. Strict discovery will not fall back to saved tracks.") : "No fresh tracks found. Try another playlist or start a Spotify radio.";
          if (mode==="start") active = false;
          return false;
        }
        upcoming = [...shownPending(), ...ranked];
        if (mode==="preview") {
          message = "Recommendations ready. Select Start Wave to add them to Spotify.";
          return true;
        }
        if (!active || token !== generation) return false;
        const needed = mode==="start" ? 5 : Math.max(0, 5-pending.size);
        const add = ranked.slice(0,needed);
        if(!add.length) { message = "Your Wave already has enough upcoming tracks."; return true; }
        queuePhase=true; message="Adding recommendations to the Spotify queue…"; status();
        const n = await (mode==="start" ? MW.queue.start(add) : MW.queue.enqueue(add));
        if(token!==generation) return false;
        const accepted = MW.queue.lastAdded && Array.isArray(MW.queue.lastAdded) ? new Set(MW.queue.lastAdded) : null;
        for (const row of accepted? add.filter(x=>accepted.has(x.uri)) : add.slice(0,Math.max(0,Number(n)||0))) pending.set(row.uri,{track:row,at:Date.now(),strictGeneration:cfg.discovery>=.999?token:null});
        const cur = current();
        if(cur) pending.delete(cur.uri);
        upcoming = [...shownPending(), ...ranked.filter(x=>!pending.has(x.uri)&&x.uri!==cur?.uri)];
        lastFill=Date.now();
        if (!n && mode==="start" && !["full","resumed"].includes(MW.queue.lastStatus)) {
          active=false; message=MW.queue.lastStatus==="quarantined"?"Waiting for Spotify to confirm the previous queue request. Try again later.":"No unqueued recommendations accepted by Spotify. Try Refresh."; return false;
        }
        message = n ? "Wave added "+n+" tracks." : "Your existing Wave queue is ready."; if(feedbackUnavailable) message+=" Taste tracking is currently unavailable.";
        return true;
      } catch (e) {
        if(token!==generation) return false;
        error = queuePhase ? "Spotify could not confirm the queue operation. Check the native Queue, then try Refresh." : "Could not load recommendations. Check your connection and try again.";
        message = "";
        if(mode==="start") active=false;
        console.warn("[MyWave] Recommendation request failed");
        return false;
      } finally {
        if(token===generation) {
          if(!active) safeFeedbackStop();
          loading=false; queuePhase=false; status();
        }
      }
    })();
    busy=work;
    try { return await work; } finally { if(busy===work) busy=null; }
  }
  function auto() {
    if(!active || loading) { status(); return; }
    syncPending(); status();
    if(pending.size<=2 && Date.now()-lastFill>=(discovery>=.999?90000:20000)) void fill("refill");
  }
  async function start() {
    if(active || startRequested) return;
    if(busy) {
      startRequested=true;
      const id=++startRequestId;
      status();
      await Promise.resolve(busy).catch(()=>{});
      if(!startRequested || id!==startRequestId || active) return;
      startRequested=false;
      return start();
    }
    generation++; active=true; message="Starting My Wave…"; error="";
    feedbackUnavailable=false;
    try { MW.feedback.start(); } catch (_) { feedbackUnavailable=true; }
    status();
    const ok = await fill("start");
    if(!ok && !active) safeFeedbackStop();
    if(ok) notify("My Wave started");
  }
  function stop() {
    generation++; startRequested=false; startRequestId++; active=false; loading=false; queuePhase=false;
    safeFeedbackStop(); error="";
    message="Wave stopped. Tracks already added remain in your Spotify queue.";
    status();
  }
  async function refresh() {
    if(loading || busy) return;
    if(discovery>=.999) MW.sources.invalidateStrict?.();
    if(active) await fill("refill"); else await fill("preview");
  }
  async function next() {
    if(!active) { notify("Start My Wave first"); return; }
    try { await MW.queue.next(); } catch (_) { error="Spotify cannot skip this track right now."; status(); }
  }
  function vote(kind) {
    const track=current();
    if(!track) { notify("Play a track first"); return; }
    if(!["like","dislike","ban"].includes(kind)) return;
    MW.feedback.vote(track,kind);
    message=kind==="like"?"More tracks like this.":kind==="ban"?"This track is excluded from future recommendations.":"Fewer tracks like this.";
    status();
  }
  function setDiscovery(value) {
    const n=Number(value); if(!Number.isFinite(n)) return;
    const old = discovery;
    discovery=Math.max(0,Math.min(1,n));
    try { localStorage.setItem(KEY, JSON.stringify({discovery})); } catch (_) {}
    if ((old>=.999)!==(discovery>=.999)) {
      const token=++generation;
      const previous=busy;
      loading=false; upcoming=[]; error="";
      message=discovery>=.999
        ? "Strict discovery enabled. Previously queued Spotify tracks remain; new recommendations exclude verified library tracks."
        : "Discovery preference updated.";
      status();
      Promise.resolve(previous).catch(()=>{}).then(()=>{
        if(token===generation && !busy && active) void fill("refill");
      });
      return;
    }
    status();
  }
  function reset() {
    stop(); MW.feedback.reset(); pending.clear(); upcoming=[];
    message="Local taste profile reset."; status();
  }
  function init() {
    MW.feedback.load();
    MW.ui.mount();
    status();
    Spicetify.Player.addEventListener("songchange", auto);
    autoTimer=setInterval(auto,1000);
  }
  function destroy() {
    stop(); clearInterval(autoTimer);
    try { Spicetify.Player.removeEventListener("songchange",auto); } catch (_) {}
    MW.ui.destroy();
  }
  return {start,stop,refresh,next,vote,setDiscovery,reset,init,destroy, status};
})();
let initializationAttempts = 0;
function initializeMyWave() {
  if (typeof Spicetify === "undefined" || !Spicetify.Player || !Spicetify.Platform) {
    if(++initializationAttempts<120) setTimeout(initializeMyWave,1000);
    else console.warn("[MyWave] Spotify API did not initialize");
    return;
  }
  try {
    if (window.__myWaveCleanup) window.__myWaveCleanup();
    MW.app.init(); window.__myWaveCleanup=()=>MW.app.destroy();
    console.info("[MyWave] Ready");
  } catch (e) { console.warn("[MyWave] Initialization failed"); }
}
initializeMyWave();