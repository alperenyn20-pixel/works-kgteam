// First-party page-view analytics. Visitor keys are scoped to a single Istanbul day.
const DAY = 86400000;
const OFFSET = 10800000;
export const analyticsDay = (time = Date.now()) => new Date(time + OFFSET).toISOString().slice(0, 10);
const dayBefore = (day, count) => new Date(Date.parse(day + "T00:00:00Z") - count * DAY).toISOString().slice(0, 10);
const reply = (data, status = 200) => Response.json(data, {status, headers:{"Cache-Control":"no-store"}});
const ID = /^[a-f0-9]{32}$/;
const KEY = /^[a-f0-9]{64}$/;
export function analyticsSchema(sql) {
  sql.exec("CREATE TABLE IF NOT EXISTS site_visits (day TEXT NOT NULL, visitor TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(day,visitor))");
  sql.exec("CREATE TABLE IF NOT EXISTS site_analytics_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
}
export async function analyticsApi(request, env, admin = false) {
  const ns = env.KINGTEAM_WALLET_DO;
  if (!ns) return reply({error:"Analiz kayıt servisi hazır değil."}, 503);
  const stub = ns.get(ns.idFromName("kingteam-site-analytics-v1"));
  if (admin) {
    if (request.method !== "GET") return reply({error:"Geçersiz yöntem."},405);
    const days = Number(new URL(request.url).searchParams.get("days") || 30);
    if (![7,30,90,365].includes(days)) return reply({error:"Geçersiz tarih aralığı."},400);
    return stub.fetch("https://analytics.internal/internal/site-analytics", {method:"POST",body:JSON.stringify({days})});
  }
  if (request.method !== "POST") return reply({error:"Geçersiz yöntem."},405);
  if (request.headers.get("Origin") !== new URL(request.url).origin ||
      request.headers.get("Sec-Fetch-Site") === "cross-site") return reply({error:"Geçersiz kaynak."},403);
  if (!env.KINGTEAM_SESSION_SECRET || env.KINGTEAM_SESSION_SECRET.length < 32) return reply({error:"Analiz servisi hazır değil."},503);
  if (Number(request.headers.get("Content-Length")) > 256) return reply({error:"Geçersiz istek."},413);
  let data;
  try { const raw=await request.text(); if(raw.length>256) return reply({error:"Geçersiz istek."},413); data=JSON.parse(raw); } catch {return reply({error:"Geçersiz istek."},400);}
  if (!ID.test(data?.visitor || "")) return reply({error:"Geçersiz ziyaretçi."},400);
  const day = analyticsDay();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.KINGTEAM_SESSION_SECRET), {name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const signature = await crypto.subtle.sign("HMAC",key,new TextEncoder().encode("kt-analytics-v1:"+day+":"+data.visitor));
  const visitor = Array.from(new Uint8Array(signature),b=>b.toString(16).padStart(2,"0")).join("");
  return stub.fetch("https://analytics.internal/internal/site-visit",{method:"POST",body:JSON.stringify({visitor,day})});
}
export function handleAnalyticsStorage(ctx, path, body) {
  const sql=ctx.storage.sql;
  analyticsSchema(sql);
  const today=analyticsDay(), oldest=dayBefore(today,364);
  if (path==="/internal/site-visit") {
    // Allow a request that crossed midnight while it was in flight.
    if (!KEY.test(body.visitor || "") || ![today,dayBefore(today,1)].includes(body.day)) return reply({error:"Geçersiz ziyaret."},400);
    ctx.storage.transactionSync(()=>{
      sql.exec("INSERT OR IGNORE INTO site_analytics_meta(key,value) VALUES('started',?)",body.day);
      sql.exec("INSERT INTO site_visits(day,visitor,views) VALUES(?,?,1) ON CONFLICT(day,visitor) DO UPDATE SET views=views+1",body.day,body.visitor);
      sql.exec("DELETE FROM site_visits WHERE day < ?",oldest);
    });
    return reply({ok:true});
  }
  const days=Number(body.days);
  if (![7,30,90,365].includes(days)) return reply({error:"Geçersiz tarih aralığı."},400);
  const start=dayBefore(today,days-1);
  const started=sql.exec("SELECT value FROM site_analytics_meta WHERE key='started'").toArray()[0]?.value || null;
  const rows=new Map(sql.exec("SELECT day, COUNT(*) AS visitors, SUM(views) AS views FROM site_visits WHERE day BETWEEN ? AND ? GROUP BY day",start,today).toArray().map(row=>[row.day,row]));
  const series=Array.from({length:days},(_,i)=>{
    const date=dayBefore(today,days-1-i), row=rows.get(date);
    return {date,visitors:started && date>=started ? Number(row?.visitors||0):null,views:started && date>=started ? Number(row?.views||0):null};
  });
  return reply({timezone:"Europe/Istanbul",started,series});
}
