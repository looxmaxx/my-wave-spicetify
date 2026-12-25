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
 const rows=await n.collect({}, {discovery:.8});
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

test("strict discovery excludes all liked and nested playlist tracks, including alternate releases",async()=>{
 const pu=n=>uri(n,"playlist");
 const pg=(rows,{offset,limit})=>({items:rows.slice(offset,offset+limit),offset,totalLength:rows.length});
 const liked=Array.from({length:208},(_,i)=>track(1000+i,"Liked "+i));
 const known=Array.from({length:217},(_,i)=>track(2000+i,"Known "+i));known[216]={...track(2216,"Playlist unique"),isPlayable:false};
 const roots={items:[{type:"playlist",uri:pu(1)},{type:"folder",items:[{type:"folder",items:[{type:"playlist",uri:pu(2)}]}]}],totalItemCount:4};
 const pages=[];
 const S={Player:{data:{item:track(4,"Current"),previousItems:[track(5,"Prev")],nextItems:[track(6,"Queue")]}},
 Platform:{RootlistAPI:{getContents:async()=>roots},LibraryAPI:{getTracks:async opts=>pg(liked,opts)},
 PlaylistAPI:{getContents:async(u,opts)=>{pages.push([u,opts.offset]);return pg(u===pu(1)?[track(7,"Other saved")]:known,opts);}}},
 CosmosAsync:{get:async u=>{
  if(u.includes("/me/top/tracks?"))return {items:[track(8,"Top")]};
  if(u.includes("/me/player/recently-played"))return {items:[{track:track(9,"Recent API")}]};
  if(u.includes("/search?"))return {tracks:{items:[
    track(11,"Fresh from familiar artist"),track(1207,"Liked 207"),track(2216,"Playlist unique"),
    track(3000,"  PLAYLIST   UNIQUE "),track(4,"Current"),track(5,"Prev"),
    track(6,"Queue"),track(8,"Top"),track(9,"Recent API"),track(10,"Profile known"),
    track(222,"Ignored extra mock result")
  ]}};
  return {items:[]};
 }}};
 const mod=init(S);const r=await mod.collect({tracks:{[uri(10)]:{plays:1}}},{discovery:1});
 assert.equal(mod.strictStatus,null);assert.deepEqual(Array.from(r,t=>t.uri),[uri(11)]);
 assert.ok(pages.some(([u,o])=>u===pu(2)&&o===200));
});
test("strict mode fails closed when a playlist page is unreachable or repeats",async()=>{
 const pu=uri(1,"playlist"),rows=Array.from({length:200},(_,i)=>track(i+1));
 for(const broken of ["unreachable","repeated","empty","unknown"]){
  const mod=init({Platform:{
   RootlistAPI:{getContents:async()=>({items:[{type:"playlist",uri:pu}]})},
   LibraryAPI:{getTracks:async()=>({items:[],totalLength:0})},
   PlaylistAPI:{getContents:async(_,{offset})=>{
    if(broken==="unreachable")throw {status:403};
    if(broken==="repeated")return {items:rows,totalLength:201};
    if(broken==="empty")return {items:offset?[]:rows,totalLength:201};
    return {items:[{}],totalLength:1};
   }}},CosmosAsync:{get:async()=>({items:[]})}});
  const r=await mod.collect({}, {discovery:1});assert.equal(r.length,0,broken);assert.ok(mod.strictStatus,broken);
 }
});
test("strict cache expires and invalidates on account change or explicit request",async()=>{
 let now=5000000, namespace="A", scans=0, liked=[];
 class FakeDate extends Date {static now(){return now;}}
 const S={Platform:{
  LocalStorageAPI:{get namespace(){return namespace}},
  RootlistAPI:{getContents:async()=>{scans++;return {items:[]};}},
  LibraryAPI:{getTracks:async()=>({items:liked,totalLength:liked.length})}
 },Player:{data:{item:track(1,"Seed")}},CosmosAsync:{get:async url=>url.includes("/search?")?{tracks:{items:[track(2,"Fresh")]}}:{items:[]}}};
 const mod=vm.runInNewContext("const MW={};\n"+file+"\nMW.sources;",{Spicetify:S,setTimeout,clearTimeout,Promise,Date:FakeDate});
 assert.equal((await mod.collect({}, {discovery:1})).length,1);assert.equal(scans,1);
 await mod.collect({}, {discovery:1});assert.equal(scans,1);
 liked=[track(2,"Fresh")];mod.invalidateStrict();assert.equal((await mod.collect({}, {discovery:1})).length,0);assert.equal(scans,2);
 liked=[];now+=46000;assert.equal((await mod.collect({}, {discovery:1})).length,1);assert.equal(scans,3);
 namespace="B";liked=[track(2,"Fresh")];assert.equal((await mod.collect({}, {discovery:1})).length,0);assert.equal(scans,4);
});
test("strict mode paginates an explicitly paginated rootlist tree",async()=>{
 const root=Array.from({length:201},(_,i)=>({type:"playlist",uri:uri(i+7000,"playlist")}));
 // Use a small mocked page limit even though the caller requests 200: the total
 // and advancing offsets must still fully enumerate the root.
 const everyPage=[];
 const rootRows=root.slice(0,5);
 const mod=init({Platform:{RootlistAPI:{getContents:async({offset})=>{
   everyPage.push(offset);return {items:rootRows.slice(offset,offset+2),total:rootRows.length};
 }},LibraryAPI:{getTracks:async()=>({items:[],totalLength:0})},PlaylistAPI:{getContents:async()=>({items:[],totalLength:0})}}});
 await mod.collect({}, {discovery:1});assert.equal(mod.strictStatus,null);assert.deepEqual(everyPage,[0,2,4]);
});

test("strict native unresolved row can be verified through matching complete documented metadata",async()=>{
 const pu=uri(1,"playlist"),saved=track(5,"Saved via fallback");
 const S={Platform:{RootlistAPI:{getContents:async()=>({items:[{type:"playlist",uri:pu}]})},
 LibraryAPI:{getTracks:async()=>({items:[],totalLength:0})},
 PlaylistAPI:{getContents:async()=>({items:[null],totalLength:1}),getRecommendedTracks:async()=>[saved,track(6,"New from Spotify")] }},
 CosmosAsync:{get:async url=>url.includes("/playlists/")?{items:[{item:saved}],total:1,next:null}:{items:[]}}};
 const mod=init(S);const r=await mod.collect({}, {discovery:1});
 assert.equal(mod.strictStatus,null);assert.deepEqual(Array.from(r,t=>t.uri),[uri(6)]);
 S.CosmosAsync.get=async url=>url.includes("/playlists/")?{items:[],total:0,next:null}:{items:[]};
 const bad=init(S);assert.equal((await bad.collect({}, {discovery:1})).length,0);assert.ok(bad.strictStatus);
});
test("strict candidate discovery works via native recommendations even without Web API",async()=>{
 let count=0;const p=uri(1,"playlist");
 const S={Platform:{RootlistAPI:{getContents:async()=>({items:[{type:"playlist",uri:p}]})},
 LibraryAPI:{getTracks:async()=>({items:[],totalLength:0})},
 PlaylistAPI:{getContents:async()=>({items:[track(1)],totalLength:1}),getRecommendedTracks:async(u,skip,limit)=>{
 assert.equal(u,p);assert.ok(limit<=20);count++;return [track(1),track(2,"NEW RECOMMENDATION")];
 }}}};
 const n=init(S);const r=await n.collect({}, {discovery:1});
 assert.equal(count,1);assert.equal(n.strictStatus,null);assert.deepEqual(Array.from(r,t=>t.uri),[uri(2)]);
});
test("strict discovery retries deeper artist catalog pages when first hits are all known",async()=>{
 const S={Platform:{RootlistAPI:{getContents:async()=>({items:[]})},
 LibraryAPI:{getTracks:async()=>({items:[track(1,"Seed")],totalLength:1})}},
 CosmosAsync:{get:async url=>{
 if(url.includes("/search?"))return {tracks:{items:[url.includes("offset=")?track(2,"Deeper track"):track(1,"Seed")]}};
 return {items:[]};}}};
 const n=init(S);const r=await n.collect({}, {discovery:1});
 assert.equal(n.strictStatus,null);assert.deepEqual(Array.from(r,t=>t.uri),[uri(2)]);
});