(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const overlay=$("ktAdminOverlay"), gate=$("ktAdminPasswordOverlay"), form=$("ktAdminPasswordForm");
  const nav=document.querySelector("header .nav");
  if(!nav||!overlay||!gate)return;
  const fmt=n=>n==null?"—":Number(n).toLocaleString("tr-TR");
  const time=value=>new Date(Number(value)||value).toLocaleString("tr-TR",{timeZone:"Europe/Istanbul"});
  const day=value=>new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Istanbul",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(value));
  const dayLabel=date=>date.split("-").reverse().join(".");
  const escape=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const button=document.createElement("button");
  button.id="ktAdminButton";button.type="button";button.textContent="♛ Admin Paneli";button.hidden=true;nav.append(button);
  const drawerButton=document.createElement("button");
  drawerButton.type="button";drawerButton.id="ktDrawerAdmin";drawerButton.textContent="♛ Yönetim Paneli";drawerButton.hidden=true;
  document.querySelector("#sideDrawer .drawer-nav")?.append(drawerButton);
  let tab="analytics",user=null,returnFocus=null,version=0,ads=[],requests=[],events=[],series=[];
  const states={};
  const show=(id,message)=>{$(id).textContent=message;};
  const loading=(id)=>show(id,"Yükleniyor…");
  const statusError=(id,error)=>show(id,error.message||"İşlem başarısız. Yeniden dene.");
  async function api(path,method="GET",body) {
    const response=await fetch(path,{method,credentials:"same-origin",cache:"no-store",headers:body===undefined?{}:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok){
      if(response.status===401&&path.startsWith("/api/admin/")&&!path.includes("/password/")) {
        if(!overlay.hidden){close(false);openGate();}
      }
      throw Error(data.error||"Sunucu isteği başarısız (HTTP "+response.status+").");
    }
    return data;
  }
  function openGate(){
    returnFocus=document.activeElement===drawerButton?$("menuToggle"):document.activeElement;
    $("drawerClose")?.click();
    gate.hidden=false;gate.setAttribute("aria-hidden","false");
    document.body.classList.add("kt-admin-open");$("ktAdminPasswordInput").focus();
  }
  function hideGate(){
    gate.hidden=true;gate.setAttribute("aria-hidden","true");form.reset();show("ktAdminPasswordFeedback","");
    if(overlay.hidden)document.body.classList.remove("kt-admin-open");
  }
  function close(logout=true){
    version++;overlay.hidden=true;overlay.setAttribute("aria-hidden","true");document.body.classList.remove("kt-admin-open");
    // Sensitive generated values must be removed when leaving the management panel.
    ["ktAdminVipPromoResult","ktAdminCoinPromoResult","ktBridgeResult","ktAdminVisitors","ktAdminRequests","ktAdminList","ktAnalyticsRows","ktAnalyticsChart"].forEach(id=>$(id).replaceChildren());
    ads=[];requests=[];events=[];series=[];
    Object.keys(states).forEach(k=>delete states[k]);
    if(logout)api("/api/admin/password/logout","POST").catch(()=>{});
    returnFocus?.focus({preventScroll:true});
  }
  button.addEventListener("click",openGate);drawerButton.addEventListener("click",openGate);
  $("ktAdminPasswordCancel").addEventListener("click",()=>{hideGate();returnFocus?.focus({preventScroll:true});});
  gate.addEventListener("click",e=>{if(e.target===gate)$("ktAdminPasswordCancel").click();});
  form.addEventListener("submit",async e=>{
    e.preventDefault();const submit=form.querySelector("[type=submit]");if(submit.disabled)return;
    submit.disabled=true;show("ktAdminPasswordFeedback","Kontrol ediliyor…");
    try {
      await api("/api/admin/password/login","POST",{password:$("ktAdminPasswordInput").value});
      if(gate.hidden){await api("/api/admin/password/logout","POST");return;}
      hideGate();overlay.hidden=false;overlay.setAttribute("aria-hidden","false");
      document.body.classList.add("kt-admin-open");show("ktAdminWho",user?.name+" · Steam "+user?.steamId);
      activate(location.hash==="#admin-integrations"?"integration":"analytics",true);
      $("ktAdminClose").focus({preventScroll:true});
    }catch(error){statusError("ktAdminPasswordFeedback",error);}
    finally{submit.disabled=false;}
  });
  $("ktAdminClose").addEventListener("click",()=>close());
  overlay.addEventListener("click",e=>{if(e.target===overlay)close();});
  document.addEventListener("keydown",e=>{
    const active=!gate.hidden?gate:!overlay.hidden?overlay:null;if(!active)return;
    if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();active===gate?$("ktAdminPasswordCancel").click():close();return;}
    if(e.key==="Tab"){
      const nodes=[...active.querySelectorAll("button:not([disabled]),input:not([disabled]),select:not([disabled]),a[href]")].filter(n=>n.getClientRects().length);
      const first=nodes[0],last=nodes.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
    }
  },true);
  function activate(name,force=false) {
    tab=name;
    overlay.querySelectorAll("[data-admin-tab]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.adminTab===name)));
    overlay.querySelectorAll("[data-admin-pane]").forEach(p=>p.hidden=p.dataset.adminPane!==name);
    if(force||!states[name])({analytics:loadAnalytics,ads:loadAds,requests:loadRequests,steam:loadSteam,integration:verifyRank}[name]||(()=>{}))();
  }
  overlay.querySelectorAll("[data-admin-tab]").forEach(b=>b.addEventListener("click",()=>activate(b.dataset.adminTab)));
  async function load(key,host,fn,onData,refresh) {
    const run=Symbol(),v=version;states[key]=run;if(refresh)$(refresh).disabled=true;loading(host);
    try { const data=await fn();if(v===version&&states[key]===run&&!overlay.hidden)onData(data); }
    catch(error){if(v===version&&states[key]===run){delete states[key];statusError(host,error);}}
    finally{if(refresh&&(states[key]===run||!states[key]))$(refresh).disabled=false;}
  }
  function loadAnalytics(){
    $("ktAnalyticsContent").hidden=true;
    load("analytics","ktAnalyticsStatus",()=>api("/api/admin/analytics?days="+$("ktAnalyticsDays").value),renderAnalytics,"ktAnalyticsRefresh");
  }
  function selectDay(date){
    const row=series.find(row=>row.date===date);
    if(!row)return;
    $("ktReportDay").value=date;
    const prev=series[series.indexOf(row)-1];
    const diff=prev?.visitors!=null && row.visitors!=null?row.visitors-prev.visitors:null;
    $("ktReportSummary").textContent=dayLabel(date)+" · "+(row.visitors==null?"Bu tarihte ölçüm yok":fmt(row.visitors)+" tekil tarayıcı · "+fmt(row.views)+" sayfa açılışı"+(diff===null?"":" · Önceki güne göre "+(diff>0?"+":"")+fmt(diff)));
    $("ktAnalyticsChart").querySelectorAll("[data-date]").forEach(el=>el.classList.toggle("kt-picked",el.dataset.date===date));
  }
  $("ktReportDay")?.addEventListener("change",e=>selectDay(e.target.value));
  $("ktAnalyticsChart").addEventListener("click",e=>{
    const column=e.target.closest("[data-date]");
    if(column)selectDay(column.dataset.date);
  });
  function renderAnalytics(data) {
    series=Array.isArray(data.series)?data.series:[];
    const known=series.filter(row=>row.visitors!=null);
    const peak=known.reduce((best,row)=>!best||row.visitors>best.visitors?row:best,null);
    show("ktAnalyticsToday",fmt(series.at(-1)?.visitors));
    show("ktAnalyticsVisitors",known.length?fmt(known.reduce((sum,row)=>sum+row.visitors,0)):"—");
    show("ktAnalyticsViews",known.length?fmt(known.reduce((sum,row)=>sum+row.views,0)):"—");
    show("ktAnalyticsPeak",peak&&peak.visitors>0?dayLabel(peak.date).slice(0,5)+" · "+fmt(peak.visitors):"—");
    show("ktAnalyticsStatus",data.started?"Kayıt başlangıcı "+dayLabel(data.started)+" · "+series.length+" günlük görünüm":"Henüz ziyaret kaydı oluşmadı. İlk ölçümden itibaren veriler burada görünecek.");
    const max=Math.max(1,...known.map(r=>r.visitors));
    // For wider ranges, retain the daily rows and offer a horizontally scrollable chart.
    const chart=$("ktAnalyticsChart");chart.replaceChildren();
    chart.style.setProperty("--bar-count",String(series.length));
    series.forEach(row=>{
      const column=document.createElement("div");column.className="kt-chart-column";
      const bar=document.createElement("div");bar.className="kt-chart-bar"+(row.visitors==null?" missing":"");
      bar.style.height=row.visitors==null?"3px":Math.max(2,row.visitors/max*100)+"%";
      if(row.visitors===0)bar.classList.add("missing");
      column.title=dayLabel(row.date)+" · "+(row.visitors==null?"Kayıt yok":fmt(row.visitors)+" ziyaretçi · "+fmt(row.views)+" görüntüleme");
      column.dataset.date=row.date; column.append(bar);chart.append(column);
    });
    $("ktAnalyticsAxis").textContent=series.length?dayLabel(series[0].date)+" — "+dayLabel(series.at(-1).date):"";
    $("ktAnalyticsRows").innerHTML=[...series].reverse().map(row=>'<tr><td>'+escape(dayLabel(row.date))+'</td><td>'+fmt(row.visitors)+'</td><td>'+fmt(row.views)+'</td></tr>').join("");
    $("ktAnalyticsContent").hidden=false;
    const picker=$("ktReportDay");
    if(picker&&series.length){
      picker.min=series[0].date;picker.max=series.at(-1).date;
      selectDay(series.some(row=>row.date===picker.value)?picker.value:picker.max);
      chart.scrollLeft=chart.scrollWidth;
    }
  }
  function download(name,text,type){
    const url=URL.createObjectURL(new Blob([text],{type}));const link=document.createElement("a");
    link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  $("ktAnalyticsRefresh").addEventListener("click",loadAnalytics);
  $("ktAnalyticsDays").addEventListener("change",loadAnalytics);
  $("ktAnalyticsCsv").addEventListener("click",()=>{
    if(!series.length)return;
    download("kingteam-ziyaretci-analizi.csv","\ufeffTarih;Tekil tarayıcı;Sayfa görüntüleme\r\n"+series.map(r=>[r.date,r.visitors??"",r.views??""].join(";")).join("\r\n"),"text/csv;charset=utf-8");
  });
  function renderAds(){
    const query=$("ktAdminSearch").value.trim().toLocaleLowerCase("tr-TR"),type=$("ktAdminAdType").value;
    const rows=ads.filter(r=>(type==="all"||r.type===type)&&[r.item.name,r.item.ownerId,r.item.contact,r.item.region,r.item.style,r.item.desc].join(" ").toLocaleLowerCase("tr-TR").includes(query));
    show("ktAdminPlayerCount",fmt(ads.filter(a=>a.type==="players").length));show("ktAdminClanCount",fmt(ads.filter(a=>a.type==="clans").length));
    $("ktAdminList").innerHTML=rows.length?rows.map(({type,item})=>'<article class="kt-admin-row"><div class="kt-admin-meta"><b>'+escape(item.name||"İsimsiz ilan")+'</b><small>'+ (type==="players"?"Oyuncu":"Klan")+' · Steam '+escape(item.ownerId)+'</small><small>'+escape(item.region)+' · '+escape(item.style)+' · '+escape(item.contact)+'</small><p>'+escape(item.desc)+'</p><small>'+escape(time(item.createdAt))+'</small></div><button class="kt-admin-btn danger" data-ad-type="'+type+'" data-ad-id="'+escape(item.id)+'">İlanı sil</button></article>').join(""):'<p class="kt-admin-empty">Eşleşen aktif ilan yok.</p>';
  }
  function loadAds(){load("ads","ktAdminList",()=>api("/api/admin/ads"),d=>{ads=["players","clans"].flatMap(type=>(d.ads?.[type]||[]).map(item=>({type,item})));renderAds();},"ktAdminRefresh");}
  $("ktAdminRefresh").addEventListener("click",loadAds);
  $("ktAdminSearch").addEventListener("input",()=>{if(states.ads)renderAds();});$("ktAdminAdType").addEventListener("change",renderAds);
  $("ktAdminList").addEventListener("click",async e=>{
    const b=e.target.closest("[data-ad-id]");if(!b||!window.confirm("Bu ilanı kalıcı olarak kaldırmak istiyor musun?"))return;
    b.disabled=true;try{await api("/api/admin/ads","DELETE",{type:b.dataset.adType,id:b.dataset.adId});loadAds();window.refreshKingTeamAds?.();}
    catch(error){alert(error.message);b.disabled=false;}
  });
  $("ktAdminRequests").addEventListener("click",async e=>{
    const btn=e.target.closest("[data-file-id]");if(!btn)return;
    const {fileId:id,fileIndex:index}=btn.dataset;
    const item=requests.find(entry=>entry.id===id);
    if(!item?.files?.[index])return;
    const before=version;btn.disabled=true;
    try{
      const response=await fetch("/api/admin/request-file?"+new URLSearchParams({id,index}),{cache:"no-store",credentials:"same-origin"});
      if(!response.ok||!response.headers.get("content-type")?.includes("application/octet-stream"))throw Error("Ek indirilemedi. Oturumu ve 7 günlük saklama süresini kontrol et.");
      const blob=await response.blob();
      if(before!==version||overlay.hidden)return;
      const name=String(item.files[index]).replace(/[^a-zA-Z0-9_ .-]/g,"_");
      download(/\.(pdf|png|jpe?g|webp|txt|mp4|mov|webm|zip|docx?)$/i.test(name)?name:name+".bin",blob,"application/octet-stream");
    }catch(error){alert(error.message);}
    finally{btn.disabled=false;}
  });
  function renderRequests(){
    const type=$("ktAdminRequestFilter").value,state=$("ktAdminRequestState").value,q=$("ktAdminRequestSearch").value.trim().toLocaleLowerCase("tr-TR");
    show("ktAdminNewCount",fmt(requests.filter(r=>r.status==="new").length));show("ktAdminRequestCount",fmt(requests.length));
    const rows=requests.filter(r=>(type==="all"||type===r.type)&&(state==="all"||state===r.status)&&[r.sender,r.steamId,...Object.values(r.fields||{})].join(" ").toLocaleLowerCase("tr-TR").includes(q));
    $("ktAdminRequests").innerHTML=rows.length?rows.map(item=>{
      const details=Object.entries(item.fields||{}).map(([k,v])=>'<p><b>'+escape(k)+'</b> '+escape(v)+'</p>').join("");
      const status={new:"Yeni",seen:"Okundu",closed:"Kapalı"}[item.status]||"Yeni";
      const controls=item.status==="closed"?'<button class="kt-admin-btn" data-request="'+escape(item.id)+'" data-status="new">Yeniden aç</button>':(item.status==="new"?'<button class="kt-admin-btn" data-request="'+escape(item.id)+'" data-status="seen">Okundu işaretle</button>':"")+'<button class="kt-admin-btn" data-request="'+escape(item.id)+'" data-status="closed">Kapat</button>';
      return '<article class="kt-admin-row"><div class="kt-admin-meta"><b>'+escape(item.typeLabel)+' · '+status+'</b><small>'+escape(item.sender)+(item.steamId?' · Steam '+escape(item.steamId):"")+' · '+escape(time(item.createdAt))+'</small>'+details+((item.files||[]).length?'<small>Ek dosyalar: '+item.files.map((name,index)=>Number(item.attachmentExpiry)>Date.now()?'<button type="button" class="kt-admin-btn kt-download" data-file-id="'+escape(item.id)+'" data-file-index="'+index+'">↓ '+escape(name)+'</button>':escape(name)+' (arşivde yok)').join(" ")+'</small>':"")+'<small>Discord bildirimi: '+(item.discordSent?"Gönderildi":"Gönderilemedi")+'</small></div><div class="kt-admin-actions">'+controls+'</div></article>';
    }).join(""):'<p class="kt-admin-empty">Eşleşen topluluk mesajı yok.</p>';
  }
  function loadRequests(){load("requests","ktAdminRequests",()=>api("/api/admin/requests"),d=>{requests=Array.isArray(d.requests)?d.requests:[];renderRequests();},"ktAdminRequestRefresh");}
  $("ktAdminRequestRefresh").addEventListener("click",loadRequests);
  ["ktAdminRequestFilter","ktAdminRequestState"].forEach(id=>$(id).addEventListener("change",renderRequests));$("ktAdminRequestSearch").addEventListener("input",renderRequests);
  $("ktAdminRequests").addEventListener("click",async e=>{
    const b=e.target.closest("[data-request]");if(!b)return;b.disabled=true;
    try{await api("/api/admin/requests","PATCH",{id:b.dataset.request,status:b.dataset.status});loadRequests();}catch(error){alert(error.message);b.disabled=false;}
  });
  function renderSteam(){
    const days=$("ktAdminVisitorRange").value,q=$("ktAdminVisitorSearch").value.trim().toLocaleLowerCase("tr-TR");
    const cutoff=days==="all"?null:day(Date.now()-(Number(days)-1)*86400000);
    const rows=events.filter(item=>(!cutoff||day(Number(item.createdAt))>=cutoff)&&[item.name,item.steamId].join(" ").toLocaleLowerCase("tr-TR").includes(q));
    $("ktAdminVisitors").innerHTML='<p class="kt-admin-hint">'+fmt(rows.length)+' giriş · '+fmt(new Set(rows.map(r=>r.steamId)).size)+' farklı Steam hesabı</p>'+(rows.length?rows.map(item=>'<article class="kt-admin-row"><div class="kt-admin-meta"><b>'+escape(item.name)+'</b><small>Steam ID '+escape(item.steamId)+' · '+escape(time(item.createdAt))+'</small></div></article>').join(""):'<p class="kt-admin-empty">Filtreye uyan Steam girişi yok.</p>');
  }
  function loadSteam(){load("steam","ktAdminVisitors",()=>api("/api/admin/visitors"),d=>{events=Array.isArray(d.events)?d.events:[];renderSteam();},"ktAdminVisitorRefresh");}
  $("ktAdminVisitorSearch").addEventListener("input",renderSteam);$("ktAdminVisitorRange").addEventListener("change",renderSteam);$("ktAdminVisitorRefresh").addEventListener("click",loadSteam);
  function copyResult(host,caption,code){
    host.replaceChildren();
    const title=document.createElement("p");title.textContent=caption;
    const box=document.createElement("div");box.className="kt-admin-code";
    const text=document.createElement("code");text.textContent=code;
    const copy=document.createElement("button");copy.className="kt-admin-btn";copy.type="button";copy.textContent="Kopyala";
    copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(code);copy.textContent="Kopyalandı";}catch{copy.textContent="Kodu seçip kopyala";}});
    box.append(text,copy);host.append(title,box);
  }
  function bindPromo(formId,buttonId,outId,path,body,caption){
    $(formId).addEventListener("submit",async e=>{
      e.preventDefault();const b=$(buttonId),v=version;if(b.disabled)return;b.disabled=true;loading(outId);
      try{const d=await api(path,"POST",body());if(v===version&&d.code)copyResult($(outId),caption(d),d.code);}
      catch(error){if(v===version)statusError(outId,error);}finally{b.disabled=false;}
    });
  }
  bindPromo("ktAdminVipForm","ktAdminVipCreate","ktAdminVipPromoResult","/api/admin/vip-promo-codes",()=>({rank:$("ktAdminVipRank").value,days:Number($("ktAdminVipDays").value),maxUses:Number($("ktAdminVipUses").value)}),d=>d.rank+" VIP · "+d.days+" gün · "+d.maxUses+" kullanım");
  bindPromo("ktAdminCoinForm","ktAdminCoinCreate","ktAdminCoinPromoResult","/api/admin/coin-promo-codes",()=>({amount:Number($("ktAdminCoinAmount").value),maxUses:Number($("ktAdminCoinUses").value)}),d=>fmt(d.amount)+" KingCoin · "+d.maxUses+" kullanım");
  async function verifyRank(){
    load("integration","ktRankStatus",()=>api("/api/kt-clans"),d=>show("ktRankStatus",d.updated?(Date.now()-d.updated<150000?"Veri alındı":"Son veri eski")+" · "+time(d.updated)+" · "+(d.rows||[]).length+" klan · "+(d.players||[]).length+" oyuncu":"Henüz sunucudan sıralama verisi gelmedi."),"ktRankVerify");
  }
  $("ktRankVerify").addEventListener("click",verifyRank);
  $("ktRankDownload").addEventListener("click",async()=>{
    const b=$("ktRankDownload"),v=version;b.disabled=true;
    try{const d=await api("/api/admin/clans/config");if(v!==version)return;if(typeof d.Token!=="string"||!/^https:\/\/[^/]+\/api\/kt-clans$/.test(d.Endpoint))throw Error("Geçerli bir ayar dosyası alınamadı.");
      download("Clans.json",JSON.stringify({Endpoint:d.Endpoint,Token:d.Token},null,2),"application/json");show("ktRankGuide","Clans.json indirildi. Rust sunucusunda oxide/config/Clans.json üzerine yükle ve oxide.reload Clans çalıştır.");
    }catch(error){if(v===version)statusError("ktRankGuide",error);}finally{b.disabled=false;}
  });
  [["ktBridgeSetup","/api/admin/shopier/setup","POST"],["ktBridgeToken","/api/admin/vip-bridge/token","GET"]].forEach(([id,path,method])=>$(id).addEventListener("click",async()=>{
    const v=version,b=$(id);b.disabled=true;loading("ktBridgeResult");
    try{const d=await api(path,method);if(v!==version)return;if(d.token)copyResult($("ktBridgeResult"),"VIP köprüsü bağlantı anahtarı · paylaşma",d.token);else show("ktBridgeResult",d.alreadyConfigured?"Shopier bildirimi zaten kurulu.":d.created?"Shopier bildirimi kuruldu.":d.ok?"İşlem tamamlandı.":"Bağlantı yanıtı alındı.");}
    catch(error){if(v===version)statusError("ktBridgeResult",error);}finally{b.disabled=false;}
  }));
  api("/api/me").then(me=>{
    if(!me.authenticated||!me.isAdmin)return;user=me;button.hidden=false;drawerButton.hidden=false;
    if(["#admin","#admin-integrations"].includes(location.hash))openGate();
  }).catch(()=>{});
})();
