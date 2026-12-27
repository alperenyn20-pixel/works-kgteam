// One event per visible document load. The ID is a random first-party browser key.
(() => {
  const disabledByBrowser=navigator.globalPrivacyControl === true || navigator.doNotTrack === "1";
  const optOut=document.getElementById("ktAnalyticsOptOut");
  const disabled=()=>disabledByBrowser || localStorage.getItem("kt.analytics.disabled")==="1";
  function updateChoice(){
    if(!optOut)return;
    try {
      optOut.disabled=disabledByBrowser;
      optOut.textContent=disabledByBrowser?"Tarayıcı gizlilik tercihin nedeniyle ölçüm kapalı":disabled()?"Ziyaret ölçümünü aç":"Ziyaret ölçümünü kapat";
    } catch {optOut.hidden=true;}
  }
  optOut?.addEventListener("click",()=>{
    try {
      if(disabled()){localStorage.removeItem("kt.analytics.disabled");}
      else{localStorage.setItem("kt.analytics.disabled","1");localStorage.removeItem("kt.analytics.browser.v1");}
      updateChoice();
      if(!disabled())record();
    } catch {}
  });
  updateChoice();
  let sent = false;
  function record() {
    if (sent || document.visibilityState !== "visible") return;
    sent = true;
    let visitor;
    try {
      if(disabled()){sent=false;return;}
      const key = "kt.analytics.browser.v1";
      visitor = localStorage.getItem(key);
      if (!/^[a-f0-9]{32}$/.test(visitor || "")) {
        visitor = crypto.randomUUID().replace(/-/g,"");
        localStorage.setItem(key,visitor);
      }
    } catch {
      // Storage blocked: skip tracking instead of counting each refresh as a different browser.
      return;
    }
    fetch("/api/analytics/visit", {
      method:"POST", credentials:"same-origin", keepalive:true,
      headers:{"Content-Type":"application/json"}, body:JSON.stringify({visitor})
    }).catch(()=>{});
  }
  document.addEventListener("visibilitychange",record);
  record();
})();
