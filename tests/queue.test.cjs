const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname,'../src/queue.js'),'utf8');
const uri = i => 'spotify:track:' + String(i).padStart(22, '0');
const t = i => ({uri:uri(i),name:'Track '+i});
function setup(opts={}) {
  const item = 'item' in opts ? opts.item : t(1);
  const reports = {added:[], played:[], resumed:0, skipped:0};
  const Q = {track:item,nextTracks:(opts.queue||[]).map(i=>({contextTrack:t(i)}))};
  const P = {data:item?{item,restrictions:{canSkipNext:true},repeat:opts.repeat||0}:null,
    playUri:async id=>{reports.played.push(id);P.data={item:{uri:id}};Q.track=P.data.item},
    isPlaying:()=>opts.paused!==true, play:()=>{reports.resumed++},
    next:()=>{reports.skipped++},setRepeat:()=>{assert.fail('Repeat must not change')}};
  if(P.data && !opts.pauseFallback)P.data.isPaused=opts.paused===true;
  const S = {Player:P,Queue:Q,addToQueue: async rows => {
    reports.added.push(...rows.map(x=>x.uri));
    Q.nextTracks.push(...rows.map(contextTrack=>({contextTrack})));
  }};
  const MW={sources:{normalize:(row,source)=>({...row,source})}};
  vm.runInNewContext(src,{Spicetify:S,MW,
    setTimeout:(fn,ms)=>setTimeout(fn,ms===10000?25:ms),clearTimeout});
  return {S,P,Q,W:MW.queue,reports};
}
(async()=>{
  let a=setup({queue:[2]});
  assert.equal(a.W.current().uri,uri(1));
  assert(a.W.excluded().has(uri(2)));
  assert.equal(await a.W.start([t(1),t(2),t(3),t(3),...Array.from({length:8},(_,i)=>t(i+4))]),5);
  assert.deepEqual(Array.from(a.W.lastAdded),[3,4,5,6,7].map(uri));
  assert.equal(a.reports.played.length,0);
  assert.equal(a.Q.nextTracks[0].contextTrack.uri,uri(2));
  assert.equal(await a.W.enqueue([t(8)]),0);
  assert.equal(a.W.lastStatus,'full');
  a.P.data.item=t(3);a.Q.nextTracks=a.Q.nextTracks.filter(v=>v.contextTrack.uri!==uri(3));
  assert.equal(await a.W.enqueue([t(8)]),1);

  a=setup({item:null});assert.equal(await a.W.start([t(21),t(22)]),2);
  assert.deepEqual(a.reports.played,[uri(21)]);
  assert.equal(a.Q.nextTracks[0].contextTrack.uri,uri(22));

  a=setup({paused:true,pauseFallback:true,repeat:2});a.S.Platform={PlayerAPI:{
    resume:async()=>{a.reports.resumed++},
    addToQueue:async rows=>{a.reports.added.push(...rows.map(x=>x.uri)); a.Q.nextTracks.push(...rows);}
  }};
  await a.W.start([t(7)]);assert.equal(a.reports.resumed,1);assert.equal(a.P.data.repeat,2);
  assert.equal(await a.W.start([t(7)]),0);assert.equal(a.W.lastStatus,'resumed');
  a.P.data.restrictions.canResume=false; await a.W.start([t(7)]);assert.equal(a.reports.resumed,2);

  a=setup();
  assert.deepEqual(await Promise.all([a.W.enqueue([t(7)]),a.W.enqueue([t(7)])]),[1,0]);
  await a.W.next();assert.equal(a.reports.skipped,1);
  a.P.data.restrictions.canSkipNext=false;
  await assert.rejects(a.W.next(),/cannot be skipped/);assert.equal(a.reports.skipped,1);
  a=setup({item:{uri:'spotify:ad:123',type:'ad'}});await assert.rejects(a.W.next());
  assert.equal(a.W.current(),null);await a.W.start([t(4)]);assert.equal(a.reports.played.length,0);

  a=setup();const add=a.S.addToQueue;
  a.S.addToQueue=()=>new Promise(()=>{});
  await assert.rejects(a.W.enqueue([t(50)]),/did not confirm/);
  assert(a.W.excluded().has(uri(50)));assert.equal(a.W.pending().size,0);
  a.S.addToQueue=add; assert.equal(await a.W.enqueue([t(50)]),0);
  assert.equal(a.W.lastStatus,'quarantined');
  assert.equal(await a.W.enqueue([t(51)]),1);
  assert.deepEqual(a.reports.added,[uri(51)]);
  // Host may settle late; the native queue, not a second mutation, is authoritative.
  a.Q.nextTracks.push({contextTrack:t(50)});assert(a.W.pending().has(uri(50)));
  assert.equal(await a.W.enqueue([t(50)]),0);

  a=setup();a.S.addToQueue=undefined;
  await assert.rejects(a.W.enqueue([t(3)]),/queue API/);
  a.S.Platform={PlayerAPI:{addToQueue:async rows=>a.Q.nextTracks.push(...rows)}};
  assert.equal(await a.W.enqueue([t(3)]),1);
  a=setup();a.S.addToQueue=()=>{};await assert.rejects(a.W.enqueue([t(7)]),/did not confirm/);
  assert(a.W.excluded().has(uri(7)));
  assert.equal(a.W.pending().size,0);
  console.log('PASS queue: safe ordering, duplicate guards, full status, paused resume fallback, repeat preservation, timeouts, quarantine, late observation.');
})().catch(e=>{console.error(e);process.exitCode=1});

