"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs=require("node:fs"), vm=require("node:vm"), path=require("node:path");
const file=fs.readFileSync(path.resolve(__dirname,"../src/sources.js"),"utf8");
const uri=(n,k="track")=>"spotify:"+k+":"+String(n).padStart(22,"0");
const track=(n,name="Simulated road",artist="Signal")=>({uri:uri(n),name,artists:[{uri:uri(9,"artist"),name:artist}],duration_ms:182000});
const init=(S={})=>vm.runInNewContext("const MW={};\n"+file+"\nMW.sources;",{Spicetify:S,setTimeout,clearTimeout,Promise,Date});
test("canonical metadata, unavailable items and unsafe images",()=>{
 const mod=init();const t=mod.normalize({track:{...track(2),album:{name:"Demo",images:[{url:"https://example.invalid/pixel"}]}}},"liked");
 assert.equal(t.artist,"Signal");assert.equal(t.durationMs,182000);assert.equal(t.liked,true);assert.equal(t.image,"");
 assert.equal(mod.normalize({...track(1),is_playable:false}),null);
 assert.equal(mod.normalize({...track(1),uri:uri(1,"episode")}),null);
 assert.equal(mod.normalize({uri:uri(1)}),null);
 assert.equal(mod.normalize({contextTrack:{uri:uri(1),metadata:{title:"Mock",artist_name:"Lab","collection.in_collection":"true"}}}).liked,true);
});
test("native fallback works with no catalog services",async()=>{
 const n=init({Player:{data:{item:track(1),previousItems:[track(2)],nextItems:[track(3)]}},
 Platform:{LibraryAPI:{getTracks:async()=>({items:[track(1),track(4)]})}}});
 const rows=await n.collect({},{});assert.deepEqual(Array.from(rows,t=>t.uri).sort(),[1,2,3,4].map(n=>uri(n)).sort());
 assert.equal(rows.find(t=>t.uri===uri(1)).source,"liked");
});
test("artist graph and catalog discover tracks; same inputs are cached",async()=>{
 let calls=0;const likes={...track(1),artists:[...track(1).artists,{name:"Guest",uri:uri(8,"artist")}]};
 const n=init({Player:{data:{item:likes}},Platform:{LibraryAPI:{getTracks:async()=>({items:[likes]})}},
 CosmosAsync:{get:async url=>{calls++;assert.ok(url.startsWith("https://api.spotify.com/v1/"));
 if(url.includes("/me/top/artists?"))return {items:[{name:"Signal",genres:["synthpop"]}]};
 if(url.includes("/search?"))return {tracks:{items:[track(url.includes("genre")?5:6)]}};
 return {items:[]};}},
 GraphQL:{Definitions:{queryArtistOverview:{}},Request:async(_,{uri:u})=>{calls++;
 const r={discography:{topTracks:{items:[{track:track(u===uri(9,"artist")?7:8)}]}}};if(u===uri(9,"artist"))r.relatedContent={relatedArtists:{items:[{uri:uri(10,"artist")}]}};
 return {data:{artistUnion:r}};}}});
 const rows=await n.collect({},{});assert.ok(rows.some(t=>t.source==="discovery"));assert.ok(rows.some(t=>t.uri===uri(8)));
 const count=calls;await n.collect({},{});assert.equal(calls,count);
});
test("errors and rate limiting still allow local queue metadata",async()=>{
 let calls=0;const n=init({Player:{data:{item:track(9)}},CosmosAsync:{get:async()=>{calls++;throw {status:429};}}});
 const r=await n.collect({},{});assert.equal(r.length,1);const after=calls;await n.collect({},{});assert.equal(calls,after);
});

test("personalized mixes come only from client-accessible generated playlists",async()=>{
 const uri2=n=>uri(n,"playlist");
 const reads=[];const library=()=>({items:[
  {uri:uri2(1),owner:{id:"spotify"},name:"Daily Mix 1"},
  {type:"folder",items:[
    {uri:uri2(2),owner:{uri:"spotify:user:spotify"},name:"Открытия недели"},
    {uri:uri2(3),owner:{id:"ordinary-user"},name:"Daily Mix 7"},
    {uri:uri2(4),owner:{id:"spotify"},name:"Ordinary chart"}
  ]}
 ]});
 const S={Platform:{RootlistAPI:{getContents:async()=>library()},PlaylistAPI:{getContents:async uri=>{
  reads.push(uri);return {items:[track(800+reads.length)]};}},LibraryAPI:{getTracks:async()=>({items:[track(1)]})}}};
 const n=init(S);
 const rows=await n.collect({}, {discovery:1});
 assert.ok(rows.some(t=>t.source==="playlist-discovery"));
 assert.deepEqual(reads.sort(),[uri2(1),uri2(2)].sort());
 assert(!reads.includes(uri2(3)));
 const zero=init(S),prev=reads.length;
 await zero.collect({}, {discovery:0}); assert.equal(reads.length,prev);
});
test("seed rotation accumulates fresh candidates and respects account switch",async()=>{
 let now=123456789, ns="test-A", search=0;
 class FakeDate extends Date{static now(){return now;}}
 const S={Platform:{LocalStorageAPI:{get namespace(){return ns}},LibraryAPI:{getTracks:async()=>({items:
  Array.from({length:8},(_,i)=>({...track(i+1,"Familiar "+i,"Artist "+i),artists:[{name:"Artist "+i,uri:uri(80+i,"artist")}] }))})}},
  CosmosAsync:{get:async url=>{
    if(url.includes("/search?"))return {tracks:{items:[track(100+(++search),"New catalog "+search,"Other artist")]}};
    return {items:[]};
  }}};
 const n=vm.runInNewContext("const MW={};\n"+file+"\nMW.sources;",{Spicetify:S,setTimeout,clearTimeout,Promise,Date:FakeDate});
 const first=await n.collect({}, {discovery:.7});
 const a=first.filter(t=>t.source==="artist").map(t=>t.uri);
 now+=76000;
 const second=await n.collect({}, {discovery:.7});
 const b=second.filter(t=>t.source==="artist").map(t=>t.uri);
 assert.ok(b.length>a.length);
 assert.ok(a.every(x=>b.includes(x)));
 ns="test-B";
 const third=await n.collect({}, {discovery:.7});
 assert.ok(third.filter(t=>t.source==="artist").every(t=>!b.includes(t.uri)));
});
test("catalog top and recent tracks are used even without any liked songs",async()=>{
 const S={CosmosAsync:{get:async url=>{
   if(url.includes("/me/top/tracks"))return {items:[track(1)]};
   if(url.includes("/me/top/artists"))return {items:[{name:"Signal",uri:uri(9,"artist"),genres:["synthpop"]}]};
   if(url.includes("/me/player/recently-played"))return {items:[{track:track(2)}]};
   if(url.includes("genre"))return {tracks:{items:[track(3,"Fresh","Another")]}};
   if(url.includes("/search?"))return {tracks:{items:[track(4,"More","Signal")]}};
   return {items:[]};
 }}};
 const rows=await init(S).collect({}, {discovery:.6});
 assert.equal(rows.find(t=>t.uri===uri(1)).source,"top");
 assert.equal(rows.find(t=>t.uri===uri(2)).source,"history");
 assert.equal(rows.find(t=>t.uri===uri(3)).source,"discovery");
 assert.equal(rows.find(t=>t.uri===uri(4)).source,"artist");
});