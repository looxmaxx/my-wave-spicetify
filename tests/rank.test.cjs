"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const MW = {};
new Function("MW", fs.readFileSync(path.join(__dirname,"../src/rank.js"),"utf8"))(MW);
const id = i => "spotify:track:"+String(i).padStart(22,"0");
const tr = (i,a="Artist "+i,extra={}) => ({uri:id(i),artist:a,name:"Track "+i,album:"Release",source:"discovery",...extra});
const s = (d=.3,seed="test") => ({discovery:d,now:1700000000000,seed});
const order=rows=>rows.map(x=>x.uri);
test("filters every recent, current, queued, banned, nontrack and duplicate; no mutation",()=>{
 const pool=[tr(1),tr(2),tr(2,"Artist 2",{liked:true}),tr(3),tr(4),tr(5),tr(6),tr(7),tr(8),tr(30),null,{uri:"spotify:episode:123"},{uri:"spotify:local:abc"}];
 const recent=[1,5,6,7,8,9,10,11,12,13,14,30].map(id);
 const p={recent,tracks:{[id(3)]:{banned:true}}};
 const snapshot=JSON.stringify([pool,p]);
 const result=MW.rank(pool,p,s(),new Set([id(4),id(9)]));
 assert.deepEqual(order(result),[id(2)]);
 assert.equal(result[0].liked,true);
 assert.equal(JSON.stringify([pool,p]),snapshot);
 assert.notStrictEqual(result[0],pool[1]);
});
test("same seed, same result even reversing equal-score candidate order; different seed changes it",()=>{
 const pool=Array.from({length:64},(_,i)=>tr(i,undefined,{source:"liked",liked:true}));
 const a=MW.rank(pool,{},s(0,918),[],12);
 const b=MW.rank(pool.slice().reverse(),{},s(0,918),[],12);
 assert.deepEqual(a,b);
 assert.notDeepEqual(order(a),order(MW.rank(pool,{},s(0,919),[],12)));
 assert.notDeepEqual(order(a),order(pool.slice(0,12)));
});
test("independent weighted draws don't lock onto the start of Liked Songs",()=>{
 const pool=Array.from({length:48},(_,i)=>tr(i,undefined,{source:"liked",liked:true}));
 const uniqueFirsts=new Set(), patterns=new Set();
 for(let seed=0;seed<128;seed++){
  const batch=MW.rank(pool,{},s(0,seed),[],8);
  uniqueFirsts.add(batch[0].uri);
  patterns.add(order(batch).join("|"));
  assert.equal(new Set(order(batch)).size,8);
 }
 assert.ok(uniqueFirsts.size>=30,uniqueFirsts.size);
 assert.ok(patterns.size>=120,patterns.size);
});
test("positive feedback and liked tracks have higher chance than skips and explicit dislike",()=>{
 const pool=[tr(1,undefined,{liked:true,source:"liked"}),tr(2,undefined,{liked:true,source:"liked"}),
 tr(3,undefined,{source:"history"}),tr(4,undefined,{source:"history"})];
 const p={tracks:{[id(2)]:{score:-4,skips:3,vote:-1},[id(3)]:{score:4,plays:2},[id(4)]:{score:-3,skips:3}}};
 const hits=Object.create(null);
 for(let seed=0;seed<512;seed++){
   const r=MW.rank(pool,p,s(0,seed),[],1)[0];
   hits[r.uri]=(hits[r.uri]||0)+1;
   assert.equal(typeof r.reason,"string");
 }
 assert.ok(hits[id(1)]>3*(hits[id(2)]||0),JSON.stringify(hits));
 assert.ok(hits[id(3)]>3*(hits[id(4)]||0),JSON.stringify(hits));
 const forced=MW.rank([pool[1]],p,s(0),[],1)[0];
 assert.equal(forced.reason,"Lower-priority library track");
});
test("balanced default mix: 30% new artists and mostly unheard tracks; first 5 contain discovery",()=>{
 const favorites=Array.from({length:30},(_,i)=>tr(i,"Artist "+i,{source:"liked",liked:true}));
 const related=Array.from({length:30},(_,i)=>tr(100+i,"Artist "+i,{source:"artist"}));
 const novel=Array.from({length:30},(_,i)=>tr(200+i,"New "+i,{source:"discovery"}));
 const candidates=[...favorites,...related,...novel];
 for(let seed=0;seed<64;seed++){
  const r=MW.rank(candidates,{},s(.3,seed),[],10);
  assert.equal(r.filter(t=>t.source==="discovery").length,3);
  assert.equal(r.filter(t=>t.source==="artist").length,5);
  assert.equal(r.filter(t=>t.source==="liked").length,2);
  assert.ok(r.slice(0,5).some(t=>t.source==="discovery"));
  assert.ok(r.slice(0,5).some(t=>t.source==="artist"));
 }
 const r=MW.rank(candidates,{},s(1),[],10);assert.ok(r.every(t=>t.source!=="liked"));
 assert.ok(r.some(t=>t.source==="artist")); assert.ok(r.some(t=>t.source==="discovery"));
 const f=MW.rank(candidates,{},s(0),[],10);assert.ok(f.every(t=>t.source!=="discovery"));
});
test("avoids two recent artists while alternatives exist in the category",()=>{
 const pool=[tr(1,"Ada"),tr(2,"Ada"),tr(3,"Ada"),tr(4,"Bea"),tr(5,"Cam")];
 for(let seed=0;seed<32;seed++){
  const r=MW.rank(pool,{},s(.5,seed),[],5);
  assert.deepEqual(new Set(r.slice(0,3).map(t=>t.artist)),new Set(["Ada","Bea","Cam"]));
 }
});
test("strong recency penalty outside recent list; reasons identify related artist",()=>{
 const artist="spotify:artist:0000000000000000000001";
 const source=[tr(1,"Favorite",{artistUri:artist}),tr(2),tr(3,"Other")];
 const p={tracks:{[id(2)]:{plays:3,lastPlayed:1700000000000},[id(3)]:{plays:3,lastPlayed:1690000000000}},
 artists:{[artist]:{score:8}}};
 const counts=Object.create(null);
 for(let seed=0;seed<256;seed++){
  const result=MW.rank(source.slice(1),p,s(0,seed),[],1);
  counts[result[0].uri]=(counts[result[0].uri]||0)+1;
 }
 assert.ok(counts[id(3)]>3*(counts[id(2)]||0),JSON.stringify(counts));
 assert.equal(MW.rank(source,p,s(0),[],3).find(x=>x.uri===id(1)).reason,"New track from a familiar artist");
});
test("discovery mode respects capacity and never loops recent songs even with small library",()=>{
 assert.deepEqual(MW.rank(null),[]); assert.deepEqual(MW.rank([tr(1)],{recent:[id(1)]}),[]);
 assert.deepEqual(MW.rank([tr(1)],{},s(),[],0),[]);
 assert.equal(MW.rank([tr(1),tr(2)],null,s(0),[],10).length,2);
 assert.equal(MW.rank([tr(1),tr(2)],{recent:[id(1),id(2)]},s(0),[],10).length,0);
 const r=MW.rank([tr(1,"New",{source:"playlist-discovery"})],{},s(),[],10);
 assert.equal(r[0].reason,"New artist from your Spotify mix");
});

test("100% discovery rejects all known evidence, even a deceptively new duplicate, and never backfills",()=>{
 const banned=tr(1), liked=tr(2,undefined,{liked:true,source:"discovery"}), known=tr(3,undefined,{known:true});
 const knownTags=["liked","saved","top","history","recent","current","context","queue","library","user-playlist","playlist","own-playlist","collection","recently-played"];
 const knownSources=knownTags.map((source,i)=>tr(10+i,undefined,{source}));
 const duplicate=tr(70,"Hidden Favorite",{source:"discovery"}), otherVariant={...duplicate,source:"user-playlist"};
 const emptyRecord=tr(71), heard=tr(72), feedback=tr(73), disliked=tr(74), queued=tr(75), recent=tr(76);
 const newRelated=tr(90,"Familiar Artist",{source:"artist"});
 const newArtist=tr(91,"New",{source:"playlist-discovery"});
 const candidates=[banned,liked,known,...knownSources,duplicate,otherVariant,emptyRecord,heard,feedback,disliked,queued,recent,newRelated,newArtist];
 const p={recent:[recent.uri],tracks:{[banned.uri]:{banned:true},[emptyRecord.uri]:{},[heard.uri]:{plays:3},[feedback.uri]:{vote:1},[disliked.uri]:{skips:1}}};
 for(const d of [1,.999]){
  for(let seed=0;seed<32;seed++){
   const r=MW.rank(candidates,p,s(d,seed),[queued.uri],25);
   assert.deepEqual(order(r).sort(),[newRelated.uri,newArtist.uri].sort());
   assert.deepEqual(order(r),order(MW.rank(candidates.slice().reverse(),p,s(d,seed),[queued.uri],25)));
  }
  assert.deepEqual(MW.rank(candidates.filter(x=>x!==newRelated&&x!==newArtist),p,s(d),[queued.uri],25),[]);
 }
});
