'use strict';
// Run: node tests/integration.cjs  (no npm install, Spotify account or network required)
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const fixtureID = n => String(n).padStart(22,'0');
const uri = n => 'spotify:track:' + fixtureID(n);
const artistURI = n => 'spotify:artist:' + fixtureID(n);
const track = (n, extra={})=>({uri:uri(n),name:'Test track '+n,artist:'Test artist '+n,artistUri:artistURI(n),durationMs:180000,album:'Album '+n,source:'discovery', ...extra});
const raw = (n)=>({id:fixtureID(n),type:'track',uri:uri(n),name:'Test track '+n,artists:[{id:fixtureID(n),uri:artistURI(n),name:'Test artist '+n}],duration_ms:180000,album:{name:'Album '+n,images:[]}});
const item = n=>({uri:uri(n),name:'Test track '+n,artists:[{uri:artistURI(n),name:'Test artist '+n}],duration:180000,metadata:{title:'Test track '+n,artist_name:'Test artist '+n,artist_uri:artistURI(n),album_title:'Album '+n,duration:'180000'}});
const prof=()=>({tracks:{},artists:{},recent:[]});
function rig({timerCap=Infinity}={}) {
 const store = new Map(), calls=[], violations=[], queue=[], listeners=new Map();
 const sim={ms:0,pos:0,playing:true}, registrations=[];
 const ls = {getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k),clear:()=>store.clear()};
 const blocked = label => (...xs) => {violations.push([label,...xs]); throw new Error('No real I/O in QA: '+label)};
 const mockGet = async url => {
   url=String(url); calls.push(['metadata',url]);
   if(!/^https:\/\/api\.spotify\.com\/v1\//.test(url) && !/^sp:\/\//.test(url)) return blocked('unexpected metadata destination')(url);
   if(/audio\/|\.mp3\b|lyrics\b|scdn\.co/.test(url)) return blocked('audio/content request')(url);
   if(/\/me\/tracks/.test(url)) return {items:[{track:raw(10)}],next:null,total:1};
   if(/\/me\/top\/tracks/.test(url)) return {items:[raw(11)],next:null,total:1};
   if(/\/me\/top\/artists/.test(url)) return {items:[raw(11).artists[0]],next:null,total:1};
   if(/\/me\/player\/recently-played/.test(url)) return {items:[{track:raw(12)}],next:null};
   if(/\/search/.test(url)) return {tracks:{items:[raw(13)],next:null,total:1},artists:{items:[]}};
   if(/\/artists\/.*\/top-tracks/.test(url)) return {tracks:[raw(14)]};
   return {items:[],tracks:[],artists:[],next:null,total:0};
 };
 const data={item:item(1),isPaused:false,isPlaying:true,duration:180000};
 const Player={
   data, isPlaying:()=>sim.playing, getProgress:()=>sim.pos,getDuration:()=>180000,
   addEventListener:(name,fn)=>{let s=listeners.get(name);if(!s)listeners.set(name,s=new Set());s.add(fn)},
   removeEventListener:(n,f)=>listeners.get(n)?.delete(f),
   playUri:async(u)=>{calls.push(['play',u]);},next:async()=>{calls.push(['next']);},
 };
 const Queue={nextTracks:[{contextTrack:item(2)}],queued:queue,prevTracks:[{contextTrack:item(3)}],current:{contextTrack:item(1)}};
 const add=async xs=>{for(const x of (Array.isArray(xs)?xs:[xs])){const u=x?.uri??x;calls.push(['add',u]);queue.push({contextTrack:{uri:u}});}};
 const Spicetify={Player,Queue,addToQueue:add,LocalStorage:{get:ls.getItem,set:ls.setItem,remove:ls.removeItem},showNotification:()=>{},CosmosAsync:{get:mockGet,post:blocked('unexpected POST'),put:blocked('unexpected PUT'),del:blocked('unexpected DELETE')},PopupModal:{},Menu:{Item:class { constructor(label,_selected,action){registrations.push({label,action})} register(){} deregister(){} }},Topbar:{Button:class{constructor(label,_svg,action){registrations.push({label,action})}}},Platform:{LocalStorageAPI:{namespace:'qa',getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,structuredClone(v)),clearItem:k=>store.delete(k)},PlayerAPI:{getState:()=>({item:data.item}),getQueue:async()=>Queue,addToQueue:add},LibraryAPI:{},PlaylistAPI:{}}};
 const ctx=vm.createContext({console,URL,URLSearchParams,localStorage:ls,Spicetify,performance:{now:()=>sim.ms},
    setTimeout:(fn,ms,...args)=>setTimeout(fn,Math.min(ms,timerCap),...args),clearTimeout,setInterval:()=>1,clearInterval:()=>{},fetch:blocked('fetch'),XMLHttpRequest:blocked('XHR'),WebSocket:blocked('WebSocket'),Audio:blocked('Audio'),navigator:{},document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}},
 });
 ctx.window=ctx;ctx.globalThis=ctx;
 vm.runInContext('const MW={};globalThis.TEST_MW=MW;',ctx);
 for(const file of ['rank','sources','feedback','queue','ui']){
  const src=fs.readFileSync(path.join(root,'src',file+'.js'),'utf8');
  new vm.Script(src,{filename:file+'.js'}).runInContext(ctx);
 }
 return {mw:ctx.TEST_MW,ctx,store,calls,queue,listeners,violations,Spicetify,sim,registrations,emit:e=>{for(const f of listeners.get(e)||[])f();}};
}
let passed=0;
async function test(name,fn){await fn();passed++;console.log('PASS '+name)}
(async()=>{
 await test('source fragments parse and implement public contract',()=>{
  const {mw}=rig();
  for(const [name,fnames] of Object.entries({sources:['normalize','collect'],feedback:['load','save','get','start','stop','vote','reset'],queue:['current','excluded','enqueue','start','next'],ui:['mount','show','update','destroy']}))
   for(const f of fnames)assert.equal(typeof mw[name]?.[f],'function',name+'.'+f);
  assert.equal(typeof mw.rank,'function');
 });
 await test('rank deduplicates and excludes ads, episodes, current/recent/banned tracks',()=>{
   const {mw}=rig(), p=prof();p.recent=[uri(2)];p.tracks[uri(3)]={banned:true};
   const input=[track(1),track(2),track(3),track(4),track(4),track(5),{uri:'spotify:ad:invalid'},{uri:'spotify:episode:'+fixtureID(9)},null];
   const before=JSON.stringify(input), out=mw.rank(input,p,{discovery:.5,random:()=>.4},new Set([uri(1)]),10);
   assert.deepEqual(Array.from(out,x=>x.uri).sort(),[uri(4),uri(5)]);
   assert.equal(before,JSON.stringify(input));assert.ok(out.every(x=>typeof x.reason==='string'&&x.reason.length>0));
 });
 await test('discovery levels influence ranking (fixed sampler)',()=>{
  const {mw}=rig(), pool=Array.from({length:16},(_,i)=>track(i+1,i<8?{source:'liked',liked:true}:{}));
  const score=d=>mw.rank(pool,prof(),{discovery:d,random:()=>.5},[],4).filter(x=>!x.liked).length;
  assert.ok(score(1)>score(0));
 });
 await test('seeded weighted shuffle is repeatable independent of candidate order, but explores with different seeds',()=>{
  const {mw}=rig(), pool=Array.from({length:20},(_,i)=>track(i+50,{source:'liked',liked:true}));
  const ranked=(ps,s)=>Array.from(mw.rank(ps,prof(),{seed:s,discovery:.3},[],8),x=>x.uri);
  const fixed=ranked(pool,'repeat-qa');assert.deepEqual(fixed,ranked(pool.slice().reverse(),'repeat-qa'));
  assert.equal(new Set(fixed).size,8);
  const picks=new Set(Array.from({length:40},(_,i)=>ranked(pool,'different-'+i)[0]));
  assert.ok(picks.size>=5,'weighted sampling must not lock to one or two tracks');
 });
 await test('novelty target is met, and all recent tracks stay out of the next wave',()=>{
  const {mw}=rig(), familiar=Array.from({length:30},(_,i)=>track(i+100,{source:'liked',liked:true})),
    unknown=Array.from({length:30},(_,i)=>track(i+200,{source:'discovery'}));
  const p=prof();p.recent=familiar.slice(0,8).map(x=>x.uri);p.tracks[familiar[9].uri]={banned:true};
  const excluded=new Set([familiar[10].uri,unknown[0].uri]);
  for(let i=0;i<12;i++){
    const picks=mw.rank([...familiar,...unknown],p,{seed:'mixture-'+i,discovery:.3},excluded,10);
    assert.equal(picks.length,10);
    assert.equal(picks.filter(x=>x.source==='discovery').length,3);
    assert.ok(picks.slice(0,5).some(x=>x.source==='discovery'),'first queued chunk should contain discovery');
    assert.equal(new Set(picks.map(x=>x.uri)).size,10);
    assert.ok(!picks.some(x=>p.recent.includes(x.uri)||p.tracks[x.uri]?.banned||excluded.has(x.uri)));
  }
 });
 await test('unheard tracks by familiar artists dominate the non-discovery part when available',()=>{
  const {mw}=rig(), liked=Array.from({length:24},(_,i)=>track(i+500,{source:'liked',liked:true}));
  const related=liked.map((x,i)=>track(i+550,{source:'artist',artist:x.artist,artistUri:x.artistUri}));
  const novel=Array.from({length:20},(_,i)=>track(i+600,{source:'discovery'}));
  const out=mw.rank([...liked,...related,...novel],prof(),{seed:'related-focus',discovery:.3},[],20);
  const newCount=out.filter(x=>x.source==='discovery').length, relatedCount=out.filter(x=>x.source==='artist').length, replayCount=out.filter(x=>x.liked).length;
  assert.equal(newCount,6);assert.ok(relatedCount>replayCount&&relatedCount>=8,'should prefer unheard catalog tracks from liked artists over repeats');
 });
 await test('positive feedback raises selection probability rather than forcing one fixed song',()=>{
  const {mw}=rig(), a=track(310,{source:'history'}), b=track(311,{source:'history'});
  const p=prof();p.tracks[a.uri]={score:4,liked:true,plays:2};p.tracks[b.uri]={score:-3,skips:3};
  const trials=180;
  const hits=(profile)=>Array.from({length:trials},(_,i)=>mw.rank([a,b],profile,{seed:'weights-'+i,discovery:0},[],1)[0].uri).filter(x=>x===a.uri).length;
  const baseline=hits(prof()), weighted=hits(p);
  assert.ok(baseline>=trials*.25&&baseline<=trials*.75,'equal signals should have roughly balanced chances');
  assert.ok(weighted>baseline+trials*.15,'positive feedback should improve selection frequency');
 });
 await test('100% Discovery rejects every familiar track, even duplicate source variants, without backfilling',()=>{
   const {mw}=rig(), p=prof();
   p.tracks[uri(701)]={};p.tracks[uri(702)]={score:1,plays:2};
   p.recent=[uri(703)];
   const familiar=[track(704,{liked:true}),track(705,{known:true}),track(706,{source:'liked'}),track(707,{source:'saved'}),track(708,{source:'library'}),track(709,{source:'top'}),track(710,{source:'recent'}),track(711,{source:'history'}),track(712,{source:'context'}),track(713,{source:'current'}),track(714,{source:'queue'}),track(715,{source:'user-playlist'}),track(716,{source:'playlist'}),track(717,{source:'own-playlist'}),track(718,{source:'liked'}),track(718,{source:'discovery'})];
   const pool=[track(700),track(701),track(702),track(703),...familiar,track(720,{source:'artist'}),track(721,{source:'discovery'})];
   const out=mw.rank(pool,p,{discovery:1,seed:'strict-regression'},new Set([uri(700)]),50);
   assert.deepEqual(Array.from(out,x=>x.uri).sort(),[uri(720),uri(721)]);
   assert.equal(mw.rank(familiar,p,{discovery:1,seed:'strict-empty'},[],40).length,0);
 });
 await test('rank explanations and bundled interface strings are in English',()=>{
  const {mw}=rig();const p=prof();p.tracks[uri(402)]={score:2,plays:2};p.artists[artistURI(403)]={score:5};
  const c=[track(401,{liked:true}),track(402),track(403),track(404,{source:'history'}),track(405,{source:'queue'}),track(406,{source:'playlist'}),track(407)];
  const out=mw.rank(c,p,{seed:'language-qa',discovery:.3},[],c.length);
  assert.equal(out.length,c.length);
  assert.ok(out.every(t=>typeof t.reason==='string'&&/[A-Za-z]/.test(t.reason)&&!/\p{Script=Cyrillic}/u.test(t.reason)));
  for(const file of ['ui.js','main.js','queue.js']){
    const src=fs.readFileSync(path.join(root,'src',file),'utf8');
    assert.ok(!/\p{Script=Cyrillic}/u.test(src), file+' has non-English labels');
  }
 });
 await test('metadata normalizer preserves Spotify track/name + artist; rejects non-tracks',()=>{
  const {mw}=rig(), c=mw.sources.normalize(raw(25),'saved');assert.equal(c.uri,uri(25));assert.equal(c.name,'Test track 25');assert.equal(c.artist,'Test artist 25');
  for(const invalid of [null,{}, {uri:'spotify:ad:bad'}, {type:'episode',uri:'spotify:episode:'+fixtureID(2)}])assert.equal(mw.sources.normalize(invalid,'test'),null);
 });
 await test('offline fixture candidate collection has a real fallback, metadata requests only',async()=>{
  const {mw,violations}=rig(), c=await mw.sources.collect(prof(),{discovery:.3});assert.ok(Array.isArray(c));assert.ok(c.length>0,'must at least use current/queue fixture');assert.ok(c.every(x=>/^spotify:track:[A-Za-z0-9]{22}$/.test(x.uri)));assert.deepEqual(violations,[]);
 });
 await test('100% Discovery indexes every page of saved tracks and nested playlist membership',async()=>{
   const {mw,Spicetify,violations}=rig();const seen=[], lp='spotify:playlist:'+fixtureID(801), qp='spotify:playlist:'+fixtureID(802);
   const likes=Array.from({length:187},(_,i)=>raw(1000+i));
   const playlist=Array.from({length:231},(_,i)=>raw(2000+i));
   const nested=Array.from({length:109},(_,i)=>raw(3000+i));
   // An unavailable playlist track can still be a known member when it appears
   // without rich metadata and reappears as a playable candidate in catalog search.
   playlist[220]={uri:uri(2220),is_playable:false};
   const candidateIds=[1109,1186,2001,2220,3108,9991,9992];
   function page(rows,o){
     const offset=Number(o?.offset)||0,limit=Math.min(50,Number(o?.limit)||50);
     return {items:rows.slice(offset,offset+limit),offset,limit,total:rows.length,totalCount:rows.length,totalLength:rows.length};
   }
   Spicetify.Platform.LibraryAPI.getTracks=async o=>{seen.push(['liked',o?.offset||0]);return page(likes,o)};
   const roots=[{uri:lp,type:'playlist',name:'Fixture playlist'},{type:'folder',items:[{uri:qp,type:'playlist',name:'Nested fixture'}]}];
   Spicetify.Platform.RootlistAPI={getContents:async o=>{seen.push(['roots',o?.offset||0]);return page(roots,o);}};
   Spicetify.Platform.PlaylistAPI.getContents=async (u,o)=>{seen.push([u,o?.offset||0]);return page(u===lp?playlist:u===qp?nested:[],o)};
   const get=Spicetify.CosmosAsync.get;Spicetify.CosmosAsync.get=async u=>String(u).includes('/search')?{tracks:{items:candidateIds.map(raw),total:candidateIds.length}}:get(u);
   const out=await mw.sources.collect(prof(),{discovery:1});
   const actual=Array.from(out,x=>x.uri);
   for(const id of candidateIds.slice(0,5))assert.ok(!actual.includes(uri(id)),'Known exact track appeared: '+id);
   for(const id of candidateIds.slice(5))assert.ok(actual.includes(uri(id)),'Unheard candidate lost: '+id);
   assert.ok(seen.some(([k,o])=>k==='liked'&&o>0),'must scan beyond initial liked tracks');
   assert.ok(seen.some(([k,o])=>k===lp&&o>0),'must scan beyond initial playlist page');
   assert.ok(seen.some(([k,o])=>k===qp&&o>0),'must traverse nested folder and page its playlist');
   assert.ok(mw.sources.strictStatus===null||mw.sources.strictStatus==='', 'successful full verification must have no error status');
   assert.deepEqual(violations,[]);
 });
 await test('100% Discovery fails closed if any playlist membership cannot be verified',async()=>{
   const {mw,Spicetify}=rig(), lp='spotify:playlist:'+fixtureID(811);
   const available={items:[raw(900)],total:1,totalCount:1,offset:0};
   Spicetify.Platform.LibraryAPI.getTracks=async()=>available;
   Spicetify.Platform.RootlistAPI={getContents:async()=>({items:[{uri:lp,type:'playlist',name:'Fixture private playlist'}],total:1,totalCount:1,offset:0})};
   const deny=async()=>{throw Object.assign(new Error('Forbidden'),{status:403});};
   Spicetify.Platform.PlaylistAPI.getContents=deny;
   const get=Spicetify.CosmosAsync.get;Spicetify.CosmosAsync.get=async u=>String(u).includes('/playlists/')?deny():get(u);
   const out=await mw.sources.collect(prof(),{discovery:1});
   assert.equal(out.length,0,'never return unverifiable tracks if any list cannot be checked');
   assert.equal(typeof mw.sources.strictStatus,'string');assert.ok(mw.sources.strictStatus.length>0);
   assert.ok(/[A-Za-z]/.test(mw.sources.strictStatus)&&!/\p{Script=Cyrillic}/u.test(mw.sources.strictStatus),'explain the failure in English');
 });
 await test('100% Discovery does not accept a repeated/truncated page as a complete known-track index',async()=>{
   const {mw,Spicetify}=rig();const repeated=Array.from({length:50},(_,i)=>raw(8000+i));
   Spicetify.Platform.LibraryAPI.getTracks=async o=>({items:repeated,offset:0,limit:50,total:400,totalCount:400});
   Spicetify.Platform.RootlistAPI={getContents:async()=>({items:[],total:0,offset:0})};
   const get=Spicetify.CosmosAsync.get;Spicetify.CosmosAsync.get=async u=>{
     if(String(u).includes('/me/tracks'))throw Object.assign(new Error('Forbidden'),{status:403});
     return get(u);
   };
   const out=await mw.sources.collect(prof(),{discovery:1});
   assert.equal(out.length,0);
   assert.ok(mw.sources.strictStatus,'incomplete coverage must have an explanatory status');
 });
 await test('feedback votes persist locally; banned tracks cannot be recommended; reset clears preference',()=>{
  const {mw,store,violations}=rig(), t=track(31);mw.feedback.load();mw.feedback.vote(t,'like');mw.feedback.save();
  let p=mw.feedback.get();assert.ok(p.tracks[t.uri]?.liked||p.tracks[t.uri]?.score>0);assert.ok(store.size>0,'local state persisted');
  mw.feedback.vote(t,'ban');assert.ok(mw.feedback.get().tracks[t.uri]?.banned);assert.equal(mw.rank([t],mw.feedback.get(),{},[],2).length,0);
  mw.feedback.reset();assert.equal(!!mw.feedback.get().tracks[t.uri]?.banned,false);assert.deepEqual(violations,[]);
 });
 await test('feedback start/stop is idempotent; no residual player listeners',()=>{
  const {mw,listeners}=rig();mw.feedback.load();mw.feedback.start();const count=()=>[...listeners.values()].reduce((n,s)=>n+s.size,0);const n=count();assert.ok(n>0);mw.feedback.start();assert.equal(count(),n);mw.feedback.stop();mw.feedback.stop();assert.equal(count(),0);
 });
 await test('full listens and early transitions change preferences; seek/pause/ad do not masquerade as a vote',()=>{
   const run=(kind)=>{
     const {mw,Spicetify,sim,emit}=rig();mw.feedback.start();
     function tick(n){for(let i=0;i<n;i++){sim.ms+=1000;sim.pos+=1000;emit('onprogress')}}
     tick(kind==='full'?151:6);
     if(kind==='seek') {sim.pos=179000;sim.ms+=250;emit('onprogress');}
     if(kind==='pause'){sim.playing=false;emit('onplaypause');}
     sim.pos=0;Spicetify.Player.data.item=kind==='ad'?{uri:'spotify:ad:fixture'}:item(18);
     emit('songchange');mw.feedback.stop();return mw.feedback.get().tracks[uri(1)];
   };
   assert.equal(run('full').plays,1);assert.equal(run('early').skips,1);
   for(const k of ['seek','pause','ad']){const r=run(k);assert.equal(r?.skips||0,0);assert.equal(r?.plays||0,0);}
 });
 await test('queue handles valid track URIs, no duplicates/ads/deliberate user queue removal',async()=>{
  const {mw,queue,calls,violations,Spicetify}=rig();assert.equal(mw.queue.current()?.uri,uri(1));assert.ok(mw.queue.excluded().has(uri(1)));
  queue.push({contextTrack:item(70)});const before=queue[0], out=await mw.queue.enqueue([track(1),track(70),track(71),track(71),track(72),{uri:'spotify:ad:bad'}]);assert.equal(out,2);
  assert.deepEqual(calls.filter(x=>x[0]==='add').map(x=>x[1]),[uri(71),uri(72)]);assert.equal(queue[0],before);assert.deepEqual(violations,[]);assert.ok(Spicetify.Player.data.item);
 });
 await test('ads and explicit skip restrictions are respected; Start preserves earlier user entries',async()=>{
  const r=rig(), {mw,Spicetify,calls,queue}=r;queue.push({contextTrack:item(77)});
  await mw.queue.start([track(82),track(83)]);assert.equal(queue[0].contextTrack.uri,uri(77));assert.ok(!calls.some(x=>['play','next'].includes(x[0])));
  Spicetify.Player.data.item={uri:'spotify:ad:fixture'};await assert.rejects(mw.queue.next());
  Spicetify.Player.data.item=item(1);Spicetify.Player.data.restrictions={canSkipNext:false};await assert.rejects(mw.queue.next());
  assert.ok(!calls.some(x=>x[0]==='next'));
 });
 await test('crossing into strict discovery during an in-flight regular fill discards the stale result',async()=>{
   const {mw,ctx,calls}=rig(), requests=[], states=[];
   let completeOld;
   const oldJob=new Promise(resolve=>{completeOld=resolve;});
   const normalize=mw.sources.normalize;
   mw.sources={normalize,strictStatus:null,collect:async(_p,cfg)=>{
     requests.push(cfg.discovery);
     return cfg.discovery>=.999?[track(9999,{source:'discovery'})]:oldJob;
   }};
   mw.ui={mount(){},update:s=>states.push(s),destroy(){}};
   new vm.Script(fs.readFileSync(path.join(root,'src','main.js'),'utf8'),{filename:'main.js'}).runInContext(ctx);
   const first=mw.app.start();
   assert.ok(requests.length===1&&requests[0]<.999);
   mw.app.setDiscovery(1);
   completeOld([track(9998,{source:'liked',liked:true})]);
   await first;
   // Let the generation-change continuation and serialized queue operation finish.
   await new Promise(resolve=>setImmediate(resolve));
   await new Promise(resolve=>setImmediate(resolve));
   assert.deepEqual(requests,[.3,1]);
   assert.ok(!calls.some(x=>x[0]==='add'&&x[1]===uri(9998)),'cancelled pre-strict batch leaked into the queue');
   assert.ok(calls.some(x=>x[0]==='add'&&x[1]===uri(9999)),'fresh strict batch was not queued');
   assert.ok(states.at(-1).upcoming.every(x=>x.uri!==uri(9998)),'stale recommendation still shown in strict preview');
   mw.app.destroy();
 });
 await test('Start during an in-flight preview is not dropped and eventually queues recommendations',async()=>{
   const {mw,ctx,calls}=rig(), requests=[], states=[];
   const normalize=mw.sources.normalize;
   let finishPreview;
   const deferred=new Promise(resolve=>{finishPreview=resolve;});
   mw.sources={normalize,strictStatus:null,collect:async(_p,cfg)=>{
     requests.push(cfg.discovery);
     return requests.length===1?deferred:[track(9901)];
   }};
   mw.ui={mount(){},update:s=>states.push(s),destroy(){}};
   new vm.Script(fs.readFileSync(path.join(root,'src','main.js'),'utf8'),{filename:'main.js'}).runInContext(ctx);
   const preview=mw.app.refresh();assert.ok(states.at(-1).loading);
   const start=mw.app.start();
   finishPreview([track(9900)]);
   await Promise.all([preview,start]);await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
   assert.ok(calls.some(x=>x[0]==='add'&&(x[1]===uri(9900)||x[1]===uri(9901))),'Start intent was silently discarded while preview was pending');
   assert.equal(states.at(-1).active,true);assert.equal(states.at(-1).loading,false);
   mw.app.destroy();
 });
 await test('optional feedback initialization failure does not leave Start silently stuck',async()=>{
   const {mw,ctx,calls}=rig(), states=[];
   const normalize=mw.sources.normalize;
   mw.sources={normalize,strictStatus:null,collect:async()=>[track(9920)]};
   mw.feedback.start=()=>{throw new Error('Synthetic feedback API incompatibility');};
   mw.ui={mount(){},update:s=>states.push(s),destroy(){}};
   new vm.Script(fs.readFileSync(path.join(root,'src','main.js'),'utf8'),{filename:'main.js'}).runInContext(ctx);
   await mw.app.start();
   assert.ok(calls.some(x=>x[0]==='add'&&x[1]===uri(9920)),'optional feedback failure must not block queue');
   assert.equal(states.at(-1).loading,false);
   assert.equal(states.at(-1).active,true);
   mw.app.destroy();
 });
 await test('strict Start gives a clear terminal status when membership fails or the unknown pool is empty',async()=>{
   const message='Could not completely read playlist from Spotify. Strict discovery is paused.';
   for(const strictStatus of [message,null]){
     const {mw,ctx,calls}=rig(), states=[];
     ctx.localStorage.setItem('mywave:settings:v1',JSON.stringify({discovery:1}));
     let finish;
     const checking=new Promise(resolve=>{finish=resolve;});
     let statusText='Checking saved songs and playlists (fixture 1/3).';
     mw.sources={normalize:mw.sources.normalize,get strictStatus(){return statusText},collect:async()=>checking};
     mw.ui={mount(){},update:s=>states.push(s),destroy(){}};
     new vm.Script(fs.readFileSync(path.join(root,'src','main.js'),'utf8'),{filename:'main.js'}).runInContext(ctx);
     const start=mw.app.start();
     mw.app.status();
     assert.ok(states.at(-1).loading&&states.at(-1).message.includes('fixture 1/3'),'show strict scan progress while waiting');
     statusText=strictStatus;finish([]);
     await start;
     const final=states.at(-1);
     assert.equal(final.active,false);
     assert.equal(final.loading,false);
     const detail=String(final.error||final.message||'');
     assert.ok(detail.length>10,'must explain why Start did not add tracks');
     if(strictStatus)assert.ok(detail.includes(message)||/playlist|library|verified/i.test(detail));
     else assert.ok(/new|unknown|fresh|recommend/i.test(detail));
     assert.ok(!calls.some(x=>x[0]==='add'||x[0]==='play'));
     mw.app.destroy();
   }
 });
 await test('unconfirmed native queue operation times out and does not permanently block Start or retry the same URIs',async()=>{
   const {mw,ctx,Spicetify,calls}=rig({timerCap:25}), states=[], attempts=[];
   const add=Spicetify.Platform.PlayerAPI.addToQueue;
   let hung=true, picks=[track(9950)];
   Spicetify.Platform.PlayerAPI.addToQueue=xs=>{
     attempts.push(...xs.map(x=>x.uri));
     return hung?new Promise(()=>{}):add(xs);
   };
   mw.sources={normalize:mw.sources.normalize,collect:async()=>picks,strictStatus:null};
   mw.ui={mount(){},update:s=>states.push(s),destroy(){}};
   new vm.Script(fs.readFileSync(path.join(root,'src','main.js'),'utf8'),{filename:'main.js'}).runInContext(ctx);
   const first=mw.app.start();
   const settled=await Promise.race([first.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),500))]);
   assert.equal(settled,true,'controller was left indefinitely loading by non-settling host API');
   assert.equal(states.at(-1).loading,false);
   assert.ok(states.at(-1).error||states.at(-1).message,'show queue failure clearly');
   assert.ok(mw.queue.excluded().has(uri(9950)),'unconfirmed write must be quarantined before retry');
   mw.app.stop();hung=false;
   assert.equal(await mw.queue.enqueue([track(9950)]),0);assert.equal(mw.queue.lastStatus,'quarantined');
   assert.deepEqual(attempts,[uri(9950)],'must not retry ambiguous write');
   picks=[track(9951)];
   await mw.app.start();
   assert.ok(calls.some(x=>x[0]==='add'&&x[1]===uri(9951)),'retry with a fresh track should work after timeout');
   assert.equal(states.at(-1).loading,false);
   mw.app.destroy();
 });
 await test('finished script loads from actual bundle, attaches controls but never plays on startup; cleanup removes listeners',()=>{
  const bundle=fs.readFileSync(path.join(root,'my-wave.js'),'utf8');
  for(const part of ['rank','sources','feedback','queue','ui','main']){
    const needle=fs.readFileSync(path.join(root,'src',part+'.js'),'utf8').trim();
    assert.ok(bundle.includes(needle),'Stale bundle: rebuild to include '+part+'.js');
  }
  const {ctx,calls,violations,listeners,registrations}=rig();new vm.Script(bundle,{filename:'my-wave.js'}).runInContext(ctx);assert.ok(bundle.length>3000);assert.equal(typeof ctx.__myWaveCleanup,'function');assert.ok(registrations.some(x=>/my wave/i.test(x.label)&&typeof x.action==='function'));assert.ok((listeners.get('songchange')?.size||0)>=1);assert.deepEqual(calls,[]);assert.deepEqual(violations,[]);ctx.__myWaveCleanup();assert.equal([...listeners.values()].reduce((n,s)=>n+s.size,0),0);
 });
 console.log(passed+' offline checks passed. No Spotify account, credentials, playback, or network used.');
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});