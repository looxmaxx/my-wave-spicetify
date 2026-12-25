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


