import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{KingTeamWalletDO} from '../src/index.js';
import {analyticsDay} from '../src/analytics.js';
const origin='https://kg.test',steamId='76561199192137522',secret='test-secret-012345678901234567890123456789',password='testing-admin';
function makeEnv(){
 const actors=new Map();
 const namespace={idFromName:n=>n,get(n){
  if(!actors.has(n)){
   const db=new DatabaseSync(':memory:');
   const storage={
    sql:{exec:(q,...args)=>({toArray:()=>db.prepare(q).all(...args)})},
    transactionSync(fn){db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
   };
   // CF SQLite exec runs mutations eagerly, unlike the first adapter expression.
   storage.sql.exec=(q,...args)=>{const st=db.prepare(q);const rows=st.all(...args);return {toArray:()=>rows};};
   actors.set(n,new KingTeamWalletDO({storage},{}));
  }
  return {fetch:(url,init)=>actors.get(n).fetch(new Request(url,init))};
 }};
 const kv=new Map();
 return {KINGTEAM_WALLET_DO:namespace,KINGTEAM_SESSION_SECRET:secret,ADMIN_PANEL_PASSWORD:password,KINGTEAM_SESSIONS:{get:async(k,type)=>type==='json'?JSON.parse(kv.get(k)||'null'):kv.get(k)||null,put:async(k,v)=>kv.set(k,v)},ASSETS:{fetch:async()=>new Response('assets')}};
}
const b64=value=>Buffer.from(value).toString('base64url');
async function session(id=steamId){
 const body=b64(JSON.stringify({steamId:id,name:'Test User',rustHours:123,expiresAt:Date.now()+3600000}));
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
 return '__Host-kt_session='+body+'.'+b64(String.fromCharCode(...new Uint8Array(sig)));
}
function req(env,path,{method='GET',body,cookie='',from=origin}={}){
 return worker.fetch(new Request(origin+path,{method,headers:{Origin:from,Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}),env);
}
async function adminCookie(env){
 const cookie=await session();
 const gate=await req(env,'/api/admin/password/login',{method:'POST',cookie,body:{password}});
 assert.equal(gate.status,200);
 return cookie+'; '+gate.headers.get('set-cookie').split(';')[0];
}
test('analytics counts daily unique browsers and refresh views with date rows, and protects admin API',async()=>{
 const env=makeEnv();
 assert.equal((await req(env,'/api/admin/analytics')).status,403);
 assert.equal((await req(env,'/api/admin/analytics',{cookie:await session()})).status,401);
 const admin=await adminCookie(env);
 const empty=await (await req(env,'/api/admin/analytics?days=7',{cookie:admin})).json();
 assert.equal(empty.series.length,7);assert.equal(empty.started,null);assert.equal(empty.series.at(-1).visitors,null);
 for(const visitor of ['a'.repeat(32),'a'.repeat(32),'b'.repeat(32)]){
  const response=await req(env,'/api/analytics/visit',{method:'POST',body:{visitor}});assert.equal(response.status,200);
 }
 assert.equal((await req(env,'/api/analytics/visit',{method:'POST',from:'https://evil.test',body:{visitor:'c'.repeat(32)}})).status,403);
 assert.equal((await req(env,'/api/analytics/visit',{method:'POST',body:{visitor:'bad'}})).status,400);
 const analysis=await (await req(env,'/api/admin/analytics?days=30',{cookie:admin})).json();
 assert.deepEqual(analysis.series.at(-1),{date:analyticsDay(),visitors:2,views:3});
 assert.equal(analysis.series.at(-2).visitors,null);
 assert.equal((await req(env,'/api/admin/analytics?days=500',{cookie:admin})).status,400);
 assert.equal(analyticsDay(Date.parse('2026-12-27T21:00:00Z')),'2026-12-28');
});
test('Steam login records accept real Steam IDs, VIP and coin promotions work, daily claim cannot pay twice',async()=>{
 const env=makeEnv(),admin=await adminCookie(env),cookie=await session();
 const stub=env.KINGTEAM_WALLET_DO.get('kingteam-wallet-global');
 const event=await stub.fetch('https://wallet.internal/internal/login-event',{method:'POST',body:JSON.stringify({steamId,name:'Tester'})});
 assert.equal(event.status,200);
 const visitors=await (await req(env,'/api/admin/visitors',{cookie:admin})).json();
 assert.equal(visitors.events[0].steamId,steamId);
 let result=await (await req(env,'/api/admin/coin-promo-codes',{method:'POST',cookie:admin,body:{amount:50000,maxUses:1}})).json();
 const coinCode=result.code;assert.ok(coinCode);
 const redeem=code=>req(env,'/api/wallet/promo-redeem',{method:'POST',cookie,body:{code}});
 assert.equal((await redeem(coinCode)).status,200);assert.equal((await redeem(coinCode)).status,409);
 result=await (await req(env,'/api/admin/vip-promo-codes',{method:'POST',cookie:admin,body:{rank:'YÜZBAŞI',days:7,maxUses:1}})).json();
 assert.match(result.code,/^KG-YUZBASI-/);
 const vip=await (await redeem(result.code)).json();assert.equal(vip.reward.rank,'YÜZBAŞI');assert.equal(vip.wallet.membership.rank,'YÜZBAŞI');
 const buy=body=>req(env,'/api/wallet/vip-purchase',{method:'POST',cookie,body});
 assert.equal((await buy({rank:'ER',requestId:'test-request-1'})).status,409);
 assert.equal((await buy({rank:'ER',requestId:'test-request-2',replaceMembership:true})).status,200);
 const claim=()=>req(env,'/api/wallet/daily-claim',{method:'POST',cookie,body:{}});
 assert.equal((await claim()).status,200);assert.equal((await claim()).status,409);
});
test('community ads are public, owner-only delete, filters preserved, and admin request state works',async()=>{
 const env=makeEnv(),cookie=await session(),admin=await adminCookie(env);
 const published=await req(env,'/api/ads',{method:'POST',cookie,body:{type:'players',item:{id:'a',contact:'discord',region:'Türkiye',activity:'Her gün aktif',age:'18-25',mic:'Var'}}});
 assert.equal(published.status,200);
 const ads=await (await req(env,'/api/ads')).json();
 assert.equal(ads.ads.players[0].rustHours,123);assert.equal(ads.ads.players[0].mic,'Var');
 assert.equal((await req(env,'/api/ads',{method:'DELETE',cookie:await session('76561199415153489'),body:{type:'players',id:'a'}})).status,403);
 assert.equal((await req(env,'/api/admin/ads',{method:'DELETE',cookie:admin,body:{type:'players',id:'a'}})).status,200);
 assert.equal((await (await req(env,'/api/ads')).json()).ads.players.length,0);
 const form=new FormData();form.set('type','support');form.set('fields',JSON.stringify({Mesaj:'Test'}));
 const response=await worker.fetch(new Request(origin+'/api/requests',{method:'POST',body:form}),env);
 assert.equal(response.status,201);const item=(await response.json()).item;
 assert.equal((await req(env,'/api/admin/requests',{method:'PATCH',cookie:admin,body:{id:item.id,status:'seen'}})).status,200);
 assert.equal((await (await req(env,'/api/admin/requests',{cookie:admin})).json()).requests[0].status,'seen');
});
