/* My Wave - local personal recommendations for Spicetify */
(()=>{
"use strict";
const MW={};
// Источники только метаданных Spotify. Не скачиваем аудио, не читаем токены.
MW.sources = (() => {
  const TRACK = /^spotify:track:[A-Za-z0-9]{22}$/;
  const ARTIST = /^spotify:artist:[A-Za-z0-9]{22}$/;
  const PLAYLIST = /^spotify:playlist:[A-Za-z0-9]{22}$/;
  const ORIGIN = "https://api.spotify.com/v1";
  const MINUTE = 60000;
  const mem = new Map(), jobs = new Map(), discoveries = new Map();
  let cooldownUntil = 0, seedRound=0, nextRotation=0, scope=null, generation=0;
  let strictCache=null, strictJob=null, strictStatus=null, strictRevision=0, strictRetry=0;
  const arr = a => Array.isArray(a) ? a : [];
  const txt = (...v) => {
    const s = v.find(x => typeof x === "string" && x.trim());
    return s ? s.trim().slice(0, 260) : "";
  };
  const artistName = a => txt(a?.name, a?.profile?.name, a);
  const asArtist = a => ARTIST.test(a) ? a : "";
  const unpack = raw=> {
    const b=raw?.contextTrack || raw?.track || raw?.item || raw || {};
    return b.data && typeof b.data==="object" ? b.data : b;
  };
  function normalize(raw, source = "unknown") {
    if (!raw || typeof raw !== "object") return null;
    const t=unpack(raw), m=t.metadata || {};
    const uri = txt(t.uri, t._uri, raw.uri);
    if (!TRACK.test(uri) || t.isPlayable === false || t.is_playable === false ||
        t.playability?.playable === false || m.is_playable === "false" ||
        m["collection.is_banned"] === "true" || m.is_advertisement === "true" || t.is_local || t.isLocal || t.restrictions?.reason) return null;
    const aa = arr(t.artists?.items ?? t.artists).map(a=>a?.data ?? a);
    const name = txt(t.name, m.title, t.title);
    if (!name) return null;
    let image = txt(t.image,t.image?.url,t.images?.[0]?.url,t.album?.images?.[0]?.url,
      t.albumOfTrack?.coverArt?.sources?.[0]?.url,t.album?.images?.[0],m.image_url,m.image_xlarge_url);
    if(/^spotify:image:[a-fA-F0-9]{40}$/.test(image)) image="https://i.scdn.co/image/"+image.split(":")[2];
    // Допускаем только стандартные адреса обложек Spotify.
    const art = /^https:\/\/(?:i\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com)\//i.test(image) ? image : "";
    return {uri, name, artist:txt(artistName(aa[0]),artistName(t.artist),m.artist_name),
      artistUri:asArtist(txt(aa[0]?.uri,aa[0]?._uri,t.artistUri,t.artist?.uri,m.artist_uri)),
      album:txt(t.album?.name,t.albumOfTrack?.name,t.album,m.album_title), image:art,
      durationMs:Math.max(0, Number(t.durationMs ?? t.duration_ms ?? t.duration?.milliseconds ??
        t.duration?.totalMilliseconds ?? (typeof t.duration === "number" ? t.duration : undefined)
        ?? m.duration) || 0),
      source, liked:source === "liked" || t.liked === true || m.is_hearted === "true" || m["collection.in_collection"] === "true"};
  }
  function live(S) {
    let q = {}, p = {};
    try { q = S.Queue || {}; } catch {}
    try { p = S.Player?.data || {}; } catch {}
    return {current:p.item || q.track, next:arr(q.nextTracks ?? p.nextItems).slice(0,60), prev:arr(q.prevTracks ?? p.previousItems).slice(-45),
      context:txt(p.context?.uri, p.context_uri, p.contextUri)};
  }
  function scopeOf(S) {
    try { return S.Platform?.LocalStorageAPI?.namespace || ""; } catch { return ""; }
  }
  function selectScope(S) {
    const current=scopeOf(S);
    if(current===scope) return;
    scope=current; generation++; mem.clear(); jobs.clear(); discoveries.clear();
    cooldownUntil=seedRound=nextRotation=0;
    invalidateStrict();
  }
  // Кэш только в RAM. Не повторяем автоматически запрос после ошибки / таймаута.
  function cached(key, ttl, task, api=false) {
    const now=Date.now(), old=mem.get(key), gen=generation;
    if (old && now < old.until) return Promise.resolve(old.value);
    if (jobs.has(key)) return jobs.get(key);
    if (api && now < cooldownUntil) return Promise.resolve(null);
    let timer;
    const p=Promise.race([
      Promise.resolve().then(task),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("timeout")),2800);})
    ]).then(value => {
      if (value?.error) throw value.error;
      if(gen===generation) mem.set(key,{until:Date.now()+ttl,value}); return value;
    }).catch(e => {
      const status=Number(e?.status ?? e?.response?.status ?? e?.code);
      let wait=MINUTE;
      if (status===401 || status===403 || status===404) wait=15*MINUTE;
      if (status===429 || /\b429\b/.test(String(e?.message || ""))) {
        const retry=Number(e?.response?.headers?.get?.("Retry-After") ?? e?.headers?.["retry-after"]);
        wait=Math.max(5*MINUTE, Number.isFinite(retry) ? retry*1000 : 0);
        if (api && gen===generation) cooldownUntil=Date.now()+wait;
      }
      if(gen===generation) mem.set(key,{until:Date.now()+wait,value:null}); return null;
    }).finally(()=>{clearTimeout(timer);
      if(gen===generation && jobs.get(key)===p)jobs.delete(key);
      while(mem.size>100) mem.delete(mem.keys().next().value);});
    jobs.set(key,p);return p;
  }
  const knownTags = new Set(["liked","top","current","history"]);
  const freshTags = new Set(["artist","discovery","playlist-discovery"]);
  const priority={liked:8,top:7,current:6,history:5,queue:4,context:4,"playlist-discovery":3,artist:2,discovery:1};
  // Идентифицируем доступные персональные миксы из дерева библиотеки клиента.
  // Отбрасываем все прочие названия, информацию о владельцах и прочие данные записи.
  function personalizedLists(root) {
    const result=new Map(), stack=[...arr(root?.items ?? root)].slice(0,400).reverse();
    let inspected=0;
    while(stack.length && inspected++<400){
      const row=stack.pop();
      if(row?.type==="folder"){
        stack.push(...arr(row.items).slice(0,100).reverse());continue;
      }
      const p=row?.playlist || row?.data || row || {};
      const uri=txt(p.uri,row?.uri);
      if(!PLAYLIST.test(uri) || p.canPlay===false || p.isPlayable===false)continue;
      const name=txt(p.name,p.title,row?.name);
      const owner=p.owner || row?.owner;
      const spotifyOwner=owner?.uri==="spotify:user:spotify" || owner?.id==="spotify" || owner?.username==="spotify";
      if(!spotifyOwner && !p.madeFor && !p.isMadeForYou && !p.isPersonalized)continue;
      const strong=/discover weekly|release radar|daylist|on repeat|repeat rewind|mix of the week|открытия недели|радар новинок|на репите|повтор|микс недели/i.test(name);
      const mix=/daily mix|ежедневн[а-яё]*\s+микс|микс дня|микс\s?\d+|mix\s?\d+|mix(es)?\s+for you|микс для тебя|микс десятилетия|микс жанра|mix$/i.test(name);
      if (strong || mix || p.madeFor || p.isMadeForYou || p.isPersonalized)
        result.set(uri,{uri,priority:strong?2:mix?1:0});
    }
    return [...result.values()].sort((a,b)=>b.priority-a.priority).slice(0,24);
  }
  function artistIds(r) {
    return arr(r?.relatedContent?.relatedArtists?.items ?? r?.relatedArtists?.items ?? r?.items)
      .map(a=>asArtist(txt(a?.uri,a?.data?.uri,a?.artist?.uri,a?.data?._uri)))
      .filter(Boolean).slice(0,12);
  }

  // Strict mode: check every accessible saved track and every playlist in the
  // complete native library tree. Never silently treat a failed scan as empty.
  const WRONG_URI=/^spotify:(?:episode|show|chapter|audiobook|local|ad|video|clip|artist|album|collection):/;
  const playlistURI=u=>{
    const m=typeof u==="string" && u.match(/^spotify:(?:user:[^:]+:)?playlist:([A-Za-z0-9]{22})$/);
    return m ? "spotify:playlist:"+m[1] : "";
  };
  const fingerprint=t=>{
    const norm=s=>typeof s==="string"?s.normalize("NFKC").toLowerCase().trim().replace(/\s+/g," "):"";
    const n=norm(t?.name), a=norm(t?.artist);
    return n && a ? a+"\u0000"+n : "";
  };
  function markKnown(raw,uriSet,keySet,verify=false) {
    const t=unpack(raw);
    let valid=false, other=false;
    const add=u=>{
      if(typeof u!=="string")return;
      if(TRACK.test(u)){uriSet.add(u);valid=true;}
      else if(WRONG_URI.test(u))other=true;
    };
    add(t.uri);add(t._uri);add(raw?.uri);add(raw?.track?.uri);
    add(t.linked_from?.uri);add(t.linkedFrom?.uri);
    if((t.type==="track" || raw?.track===t) && /^[A-Za-z0-9]{22}$/.test(t.id || ""))add("spotify:track:"+t.id);
    // Membership has to include unavailable tracks too. Normalize a copy only to
    // obtain a title/artist fingerprint without using playability as a filter.
    if(valid && keySet){
      const aa=arr(t.artists?.items ?? t.artists).map(a=>a?.data ?? a);
      const key=fingerprint({name:txt(t.name,t.metadata?.title,t.title),
        artist:txt(artistName(aa[0]),artistName(t.artist),t.metadata?.artist_name)});
      if(key)keySet.add(key);
    }
    return valid || other || t.isLocal===true || t.is_local===true || !verify;
  }
  const PAGE=200, REST_PAGE=50, MAX_PAGES=350, MAX_ROWS=70000, MAX_PLAYLISTS=200, STRICT_MS=45000;
  const totalOf=r=>{
    const ns=[r?.total,r?.totalLength,r?.totalCount,r?.unfilteredTotalLength]
      .filter(n=>Number.isInteger(n)&&n>=0);
    return ns.length?Math.max(...ns):null;
  };
  const containerOf=r=>Array.isArray(r)?{items:r}:Array.isArray(r?.items)?r:
    Array.isArray(r?.tracks?.items)?r.tracks:Array.isArray(r?.data?.items)?r.data:null;
  function invalidateStrict(){
    strictRevision++;strictCache=null;strictJob=null;strictStatus=null;strictRetry=0;
  }
  async function strictIndex(S,gen,rev) {
    const uriSet=new Set(), keySet=new Set(), playlists=new Set();
    let requests=0, rows=0, folderRows=0;
    let failure="";
    const progress=s=>{if(gen===generation && rev===strictRevision)strictStatus=s;};
    const deadline=Date.now()+60000;
    const check=()=>{
      if(failure)throw new Error(failure);
      if(gen!==generation || rev!==strictRevision || scopeOf(S)!==scope)
        throw new Error("Library changed during the scan. Please try again.");
      if(Date.now()>deadline || requests>=MAX_PAGES || rows>MAX_ROWS)
        throw new Error("The library is too large for the safe scan limit. Strict discovery is paused.");
    };
    const request=async(fn,label)=>{
      check();requests++;
      let timer;
      try{
        const value=await Promise.race([Promise.resolve().then(fn),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("timeout")),6000);})]);
        if(value?.error || value?.errors?.length || !value)throw new Error("invalid");
        return value;
      }catch(e){
        if(Number(e?.status ?? e?.response?.status ?? e?.code)===429 && gen===generation)
          strictRetry=Math.max(strictRetry,Date.now()+5*MINUTE);
        throw new Error("Could not completely read "+label+" from Spotify. Strict discovery is paused.");
      }finally{clearTimeout(timer);}
    };
    const pageKey=page=>page.map(x=>txt(x?.uid,x?.rowId,unpack(x).uri,x?.uri,x?.type)).join("|");
    async function pages(fetch,label,visit,{limit=PAGE,wholeRoot=false,evidence={}}={}){
      let offset=0, expected=null;
      const seen=new Set();
      while(true){
        const r=await request(()=>fetch(offset,limit),label), c=containerOf(r);
        if(!c)throw new Error("Spotify returned an incomplete "+label+" response.");
        const page=c.items, total=totalOf(c);
        if(total!==null){
          if(expected!==null && expected!==total)throw new Error("The "+label+" changed during the scan. Please try again.");
          expected=total;evidence.total=total;
        }
        evidence.rows=offset+page.length;
        if(page.length){
          const key=pageKey(page);
          if(seen.has(key))throw new Error("Spotify repeated a "+label+" page. Strict discovery is paused.");
          seen.add(key);
        }
        rows+=page.length;
        if(rows>MAX_ROWS)throw new Error("The library is too large for the safe scan limit. Strict discovery is paused.");
        for(const row of page)visit(row);
        offset+=page.length;
        if(expected!==null && offset>expected)throw new Error("Spotify returned conflicting "+label+" totals.");
        if(expected!==null && offset===expected){
          if(c.next || c.hasMore===true)throw new Error("Spotify marked the "+label+" as incomplete.");
          return r;
        }
        if("next" in c && c.next===null && expected===null && c.hasMore!==true)return r;
        if(c.hasMore===false && expected===null && !c.next)return r;
        // RootlistAPI.getContents returns an unfiltered, full nested tree on the
        // installed client. A paginated root response is handled by the path above.
        if(wholeRoot && expected===null && !c.next && c.hasMore!==true && c.hasNext!==true)return r;
        if(!page.length){
          if(expected!==null || c.next || c.hasMore===true)throw new Error("Spotify returned an incomplete "+label+" page.");
          return r;
        }
        check();
      }
    }
    const P=S.Platform || {};
    const rest=typeof S.CosmosAsync?.get==="function" ? url=>S.CosmosAsync.get(ORIGIN+url) : null;
    const indexRow=row=>{
      if(!markKnown(row,uriSet,keySet,true))throw new Error("A library item has no verifiable track identity. Strict discovery is paused.");
    };
    const collectRoot=row=>{
      folderRows++;
      if(folderRows>MAX_ROWS)throw new Error("The library is too large for the safe scan limit.");
      if(!row || typeof row!=="object")throw new Error("Spotify returned an incomplete playlist tree.");
      const p=row.playlist || row.data || row;
      const isFolder=row.type==="folder" || p.type==="folder" || /^spotify:folder:/.test(p.uri || "") || Array.isArray(p.items);
      if(isFolder){
        const children=p.items;
        if(!Array.isArray(children) || p.next || p.hasMore===true || p.hasNext===true ||
          (totalOf(p)!==null && totalOf(p)>children.length))
          throw new Error("A playlist folder is incomplete. Strict discovery is paused.");
        for(const x of children)collectRoot(x);
        return;
      }
      const uri=playlistURI(p.uri || row.uri);
      if(uri){
        playlists.add(uri);
        if(playlists.size>MAX_PLAYLISTS)throw new Error("There are too many playlists for the safe scan limit.");
      }else if(!/^spotify:(?:collection|album|show|artist|episode):/.test(p.uri || "")){
        throw new Error("A playlist could not be resolved. Strict discovery is paused.");
      }
    };
    if(typeof P.RootlistAPI?.getContents!=="function")
      throw new Error("Spotify does not expose the complete local playlist tree. Strict discovery is paused.");
    // Independent documented Web API fallback for a native response with missing
    // identities or unavailable data. Never accept a smaller/partial replacement.
    async function verifyRows(native,documented,label) {
      let nativeIssue=null;
      const observed={};
      if(native){
        try { await pages(native,label,indexRow,{evidence:observed});return; }
        catch(e){nativeIssue=e;}
      }
      if(!documented || Date.now()<strictRetry)throw nativeIssue || new Error("Spotify does not expose "+label+". Strict discovery is paused.");
      const alternative={};
      try {
        await pages(documented,label,indexRow,{limit:REST_PAGE,evidence:alternative});
        if(alternative.total===undefined || alternative.total!==alternative.rows)
          throw new Error("The documented response does not establish a complete total.");
        if(observed.total!==undefined && alternative.total!==observed.total)
          throw new Error("The native and documented playlist totals do not match.");
        if((alternative.rows||0)<(observed.rows||0))
          throw new Error("The documented response was smaller than the native response.");
      } catch(e){
        throw new Error("Could not verify every item in "+label+" using Spotify. Strict discovery is paused.");
      }
    }
    progress("Checking your complete playlist tree…");
    // Use the tree operation first because the Web API can omit Spotify-owned or
    // unavailable playlists that the desktop client still lists.
    const root=await pages((offset,limit)=>P.RootlistAPI.getContents({offset,limit}),"playlist tree",collectRoot,{wholeRoot:true});
    if(Number.isInteger(root?.totalItemCount) && root.totalItemCount>folderRows)
      throw new Error("Spotify returned an incomplete playlist tree. Strict discovery is paused.");
    progress("Checking all Liked Songs…");
    await verifyRows(
      typeof P.LibraryAPI?.getTracks==="function" ? (offset,limit)=>P.LibraryAPI.getTracks({offset,limit}) : null,
      rest ? (offset,limit)=>rest("/me/tracks?offset="+offset+"&limit="+limit) : null,
      "Liked Songs");
    const lists=[...playlists];let i=0,finished=0;
    progress("Checking playlists: 0/"+lists.length+"…");
    const worker=async()=>{
      while(i<lists.length && !failure){
        const uri=lists[i++];
        try{
          await verifyRows(
            typeof P.PlaylistAPI?.getContents==="function" ? (offset,limit)=>P.PlaylistAPI.getContents(uri,{offset,limit}) : null,
            rest ? (offset,limit)=>rest("/playlists/"+uri.split(":")[2]+"/items?offset="+offset+"&limit="+limit) : null,
            "playlist "+(i)+" of "+lists.length);
          finished++;
          if(!failure)progress("Checking playlists: "+finished+"/"+lists.length+"…");
        }catch(e){failure=String(e?.message || "A playlist could not be read completely.");}
      }
    };
    await Promise.all(Array.from({length:Math.min(3,lists.length)},()=>worker()));
    check();
    return {uris:uriSet,keys:keySet,playlists:lists,until:Date.now()+STRICT_MS};
  }
  async function ensureStrict(S,gen) {
    if(strictCache && Date.now()<strictCache.until){strictStatus=null;return strictCache;}
    if(strictJob)return strictJob;
    if(Date.now()<strictRetry && strictStatus)return null;
    const rev=strictRevision;
    strictStatus="Checking all saved songs and playlists…";
    const task=strictIndex(S,gen,rev).then(result=>{
      if(gen!==generation || rev!==strictRevision || scopeOf(S)!==scope)return null;
      strictCache=result;strictStatus=null;strictRetry=0;return result;
    }).catch(e=>{
      if(gen===generation && rev===strictRevision){
        strictCache=null;strictStatus=String(e?.message || "The library could not be verified. Strict discovery is paused.");
        strictRetry=Math.max(strictRetry,Date.now()+15000);
      }
      return null;
    }).finally(()=>{if(strictJob===task)strictJob=null;});
    strictJob=task;return task;
  }
  async function collect(profile={}, settings={}) {
    const S=globalThis.Spicetify;
    if (!S) return [];
    selectScope(S);
    const gen=generation;
    if(Date.now()>=nextRotation){seedRound++;nextRotation=Date.now()+75000;}
    const round=Math.max(0,seedRound-1);
    const explore=Math.max(0, Math.min(1,Number(settings.discovery ?? .35)||0));
    const strictMode=explore>=.999;
    if(!strictMode && (strictCache || strictJob || strictStatus))invalidateStrict();
    const strictRev=strictRevision;
    const membership=strictMode ? await ensureStrict(S,gen) : null;
    if(strictMode && !membership)return [];
    const excluded=new Set(membership?.uris ?? []), excludedKeys=new Set(membership?.keys ?? []);
    if(strictMode){for(const u of Object.keys(profile?.tracks || {}))if(TRACK.test(u))excluded.add(u);for(const u of arr(profile?.recent))if(TRACK.test(u))excluded.add(u);}
    const map=new Map(), guests=new Map(), known=new Set(), genres=[];
    const add=(raw,source)=>{
      if(strictMode && (knownTags.has(source)||source==="queue"||source==="context"))markKnown(raw,excluded,excludedKeys);
      const t=normalize(raw,source);
      if (!t) return;
      if(strictMode && t.liked)markKnown(raw,excluded,excludedKeys);
      if (knownTags.has(source)) {
        if(t.artist) known.add(t.artist.toLowerCase());
        const a=unpack(raw);
        for(const b of arr(a?.artists?.items ?? a?.artists).slice(1,4)){
          const n=artistName(b?.data ?? b);if(n) guests.set(n.toLowerCase(), n);
        }
      }
      const old=map.get(t.uri);
      if (!old || (priority[source]||0)>(priority[old.source]||0))
        map.set(t.uri,{...t, liked:t.liked || !!old?.liked,artist:t.artist || old?.artist || "",
          artistUri:t.artistUri || old?.artistUri || "",image:t.image || old?.image || ""});
      else if(t.liked) old.liked=true;
    };
    const consume=(v,key,src,limit=80) => arr(v?.[key] ?? v).slice(0,limit).forEach(t=>add(t,src));
    const l=live(S);
    add(l.current,"current"); consume(l.prev,null,"history");consume(l.next,null,"queue");
    let requestCount=0;
    const budget=14;
    const get=(path,ttl=10*MINUTE)=>{
      if (typeof S.CosmosAsync?.get!=="function") return Promise.resolve(null);
      return cached(path,ttl,()=>requestCount++<budget ? S.CosmosAsync.get(ORIGIN+path) : Promise.reject(new Error("budget")),true);
    };
    const nativeLiked=typeof S.Platform?.LibraryAPI?.getTracks==="function"
      ? cached("nativeLiked",5*MINUTE,()=>S.Platform.LibraryAPI.getTracks({offset:0,limit:80}))
      : Promise.resolve(null);
    const readPlaylist=(uri,limit=40)=>{
      if (!PLAYLIST.test(uri)) return Promise.resolve(null);
      if(typeof S.Platform?.PlaylistAPI?.getContents==="function")
        return cached("playlist:"+uri,10*MINUTE,()=>S.Platform.PlaylistAPI.getContents(uri,{offset:0,limit}));
      return get("/playlists/"+uri.split(":")[2]+"/items?limit="+limit);
    };
    const mixedLists= explore<=0 || strictMode ? Promise.resolve([]) :
      typeof S.Platform?.RootlistAPI?.getContents==="function"
      ? cached("native-mix-directory",10*MINUTE,async()=>personalizedLists(await S.Platform.RootlistAPI.getContents()))
      : typeof S.CosmosAsync?.get==="function"
        ? cached("api-mix-directory",10*MINUTE,async()=>{
            if(requestCount++>=budget)throw new Error("budget");
            return personalizedLists(await S.CosmosAsync.get(ORIGIN+"/me/playlists?limit=50"));
          },true)
        : Promise.resolve([]);
    const [likes,ctx,top,topArtists,recent,mixes]=await Promise.all([
      nativeLiked,readPlaylist(l.context,40),
      get("/me/top/tracks?time_range=short_term&limit=30"),
      get("/me/top/artists?time_range=short_term&limit=15"),
      get("/me/player/recently-played?limit=30",4*MINUTE),mixedLists
    ]);
    consume(likes,"items","liked");consume(ctx,"items","context");consume(top,"items","top");consume(recent,"items","history");
    if(![...map.values()].some(t=>t.liked)) consume(await get("/me/tracks?limit=40"),"items","liked");
    const anchors=new Map();
    const seed=(name,weight,uri)=>{
      const label=txt(name), k=label.toLowerCase() || asArtist(uri);
      if(!k || !Number.isFinite(weight)) return;
      const prior=anchors.get(k);
      anchors.set(k,{label:label || prior?.label || "",uri:asArtist(uri) || prior?.uri || "",
        weight:Math.max(-10,Math.min(16,(prior?.weight||0)+weight))});
    };
    for(const a of arr(topArtists?.items).slice(0,15)){
      seed(a.name,3,a.uri);if(a.name)known.add(String(a.name).toLowerCase());
      for(const g of arr(a.genres).slice(0,4)){const s=txt(g);if(s&&!genres.includes(s))genres.push(s);}
    }
    const scoreOf=t=>Number(profile?.artists?.[t.artistUri || t.artist.toLowerCase()]?.score)||0;
    for(const t of map.values()){
      const st=profile?.tracks?.[t.uri]||{};
      if(st.banned)continue;
      const artistScore=scoreOf(t);
      seed(t.artist, (t.liked?1.4:t.source==="top"?2:t.source==="history"?1:0.2)
        +Math.min(3,Math.max(-4,Number(st.score)||0))+Math.min(2,Math.max(-3,artistScore)),t.artistUri);
    }
    // Учитываем позитивные реакции на артистов из прошлых сессий,
    // даже если их трек сейчас не в очереди или первых 80 лайках.
    for(const [key,value] of Object.entries(profile?.artists || {}).sort((a,b)=>(b[1]?.score||0)-(a[1]?.score||0)).slice(0,16)){
      if(!(value?.score>0))continue;
      if(ARTIST.test(key)){
        const match=[...anchors.values()].find(a=>a.uri===key);
        seed(match?.label || "",Math.min(6,value.score),key);
      }else if(key.length<=90)seed(key,Math.min(6,value.score),"");
    }
    const seeds=[...anchors.values()].filter(x=>x.weight>0).sort((a,b)=>b.weight-a.weight).slice(0,18);
    const offset=seeds.length ? round%seeds.length : 0;
    const picked=seeds.length ? [seeds[offset],seeds[(offset+Math.max(1,Math.floor(seeds.length/2)))%seeds.length]] : [];
    const clean=s=>String(s).replace(/["\\:\x00-\x1F]/g," ").trim().slice(0,90);
    let searchSucceeded=false;
    const search=(field,value,source,page=0)=>{
      const s=clean(value);if(!s)return Promise.resolve();
      return get("/search?type=track&limit=10&q="+encodeURIComponent(field+':"'+s+'"')+(page?"&offset="+(page*10):""),20*MINUTE)
        .then(r=>{if(Array.isArray(r?.tracks?.items))searchSucceeded=true;consume(r?.tracks,"items",source,10);});
    };
    const page=Math.floor(round/Math.max(1,seeds.length))%4;
    const tasks=[...new Set(picked.map(s=>s.label).filter(Boolean))].map(s=>search("artist",s,"artist",page));
    if(explore>0){
      const unseenGuests=[...guests].filter(([k])=>!known.has(k)).map(([,n])=>n);
      if(genres.length)tasks.push(search("genre",genres[round%genres.length],"discovery",Math.floor(round/genres.length)%3));
      if(unseenGuests.length)tasks.push(search("artist",unseenGuests[round%unseenGuests.length],"discovery"));
      const listChoices=arr(mixes);
      if(listChoices.length){
        const n=explore>=.55?2:1;
        for(let i=0;i<Math.min(n,listChoices.length);i++){
          const item=listChoices[(round+i)%listChoices.length];
          tasks.push(readPlaylist(item.uri,40).then(r=>consume(r,"items","playlist-discovery",40)));
        }
      }
    }
    // Use the installed native Spotify playlist recommendations operation.
    // The method returns metadata from the same recommendation provider shown
    // at the bottom of Spotify playlists. No private requests are constructed.
    const recs=S.Platform?.PlaylistAPI?.getRecommendedTracks;
    const recommendedFrom=uri=>{
      if(typeof recs!=="function" || !playlistURI(uri))return Promise.resolve();
      const skip=[...new Set([...map.keys(),...discoveries.keys()])].slice(-60)
        .filter(x=>TRACK.test(x)).map(x=>x.split(":")[2]);
      return cached("native-recs:"+uri+":"+round,5*MINUTE,
        ()=>recs.call(S.Platform.PlaylistAPI,uri,skip,20))
        .then(r=>consume(r,"items","discovery",20));
    };
    const recSeeds=[...new Set([playlistURI(l.context),...arr(membership?.playlists)].filter(Boolean))];
    if(explore>0 && recSeeds.length && typeof recs==="function"){
      // Rotate through user's verified playlists, not only the first liked tracks.
      tasks.push(recommendedFrom(recSeeds[round%recSeeds.length]));
    }
    // GraphQL — только встроенные определения из работающего клиента.
    const graph=S.GraphQL, op=graph?.Definitions?.queryArtistOverview ?? graph?.QueryDefinitions?.queryArtistOverview;
    if(explore>0 && picked.length && op && typeof graph.Request==="function"){
      const main=picked.find(x=>ARTIST.test(x.uri));
      const overview=uri=>cached("overview:"+uri,30*MINUTE,async()=>{
        if(requestCount++>=budget)throw new Error("budget");
        const r=await graph.Request(op,{uri,locale:S.Locale?.getLocale?.() || "en",includePrerelease:false});
        if(r?.errors?.length)throw new Error("unavailable");
        return r?.data?.artistUnion || null;
      },true);
      if(main)tasks.push((async()=>{
        const artist=await overview(main.uri);
        consume(artist?.discography?.topTracks,"items","artist",10);
        let related=artistIds(artist);
        const relatedOp=graph?.Definitions?.queryArtistRelated ?? graph?.QueryDefinitions?.queryArtistRelated;
        if(!related.length && relatedOp){
          const value=await cached("related:"+main.uri,30*MINUTE,async()=>{
            if(requestCount++>=budget)throw new Error("budget");
            const r=await graph.Request(relatedOp,{uri:main.uri,locale:S.Locale?.getLocale?.() || "en",offset:0,limit:12});
            if(r?.errors?.length)throw new Error("unavailable");
            return r?.data?.artistUnion || null;
          },true);
          related=artistIds(value);
        }
        if(related.length){
          const neighbor=await overview(related[round%related.length]);
          consume(neighbor?.discography?.topTracks,"items","discovery",10);
        }
      })());
    }
    await Promise.all(tasks);
    const novel=t=>!t.liked && !excluded.has(t.uri) && !excludedKeys.has(fingerprint(t));
    if(strictMode && ![...map.values(),...Array.from(discoveries.values()).filter(r=>Date.now()-r.time<=20*MINUTE).map(r=>r.track)].some(novel)){
      // Do not stop at the first page of a familiar artist: the top ten hits
      // may all be in the user's playlists. At most two more bounded rounds.
      for(let retry=1;retry<=2;retry++){
        if(gen!==generation || strictRev!==strictRevision || requestCount>=budget)break;
        const more=[];
        if(recSeeds.length>retry && typeof recs==="function")
          more.push(recommendedFrom(recSeeds[(round+retry)%recSeeds.length]));
        if(searchSucceeded && seeds.length){
          const nextSeeds=[seeds[(offset+retry*2)%seeds.length],seeds[(offset+retry*2+1)%seeds.length]];
          for(const x of [...new Set(nextSeeds.map(y=>y.label).filter(Boolean))])
            more.push(search("artist",x,"artist",(page+retry)%4));
          if(genres.length && retry===1)
            more.push(search("genre",genres[(round+retry)%genres.length],"discovery",1));
        }
        if(!more.length)break;
        await Promise.all(more);
        if([...map.values()].some(novel))break;
      }
    }
    // Храним каталог последних нескольких раундов, а не только одну выдачу.
    // Не переносим кэш между сессиями другого аккаунта.
    if(gen!==generation || scopeOf(S)!==scope || (strictMode && strictRev!==strictRevision))return [];
    const now=Date.now();
    for(const [uri,row] of discoveries)if(now-row.time>20*MINUTE)discoveries.delete(uri);
    for(const t of map.values())if(freshTags.has(t.source) && !t.liked){
      discoveries.delete(t.uri);discoveries.set(t.uri,{track:{...t},time:now});
    }
    while(discoveries.size>240)discoveries.delete(discoveries.keys().next().value);
    for(const {track} of discoveries.values())if(!map.has(track.uri) && (explore>0 || track.source==="artist"))map.set(track.uri,{...track});
    // Не даем первым страницам лайков вытеснить свежие кандидаты за лимитом массива.
    const fresh=[],regular=[];
    for(const t of map.values())(freshTags.has(t.source)?fresh:regular).push(t);
    if(strictMode){
      const liveNow=live(S);
      for(const row of [liveNow.current,...liveNow.prev,...liveNow.next])markKnown(row,excluded,excludedKeys);
      return [...fresh,...regular].filter(t=>!t.liked && !excluded.has(t.uri) && !excludedKeys.has(fingerprint(t))).slice(0,240);
    }
    return [...fresh.slice(0,240),...regular.slice(0,200)];
  }
  return Object.freeze({normalize,collect,invalidateStrict,get strictStatus(){return strictStatus;}});
})();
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

// My Wave / interface. User-provided metadata is always written as text.
MW.ui = (() => {
  "use strict";
  const svg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true"><g stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M2 12h2l2-6 3 13 3-16 3 16 3-12 2 5h2"/></g></svg>';
  const initial = () => ({active:false,loading:false,startRequested:false,repeatOne:false,error:"",message:"",discovery:.3,current:null,upcoming:[],profileCount:0});
  let state=initial(),top,menu,floating,mounted=false,host,dialog,view,lastQueue="",lastLive=null;
  const el=(tag,cls,label)=>{
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(label!=null)n.textContent=label;
    return n;
  };
  const cap=x=>Number.isFinite(Number(x))?Math.max(0,Math.min(1,Number(x))):.3;
  const short=(s,max=180)=>typeof s==="string"?s.slice(0,max):"";
  const set=(n,value)=>{if(n&&n.textContent!==value)n.textContent=value;};
  const style=`
    :host{display:block;width:100%;min-width:0;box-sizing:border-box;color-scheme:dark;--fog:#adb8cd;--ink:#f4f4fa;--line:#303746;--ice:#aef7ce;font:14px/1.42 system-ui,"Segoe UI",sans-serif;color:var(--ink);text-align:left}
    *,*::before,*::after{box-sizing:border-box}h2,h3,h4,p{margin:0}
    .desk{min-width:0;background:#12151e;border-radius:22px;overflow:hidden}
    .mast{position:relative;isolation:isolate;overflow:hidden;padding:20px 24px 22px;background:radial-gradient(ellipse at 82% 30%,#65467f88,transparent 55%),linear-gradient(116deg,#1c3435,#232d4a 65%,#43315b)}
    .art{position:absolute;z-index:-1;inset:0 0 0 auto;width:62%;height:100%;opacity:.68;pointer-events:none}
    .head,.row,.tools,.split,.caps,.labels,.statusbox,.actions,.tagline{display:flex;align-items:center}
    .head,.split,.labels{justify-content:space-between;gap:10px}
    .caps,.tag,.eyebrow{font-size:10px;font-weight:750;letter-spacing:.14em;text-transform:uppercase}
    .caps{gap:8px;color:#b5f2d3}.dot{flex:none;width:7px;height:7px;border-radius:50%;background:#a1a9bc}
    .desk[data-live="1"] .dot{background:var(--ice);box-shadow:0 0 10px #92ffd1}
    .tagline{gap:7px;flex-wrap:wrap}.tag{color:#f8f4ff;background:#151627c9;border:1px solid #ffffff35;padding:4px 9px;border-radius:99px;white-space:nowrap}
    h2{font-size:clamp(30px,4vw,42px);letter-spacing:-.045em;line-height:1.13;margin:11px 0 4px}
    .mast p{max-width:41ch;color:#d7dbeb;font-size:13px}
    .body{padding:16px 20px 18px}
    .controls,.tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .action-wrap{margin-bottom:12px}.action-hint{color:var(--fog);font-size:11px;margin-top:7px}
    button{font:inherit;font-size:12px;font-weight:660;cursor:pointer;color:var(--ink);padding:9px 13px;border:1px solid #44495a;border-radius:12px;background:#232936;line-height:1.3;transition:background .15s,border-color .15s}
    button:hover:not(:disabled){background:#373e4d;border-color:#7f879c}button:disabled{opacity:.43;cursor:not-allowed}
    button:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid #cff7ec;outline-offset:3px}
    button.play{background:var(--ice);color:#11271e;border-color:transparent;font-weight:780;min-width:134px;padding:10px 16px}
    button.play:hover:not(:disabled){background:#c5ffdb}button.small{font-size:11px;padding:6px 9px;border-radius:9px}button.tint{color:#ffcdcf}
    button.close{background:#17192dbb;border-color:#ffffff35;font-size:18px;font-weight:550;line-height:1;width:30px;height:30px;padding:0;border-radius:50%;flex:none}
    .grid{display:grid;grid-template-columns:minmax(0,.95fr) minmax(0,1.05fr);gap:12px;align-items:start}
    .column{display:grid;gap:12px;align-content:start;min-width:0}
    .card{min-width:0;background:linear-gradient(145deg,#1b212d,#191d28);border:1px solid var(--line);padding:14px;border-radius:15px}
    h3{font-size:13px;font-weight:700;letter-spacing:.02em;color:#e5e8ef}
    .sub,.reason,.empty,.labels,.tiny,.statusbox,.preview-note{font-size:12px;color:var(--fog)}
    .now-line{display:grid;grid-template-columns:80px minmax(0,1fr);gap:12px;margin-top:12px;align-items:center}
    .cover{position:relative;display:flex;align-items:center;justify-content:center;flex:none;width:42px;height:42px;border-radius:8px;overflow:hidden;background:linear-gradient(135deg,#31504e,#39304c);color:#d7f7e5}
    .cover::before{content:"♪";font-size:21px;font-weight:600}.cover.large{width:80px;height:80px;border-radius:12px}.cover.large::before{font-size:33px}
    .cover img{display:block;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit}
    .title{font-size:18px;letter-spacing:-.025em;overflow-wrap:anywhere;font-weight:730;line-height:1.24;margin-bottom:3px}
    .sub,.reason,.name,.artist,.album{overflow-wrap:anywhere}.album,.why{font-size:11px;color:#9ca8ba}
    .reason{margin:10px 0 0;color:#c5e4d7}.tools{margin-top:11px}
    .statusbox:not(:empty){border-left:2px solid #88d9b3;background:#1a2626;border-radius:6px;padding:7px 10px;margin-top:9px}
    .statusbox[data-error="1"]{border-color:#f29396;color:#ffd6d8;background:#312127}
    .notice{font-size:11px;margin-top:8px;color:#ffe4ae;background:#312a22;border:1px solid #604d32;border-radius:7px;padding:7px 9px}
    .pct{font-size:12px;font-weight:750;font-variant-numeric:tabular-nums;color:#adf2cf;background:#263c34;border-radius:7px;padding:3px 7px}
    input[type=range]{display:block;width:100%;margin:12px 0 4px;accent-color:var(--ice);cursor:pointer}.labels{font-size:11px;gap:6px}
    .preview-note{font-size:11px;margin-top:5px;line-height:1.35}.strict-note{font-size:11px;color:#c5e4d7;background:#25382f;border:1px solid #3c5a4c;border-radius:8px;padding:8px;margin-top:9px;line-height:1.4}
    .list{padding:0;margin:8px 0 0;list-style:none;display:grid;gap:2px}
    .item{display:grid;grid-template-columns:42px minmax(0,1fr) auto;gap:9px;align-items:start;padding:7px 0;border-bottom:1px solid #303746}.item:last-child{border:0;padding-bottom:2px}
    .num{font:11px/1.7 ui-monospace,monospace;color:#acb5c9;font-variant-numeric:tabular-nums}.name{font-size:13px;font-weight:650;line-height:1.3}
    .artist{font-size:11px;color:var(--fog);line-height:1.3;margin-top:2px}
    .why{display:inline-block;margin-top:4px;color:#d2eadb;background:#283b35;padding:2px 6px;border-radius:99px;max-width:100%;overflow-wrap:anywhere;line-height:1.25}
    .empty{margin-top:10px;padding:10px;background:#161c26;border:1px dashed #383e4d;border-radius:8px}
    .tiny{font-size:11px}.pref{border-top:1px solid var(--line);margin-top:14px;padding-top:11px;font-size:12px;color:var(--fog)}.pref summary{cursor:pointer;color:#ced5e6}.pref p{margin:8px 0}
    [hidden]{display:none!important}
    @media(max-width:650px){.grid{grid-template-columns:minmax(0,1fr)}.mast{padding:15px 17px 18px}.body{padding:13px}.art{width:78%;opacity:.42}}
    @media(max-width:350px){.caps,.tag{font-size:9px;letter-spacing:.05em}.now-line{grid-template-columns:64px minmax(0,1fr)}.cover.large{width:64px;height:64px}.tools{gap:5px}}
    @media(prefers-reduced-motion:reduce){button{transition:none}}
    @media(prefers-contrast:more){button,.card{border-color:currentColor}}
  `;
  const dialogStyle=`
    dialog[data-mywave-dialog]::backdrop{background:rgba(5,8,15,.72);backdrop-filter:blur(6px)}
    dialog[data-mywave-dialog]::-webkit-scrollbar{width:9px}
    dialog[data-mywave-dialog]::-webkit-scrollbar-thumb{background:#454b5c;border:2px solid #151923;border-radius:8px}
  `;
  function btn(label,cls,handler){
    const b=el("button",cls,label);b.type="button";b.addEventListener("click",handler);return b;
  }
  function art(){
    const ns="http://www.w3.org/2000/svg",node=document.createElementNS(ns,"svg");
    node.setAttribute("class","art");node.setAttribute("viewBox","0 0 360 140");node.setAttribute("preserveAspectRatio","none");node.setAttribute("aria-hidden","true");
    for(let i=0;i<18;i++){
      const p=document.createElementNS(ns,"path"),dy=(i-8)*3;
      p.setAttribute("d","M-15 "+(90+dy)+" C36 "+(117+dy)+" 80 "+(8+dy*.3)+" 126 "+(62+dy*.6)+" S192 "+(145-dy*.15)+" 230 "+(58+dy*.5)+" S315 "+(22+dy*.2)+" 378 "+(74+dy));
      p.setAttribute("fill","none");p.setAttribute("stroke",i<9?"#7de4b4":"#d597ff");p.setAttribute("stroke-width","1");p.setAttribute("opacity",String(.20+i%9*.065));node.append(p);
    }return node;
  }
  // Only already-provided Spotify artwork on a verified first-party CDN.
  // No remote search, query tokens, credentials, external analytics, or arbitrary URLs.
  function coverURL(value) {
    if(typeof value!=="string"||value.length>300)return "";
    try{
      const u=new URL(value);
      if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash)return "";
      if(u.hostname!=="i.scdn.co"&&!/^image-cdn-[a-z0-9-]+\.spotifycdn\.com$/.test(u.hostname))return "";
      return /^\/image\/[a-fA-F0-9]{20,80}$/.test(u.pathname)?u.href:"";
    }catch(_){return "";}
  }
  function cover(large=false){const n=el("div",large?"cover large":"cover");n.setAttribute("aria-hidden","true");return n;}
  function paintCover(node,value) {
    const url=coverURL(value);
    if(node.dataset.url===url)return;
    node.dataset.url=url;node.replaceChildren();
    if(!url)return;
    const img=el("img");img.alt="";img.loading="lazy";img.decoding="async";img.referrerPolicy="no-referrer";
    img.addEventListener("error",()=>img.remove(),{once:true});img.src=url;node.append(img);
  }
  function invoke(action,...args){
    try{
      if(typeof MW.app?.[action]!=="function")throw new Error("Wave controls are currently unavailable.");
      Promise.resolve(MW.app[action](...args)).catch(showError);
    }catch(e){showError(e);}
  }
  function showError(e){update({error:short(e?.message)||"Could not complete the action."});}
  function dispose(d){
    if(!d)return;
    d.remove();
    if(dialog===d){dialog=null;host=null;view=null;lastQueue="";}
  }
  function closeDialog(){
    const d=dialog;if(!d)return;
    try{if(d.open)d.close();}catch(_){}
    dispose(d);
  }
  function build(){
    host=el("div");host.setAttribute("data-mywave-view","1");
    const root=host.attachShadow({mode:"open"}),css=el("style",null,style),desk=el("section","desk");
    desk.setAttribute("aria-label","My Wave");root.append(css,desk);
    const mast=el("header","mast"),head=el("div","head"),caps=el("span","caps"),tag=el("span","tag"),tagline=el("div","tagline");
    const close=btn("×","close",closeDialog);close.title="Close My Wave";close.setAttribute("aria-label","Close My Wave");
    caps.append(el("i","dot"),el("span",null,"Personal radio"));tagline.append(tag,close);head.append(caps,tagline);
    mast.append(art(),head,el("h2",null,"My Wave"),el("p",null,"Rediscover your favorites and find something new."));
    const body=el("div","body");desk.append(mast,body);
    const actionWrap=el("div","action-wrap"),actions=el("div","controls"),play=btn("Start Wave","play",()=>invoke(state.active?"stop":"start")),next=btn("Next track",null,()=>invoke("next")),refresh=btn("Refresh picks",null,()=>invoke("refresh"));
    actions.append(play,next,refresh);
    const hint=el("p","action-hint","My Wave adds recommendations without removing existing queued tracks.");
    const status=el("div","statusbox");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
    const repeatWarning=el("p","notice","Repeat one is on; turn it off in Spotify to let the Wave advance.");repeatWarning.setAttribute("role","status");repeatWarning.hidden=true;
    actionWrap.append(actions,hint,repeatWarning,status);body.append(actionWrap);
    const grid=el("div","grid"),column=el("div","column");grid.append(column);body.append(grid);
    const now=el("section","card"),nowMedia=el("div","now-line"),nowArt=cover(true),nowCopy=el("div"),title=el("h4","title"),artist=el("p","sub"),album=el("p","album"),reason=el("p","reason"),votes=el("div","tools");
    const up=btn("More like this","small",()=>invoke("vote","like")),down=btn("Less like this","small",()=>invoke("vote","dislike")),ban=btn("Don't recommend","small tint",()=>invoke("vote","ban"));votes.append(up,down,ban);
    nowCopy.append(title,artist,album);nowMedia.append(nowArt,nowCopy);
    now.append(el("h3",null,"Now playing"),nowMedia,reason,votes);column.append(now);
    const tuning=el("section","card"),tt=el("div","split"),lab=el("label",null,"Discovery level"),pct=el("span","pct");
    const slider=el("input");slider.id="mw-discovery";slider.type="range";slider.min="0";slider.max="100";slider.step="5";lab.htmlFor=slider.id;tt.append(lab,pct);
    let dragging=false;
    const strictNote=el("p","strict-note","Strict discovery excludes saved or known library tracks from new recommendations. If the full library cannot be verified, no new tracks are added. Tracks already in your Spotify queue stay, including tracks added before this change.");
    strictNote.setAttribute("role","status");strictNote.hidden=true;
    const paint=()=>{
      const strict=Number(slider.value)===100,value=slider.value+"%";
      set(pct,strict?"100% · Strict discovery":value);
      slider.setAttribute("aria-valuetext",strict?"100% strict discovery":value+" discovery");
      strictNote.hidden=!strict;
    };
    slider.addEventListener("input",()=>{dragging=true;paint();});
    slider.addEventListener("change",()=>{dragging=false;const val=Number(slider.value)/100;state.discovery=cap(val);paint();invoke("setDiscovery",state.discovery);});
    slider.addEventListener("blur",()=>{dragging=false;});
    const labels=el("div","labels");labels.append(el("span",null,"More familiar"),el("span",null,"100%: Strict discovery"));
    tuning.append(tt,slider,labels,strictNote);column.append(tuning);
    const nextBlock=el("section","card"),nextHeader=el("h3",null,"Recommended next"),list=el("ul","list"),empty=el("p","empty","No picks yet. Select Refresh picks.");
    nextBlock.append(nextHeader,el("p","preview-note","Recommendation preview, not the playback order. Existing tracks in your Spotify queue may play first."),list,empty);grid.append(nextBlock);
    const prefs=el("details","pref"),count=el("span","tiny"),sum=el("summary",null,"How recommendations work"),actionsReset=el("div","controls"),confirmRow=el("div","tools");
    const reset=btn("Reset Wave history","small",()=>{reset.hidden=true;confirmRow.hidden=false;cancel.focus();});
    const cancel=btn("Cancel","small",()=>{confirmRow.hidden=true;reset.hidden=false;reset.focus();});
    const yes=btn("Yes, reset","small tint",()=>{confirmRow.hidden=true;reset.hidden=false;invoke("reset");reset.focus();});
    confirmRow.append(el("span",null,"Clear all Wave ratings and history?"),cancel,yes);confirmRow.hidden=true;
    actionsReset.append(reset,count);
    prefs.append(sum,el("p",null,"Your likes, completed listens and skips shape your picks. Below 100%, discovery changes the balance of familiar tracks and new artists. At 100%, strict discovery excludes saved or known library tracks from new recommendations."),el("p",null,"Wave feedback is stored locally on this computer. It does not add or remove tracks from your Spotify library."),actionsReset,confirmRow);body.append(prefs);
    view={desk,tag,play,next,refresh,status,title,artist,album,nowArt,reason,up,down,ban,pct,slider,paint,isDragging:()=>dragging,list,empty,count,hint,repeatWarning};lastQueue="";render();
  }
  function syncLaunchers(){
    const active=!!state.active;
    if(active===lastLive)return;lastLive=active;
    try{menu?.setState?.(active);}catch(_){}
    try{top?.element?.setAttribute("aria-label",active?"My Wave (on air)":"My Wave");}catch(_){}
    try{if(floating)set(floating,active?"My Wave •":"My Wave");}catch(_){}
  }
  function render(){
    syncLaunchers();
    if(!view)return;
    const v=view,t=state.current,active=!!state.active,loading=!!state.loading;
    v.repeatWarning.hidden=!state.repeatOne;
    v.desk.dataset.live=active?"1":"0";set(v.tag,loading?"Finding picks…":active?"On air":"Off");
    set(v.play,active?"Stop Wave":loading?"Start when ready":"Start Wave");
    // Start intent is accepted by the controller even while an inactive preview is running.
    // Stop remains available during active requests to allow cancellation.
    v.play.disabled=false;v.next.disabled=loading||!active;v.refresh.disabled=loading;
    v.play.setAttribute("aria-label",active?"Stop Wave":loading?"Start Wave when recommendations are ready":"Start Wave");
    set(v.hint,active?"Stopping My Wave prevents new recommendations, but keeps tracks already queued.":loading?(state.startRequested?"Start requested. My Wave will start when the current check finishes.":"Preview is loading. Select Start when ready to begin as soon as it finishes."):"My Wave adds recommendations without removing existing queued tracks.");
    const err=short(typeof state.error==="string"?state.error:state.error?.message,280);
    v.status.dataset.error=err?"1":"0";set(v.status,err||short(state.message,280)||(loading?(active?"Finding music for you…":"Preparing your recommendations…"):""));
    set(v.title,short(t?.name)||"No track playing");set(v.artist,short(t?.artist));set(v.album,short(t?.album));v.album.hidden=!t?.album;paintCover(v.nowArt,t?.image);
    set(v.reason,short(t?.reason));v.reason.hidden=!t?.reason;
    [v.up,v.down,v.ban].forEach(b=>{b.disabled=!t?.uri||!active||loading;});
    if(!v.isDragging()){v.slider.value=String(Math.round(cap(state.discovery)*100));v.paint();}
    set(v.count,"Tracks in profile: "+Math.max(0,Number(state.profileCount)||0));
    const items=Array.isArray(state.upcoming)?state.upcoming.filter(x=>x&&typeof x==="object").slice(0,5):[];
    const key=JSON.stringify(items.map(x=>[short(x.uri),short(x.name),short(x.artist),short(x.reason),coverURL(x.image),Number(x.durationMs)||0]));
    v.empty.hidden=items.length>0;
    if(key!==lastQueue){lastQueue=key;v.list.replaceChildren();
      items.forEach(x=>{
        const li=el("li","item"),thumb=cover(),info=el("div"),dur=Number(x.durationMs),sec=Number.isFinite(dur)&&dur>0?Math.floor(dur/1000):0;
        paintCover(thumb,x.image);
        info.append(el("div","name",short(x.name)||"Untitled track"),el("div","artist",short(x.artist)));if(x.reason)info.append(el("div","why",short(x.reason,100)));
        li.append(thumb,info,el("span","num",sec?Math.floor(sec/60)+":"+String(sec%60).padStart(2,"0"):""));v.list.append(li);
      });
    }
  }
  function update(part){if(part&&typeof part==="object")state={...state,...part};render();}
  function show(){
    if(host?.isConnected){view?.play?.focus();return;}
    if(dialog)dispose(dialog);
    build();
    // Native dialog maintains the shadow-root UI inside custom Spotify themes.
    const d=dialog=el("dialog");
    d.setAttribute("aria-label","My Wave");d.setAttribute("data-mywave-dialog","1");
    d.style.cssText="position:fixed;inset:0;margin:auto;width:min(880px,94vw);max-width:94vw;max-height:min(820px,88vh);padding:0;background:#12151e;color:#f4f4fa;border:1px solid #535a6a;border-radius:22px;box-shadow:0 28px 100px #0009;z-index:2147483647;overflow:auto;color-scheme:dark";
    d.append(el("style",null,dialogStyle),host);
    d.addEventListener("close",()=>dispose(d));document.body.append(d);
    try{d.showModal();}catch(_){d.setAttribute("open","");d.style.position="fixed";d.style.inset="auto";d.style.left="50%";d.style.top="50%";d.style.transform="translate(-50%,-50%)";d.style.zIndex="2147483647";}
    view?.play?.focus?.();
  }
  function mount(){
    if(mounted)return;
    try{top=new Spicetify.Topbar.Button("My Wave",svg,show,false);top.element?.setAttribute("aria-label","My Wave");}catch(_){}
    try{menu=new Spicetify.Menu.Item("My Wave",false,show);menu.register();}catch(_){menu=null;}
    if(!top&&!menu){floating=btn("My Wave",null,show);floating.style.cssText="position:fixed;right:16px;bottom:100px;background:#abf5c9;color:#12231a;border:1px solid #52816a;padding:9px 14px;border-radius:22px;z-index:1500;cursor:pointer";document.body.append(floating);}
    mounted=true;lastLive=null;syncLaunchers();
  }
  function destroy(){
    try{menu?.deregister?.();}catch(_){}try{top?.tippy?.destroy?.();top?.element?.remove?.();}catch(_){}
    if(dialog)closeDialog();else if(host?.isConnected)host.remove();
    floating?.remove();top=null;menu=null;floating=null;host=null;view=null;mounted=false;lastQueue="";lastLive=null;state=initial();
  }
  return {mount,show,update,destroy};
})();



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
})();
