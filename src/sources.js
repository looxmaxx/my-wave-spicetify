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