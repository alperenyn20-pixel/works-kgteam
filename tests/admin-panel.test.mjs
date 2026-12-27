import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const markup=fs.readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const script=fs.readFileSync(new URL("../public/admin-panel.js",import.meta.url),"utf8");
// Minimal DOM fixture: real IDs from the production markup; no browser or network needed.
class Element {
 constructor(){this.events={};this.children=[];this.dataset={};this.style={setProperty(){}};this.value="";this.hidden=false;this.disabled=false;this.textContent="";this.innerHTML="";}
 addEventListener(k,fn){(this.events[k]??=[]).push(fn);}
 async trigger(k){for(const fn of this.events[k]||[])await fn({target:this,currentTarget:this,preventDefault(){},stopImmediatePropagation(){}});}
 setAttribute(k,v){this[k]=v;}
 append(...children){this.children.push(...children);for(const child of children)if(child.id)elements.set(child.id,child);}
 replaceChildren(...children){this.children=children;this.innerHTML="";this.textContent="";}
 querySelector(){return this.submit??=new Element();}
 querySelectorAll(sel){if(sel==="[data-admin-tab]")return tabs;if(sel==="[data-admin-pane]")return panes;return [];}
 reset(){} focus(){} click(){return this.trigger("click");}
 get classList(){return {add(){},remove(){}};}
}
let elements,tabs,panes;
test("admin panel loads daily analysis after password, switches sections, renders Steam records and both promo outputs",async()=>{
 elements=new Map([...markup.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element()]));
 const names=["analytics","ads","requests","steam","promo","integration"];
 tabs=names.map(name=>Object.assign(new Element(),{dataset:{adminTab:name}}));panes=names.map(name=>Object.assign(new Element(),{dataset:{adminPane:name}}));
 const get=id=>elements.get(id)||null;
 get("ktAdminOverlay").hidden=true;get("ktAdminPasswordOverlay").hidden=true;
 get("ktAnalyticsDays").value="30";get("ktAdminAdType").value="all";get("ktAdminRequestFilter").value="all";get("ktAdminRequestState").value="all";get("ktAdminVisitorRange").value="all";
 const calls=[];
 const payloads={
  "/api/me":{authenticated:true,isAdmin:true,name:"Admin",steamId:"76561199192137522"},
  "/api/admin/password/login":{ok:true},
  "/api/admin/analytics?days=30":{started:"2026-12-26",series:[{date:"2026-12-25",visitors:null,views:null},{date:"2026-12-26",visitors:3,views:8},{date:"2026-12-27",visitors:5,views:9}]},
  "/api/admin/ads":{ads:{players:[{id:"x",name:"Player",ownerId:"1"}],clans:[]}},
  "/api/admin/requests":{requests:[{id:"r",status:"new",type:"support",typeLabel:"Destek",sender:"Test",fields:{Mesaj:"Test"}}]},
  "/api/admin/visitors":{events:[{steamId:"123",name:"Player",createdAt:Date.now()}]},
  "/api/admin/vip-promo-codes":{code:"VIP-TEST",rank:"ER",days:7,maxUses:1},
  "/api/admin/coin-promo-codes":{code:"COIN-TEST",amount:50,maxUses:1},
 };
 const nav=new Element(),drawer=new Element();
 const document={getElementById:get,querySelector:s=>s.includes("sideDrawer")?drawer:nav,createElement:()=>new Element(),body:new Element(),addEventListener(){},activeElement:null};
 const context={document,location:{hash:""},fetch:async path=>{calls.push(path);return {ok:true,json:async()=>payloads[path]||{ok:true}};},Intl,Date,Number,Set,Symbol,window:{},console,alert:()=>{},setTimeout,URL,Blob};
 vm.runInNewContext(script,context);
 const tick=()=>new Promise(resolve=>setImmediate(resolve));await tick();
 assert.equal(get("ktAdminButton").hidden,false);
 await get("ktAdminButton").trigger("click");
 assert.equal(get("ktAdminPasswordOverlay").hidden,false);
 assert.ok(!calls.some(x=>x.startsWith("/api/admin/analytics")));
 await get("ktAdminPasswordForm").trigger("submit");await tick();
 assert.equal(get("ktAdminOverlay").hidden,false);
 assert.equal(get("ktAnalyticsToday").textContent,"5");
 assert.equal(get("ktAnalyticsVisitors").textContent,"8");
 assert.equal(get("ktAnalyticsViews").textContent,"17");
 assert.match(get("ktAnalyticsRows").innerHTML,/25\.12\.2026<\/td><td>—/);
 for(const name of ["ads","requests","steam","promo","integration"]){
  await tabs[names.indexOf(name)].trigger("click");await tick();
  assert.equal(panes[names.indexOf(name)].hidden,false);
 }
 assert.match(get("ktAdminList").innerHTML,/Player/);
 assert.match(get("ktAdminRequests").innerHTML,/Okundu işaretle/);
 assert.match(get("ktAdminVisitors").innerHTML,/Player/);
 await get("ktAdminVipForm").trigger("submit");await get("ktAdminCoinForm").trigger("submit");
 assert.equal(get("ktAdminVipPromoResult").children[1].children[0].textContent,"VIP-TEST");
 assert.equal(get("ktAdminCoinPromoResult").children[1].children[0].textContent,"COIN-TEST");
 await get("ktAdminClose").trigger("click");assert.equal(get("ktAdminOverlay").hidden,true);
 assert.equal(get("ktAdminVipPromoResult").children.length,0);
});
