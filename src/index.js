import { analyticsApi, handleAnalyticsStorage } from "./analytics.js";
import { setupShopierWebhook, handleShopierWebhook, getVipBridgeToken, getVipBridgeJobs, acknowledgeVipBridgeJob } from "./shopier-vip.js";
const SESSION_COOKIE = "__Host-kt_session";
const ADMIN_GATE_COOKIE = "__Host-kt_admin_gate";
const ADMIN_GATE_SECONDS = 6 * 60 * 60;
const STATE_COOKIE = "__Host-kt_steam_state";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;
const STEAM_OPENID = "https://steamcommunity.com/openid/login";
const OPENID_NS = "http://specs.openid.net/auth/2.0";
const CALLBACK_PATH = "/api/auth/steam/callback";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i >= 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
async function adminGateValid(request, env, steamId) {
  const secret = String(env.ADMIN_PANEL_PASSWORD || "");
  if (!secret) return false;
  const payload = await verifySignedValue(readCookie(request, ADMIN_GATE_COOKIE), secret);
  return !!payload && String(payload.steamId) === String(steamId) && Number(payload.expiresAt) > Date.now();
}
function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
}
function base64url(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decodeBase64url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return base64url(String.fromCharCode(...new Uint8Array(sig)));
}
async function signedValue(payload, secret) {
  const body = base64url(JSON.stringify(payload));
  return `${body}.${await hmac(body, secret)}`;
}
async function verifySignedValue(value, secret) {
  if (!value || !secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot < 1) return null;
  const body = value.slice(0, dot), signature = value.slice(dot + 1);
  const expected = await hmac(body, secret);
  if (signature.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < signature.length; i++) diff |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff) return null;
  try { return JSON.parse(decodeBase64url(body)); } catch { return null; }
}
function safeReturnPath(value, origin) {
  try {
    const url = new URL(value || "/", origin);
    return url.origin === origin ? url.pathname + url.search + url.hash : "/";
  } catch { return "/"; }
}
async function fetchSteamProfile(steamId, env) {
  const fallback = { steamId, name: "Steam Oyuncusu", avatar: "" };
  if (!env.STEAM_API_KEY) return fallback;
  try {
    const url = new URL("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/");
    url.searchParams.set("key", env.STEAM_API_KEY);
    url.searchParams.set("steamids", steamId);
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return fallback;
    const player = (await response.json()).response?.players?.[0];
    if (!player) return fallback;
    let rustHours = null;
    try {
      const gamesUrl = new URL("https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/");
      gamesUrl.searchParams.set("key", env.STEAM_API_KEY);
      gamesUrl.searchParams.set("steamid", steamId);
      gamesUrl.searchParams.set("include_appinfo", "false");
      gamesUrl.searchParams.set("appids_filter[0]", "252490");
      const gamesResponse = await fetch(gamesUrl, { signal: AbortSignal.timeout(8000) });
      if (gamesResponse.ok) {
        const games = await gamesResponse.json();
        const rust = games.response?.games?.find(g => Number(g.appid) === 252490);
        if (rust) rustHours = Math.round((Number(rust.playtime_forever) || 0) / 60);
      }
    } catch {}
    return { steamId, name: player.personaname || fallback.name, avatar: player.avatarfull || player.avatarmedium || "", rustHours };
  } catch { return fallback; }
}
function errorPage(message) {
  return new Response(`<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>KINGTEAM - Giriş Hatası</title><body style="background:#090807;color:#fff;font-family:Arial;text-align:center;padding:50px 20px"><h2 style="color:#ffb51b">KINGTEAM</h2><p>${message}</p><a style="color:#ffb51b" href="/">Ana sayfaya dön</a></body></html>`, {
    status: 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": cookie(STATE_COOKIE, "", 0) },
  });
}
async function startSteamLogin(request) {
  const url = new URL(request.url), state = randomToken();
  const returnPath = safeReturnPath(url.searchParams.get("return"), url.origin);
  const callbackUrl = `${url.origin}${CALLBACK_PATH}?state=${encodeURIComponent(state)}&return=${encodeURIComponent(returnPath)}`;
  const steamUrl = new URL(STEAM_OPENID);
  steamUrl.searchParams.set("openid.ns", OPENID_NS);
  steamUrl.searchParams.set("openid.mode", "checkid_setup");
  steamUrl.searchParams.set("openid.return_to", callbackUrl);
  steamUrl.searchParams.set("openid.realm", `${url.origin}/`);
  steamUrl.searchParams.set("openid.identity", "http://specs.openid.net/auth/2.0/identifier_select");
  steamUrl.searchParams.set("openid.claimed_id", "http://specs.openid.net/auth/2.0/identifier_select");
  return new Response(null, { status: 302, headers: { Location: steamUrl.toString(), "Cache-Control": "no-store", "Set-Cookie": cookie(STATE_COOKIE, state, STATE_SECONDS) } });
}
async function verifySteamResponse(params, callbackUrl) {
  if (params.get("openid.ns") !== OPENID_NS || params.get("openid.mode") !== "id_res" || params.get("openid.op_endpoint") !== STEAM_OPENID || params.get("openid.return_to") !== callbackUrl) return null;
  const claimedId = params.get("openid.claimed_id") || "", identity = params.get("openid.identity") || "";
  const match = claimedId.match(/^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);
  if (!match || identity !== claimedId) return null;
  const signed = (params.get("openid.signed") || "").split(",");
  if (!["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce", "assoc_handle"].every(x => signed.includes(x))) return null;
  const verification = new URLSearchParams(params);
  verification.set("openid.mode", "check_authentication");
  const response = await fetch(STEAM_OPENID, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: verification });
  if (!response.ok || !/is_valid:true/i.test(await response.text())) return null;
  return match[1];
}
async function steamCallback(request, env) {
  const url = new URL(request.url), state = url.searchParams.get("state") || "", stateCookie = readCookie(request, STATE_COOKIE);
  if (!state || !stateCookie || state !== stateCookie) return errorPage("Güvenlik doğrulaması başarısız. Lütfen yeniden giriş yapın.");
  if (url.searchParams.get("openid.mode") === "cancel") return errorPage("Steam giriş işlemi iptal edildi.");
  const returnPath = safeReturnPath(url.searchParams.get("return"), url.origin);
  const callbackUrl = `${url.origin}${CALLBACK_PATH}?state=${encodeURIComponent(state)}&return=${encodeURIComponent(returnPath)}`;
  let steamId;
  try { steamId = await verifySteamResponse(url.searchParams, callbackUrl); }
  catch { return errorPage("Steam doğrulama servisine ulaşılamadı."); }
  if (!steamId) return errorPage("Steam hesabı doğrulanamadı.");
  if (!env.KINGTEAM_SESSION_SECRET || env.KINGTEAM_SESSION_SECRET.length < 32) return errorPage("Sunucu oturum anahtarı ayarlanmamış. Yöneticiyle iletişime geçin.");
  const user = await fetchSteamProfile(steamId, env);
  try {
    const ns = env.KINGTEAM_WALLET_DO;
    if (ns) await ns.get(ns.idFromName("kingteam-wallet-global")).fetch("https://wallet.internal/internal/login-event", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ steamId, name: user.name || "Steam oyuncusu" })
    });
  } catch (error) { console.error("Steam giriş kaydı yazılamadı:", error); }
  const token = await signedValue({ ...user, expiresAt: Date.now() + SESSION_SECONDS * 1000 }, env.KINGTEAM_SESSION_SECRET);
  const headers = new Headers({ Location: returnPath, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", cookie(SESSION_COOKIE, token, SESSION_SECONDS));
  headers.append("Set-Cookie", cookie(STATE_COOKIE, "", 0));
  return new Response(null, { status: 302, headers });
}

async function getSessionUser(request, env) {
  const user = await verifySignedValue(readCookie(request, SESSION_COOKIE), env.KINGTEAM_SESSION_SECRET || "");
  if (!user || user.expiresAt <= Date.now()) return null;
  return user;
}
const ADMIN_STEAM_IDS = new Set(["76561199192137522", "76561199415153489"]);
const PERSONAL_PROMO_CODE = "KG-RIHLET-ER-2026";
const LIMITED_PROMO_CODE_SHA256 = "d58c9e132a81325dd909d2296e9737a77cc1e4d6a082b3f53b610943127aa64a";
const PERSONAL_500K_PROMO_SHA256 = "0db5568641ae9e5f5b11815e88894672a4921843057100c9a6a7b39346771591";
const PERSONAL_500K_PROMO_2_SHA256 = "ee2ec31cb38b595ced08166e4ae8fd370b069fe7c14af48d699c202994b85fbb";
async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value))));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}
const AD_TTL_MS = 24 * 60 * 60 * 1000;
function pruneExpiredAds(value) {
  const data = value && typeof value === "object" ? value : { players: [], clans: [] };
  let changed = false;
  const cutoff = Date.now() - AD_TTL_MS;
  for (const type of ["players", "clans"]) {
    const list = Array.isArray(data[type]) ? data[type] : [];
    const kept = list.filter(item => {
      const created = Date.parse(item?.createdAt || "");
      // Tarihi olmayan/eski biçimli kayıtlar güvenilir bir 24 saatlik süreye sahip
      // olmadığından aktif ilan sayılmaz; hatalı eski kayıtlar da kullanıcıyı kilitlemesin.
      return Number.isFinite(created) && created > cutoff;
    });
    if (kept.length !== list.length || !Array.isArray(data[type])) changed = true;
    data[type] = kept;
  }
  return { data, changed };
}
async function handleAdsApi(request, env) {
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return json({ error: "KINGTEAM_SESSIONS KV bağlantısı ayarlanmamış." }, 503);
  const key = "community-ads-v1";
  // İlanlar herkese açık okunur; giriş yalnızca oluşturma/silme için zorunludur.
  if (request.method === "GET") {
    const stored = await kv.get(key, "json");
    const { data, changed } = pruneExpiredAds(stored);
    // Expired entries are hidden on reads; the next mutation prunes them.
    return json({ ads: data });
  }
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: "İlan oluşturmak veya silmek için Steam ile giriş yapmalısın." }, 401);
  if (request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const type = body.type;
    const item = body.item;
    if (!["players", "clans"].includes(type) || !item || typeof item !== "object") return json({ error: "İlan bilgileri geçersiz." }, 400);
    const clean = {
      id: String(item.id || crypto.randomUUID()).slice(0, 80),
      ownerId: user.steamId,
      name: String(type === "players" ? (user.name || item.name || "Steam Oyuncusu") : (item.name || "")).trim().slice(0, 48),
      avatar: String(user.avatar || "").slice(0, 500),
      rustHours: user.rustHours != null && Number.isFinite(Number(user.rustHours)) ? Number(user.rustHours) : null,
      activity: String(item.activity || "").slice(0, 40),
      age: String(item.age || "").slice(0, 20),
      mic: String(item.mic || "").slice(0, 10),
      contact: String(item.contact || "").trim().slice(0, 100),
      region: String(item.region || "").slice(0, 40),
      style: String(item.style || "").slice(0, 40),
      desc: String(item.desc || "Yeni ilan").trim().slice(0, 240),
      createdAt: new Date().toISOString()
    };
    if (!clean.name || !clean.contact) return json({ error: "İlan adı ve iletişim bilgisi gerekli." }, 400);
    if (type === "clans") {
      clean.members = Math.max(1, Math.min(4, Math.trunc(Number(item.members) || 1))); clean.maxMembers = 4;
      clean.recruiting = clean.members === 4 || item.recruiting === "Alım kapalı" ? "Alım kapalı" : "Alım açık";
      clean.minHours = Math.max(0, Math.min(100000, Math.trunc(Number(item.minHours) || 0)));
    }
    const stored = await kv.get(key, "json");
    const { data } = pruneExpiredAds(stored);
    const steamId = String(user.steamId || "").trim();
    // Aynı hesaba ait eski/gizli kayıt varsa kullanıcıyı hatalı biçimde kilitleme.
    // Yeni ilanı kaydederken hesaba ait önceki kayıtları iki kategoriden de temizle;
    // böylece hesap başına toplam bir aktif ilan kuralı korunur.
    data.players = data.players.filter(x => String(x?.ownerId || "").trim() !== steamId);
    data.clans = data.clans.filter(x => String(x?.ownerId || "").trim() !== steamId);
    data[type].unshift(clean);
    data[type] = data[type].slice(0, 500);
    await kv.put(key, JSON.stringify(data));
    return json({ ok: true, item: clean });
  }
  if (request.method === "DELETE") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const type = body.type, id = String(body.id || "");
    if (!["players", "clans"].includes(type) || !id) return json({ error: "İlan bilgileri geçersiz." }, 400);
    const stored = await kv.get(key, "json");
    const { data } = pruneExpiredAds(stored);
    const list = Array.isArray(data[type]) ? data[type] : [];
    const before = list.length;
    data[type] = list.filter(x => !(x.id === id && x.ownerId === user.steamId));
    if (data[type].length === before) return json({ error: "Bu ilan sana ait değil veya artık mevcut değil." }, 403);
    await kv.put(key, JSON.stringify(data));
    return json({ ok: true });
  }
  return json({ error: "Method not allowed" }, 405);
}


async function handleInvitesApi(request, env) {
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return json({ error: "KINGTEAM_SESSIONS KV bağlantısı ayarlanmamış." }, 503);
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: "Davetler için Steam ile giriş yapmalısın." }, 401);
  const key = `invite-inbox:${user.steamId}`;
  if (request.method === "GET") {
    const invites = await kv.get(key, "json") || [];
    return json({ invites: Array.isArray(invites) ? invites : [] });
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
  if (request.method === "POST") {
    const target = String(body.targetSteamId || "");
    if (!/^\d{17}$/.test(target)) return json({ error: "Bu ilana bağlı bir Steam hesabı bulunamadı; davet gönderilemedi." }, 400);
    if (target === user.steamId) return json({ error: "Kendine davet gönderemezsin." }, 400);
    const invite = {
      id: crypto.randomUUID(), fromSteamId: user.steamId,
      fromName: String(user.name || "Steam kullanıcısı").slice(0, 48),
      fromAvatar: String(user.avatar || "").slice(0, 500),
      toSteamId: target, message: String(body.message || "").trim().slice(0, 220),
      createdAt: new Date().toISOString(), status: "pending", read: false
    };
    const inbox = await kv.get(`invite-inbox:${target}`, "json") || [];
    const list = Array.isArray(inbox) ? inbox : [];
    list.unshift(invite);
    await kv.put(`invite-inbox:${target}`, JSON.stringify(list.slice(0, 100)));
    return json({ ok: true, invite });
  }
  if (request.method === "PATCH") {
    const id = String(body.id || ""), status = String(body.status || "");
    if (!id || !["accepted", "declined", "read"].includes(status)) return json({ error: "Davet işlemi geçersiz." }, 400);
    const list = await kv.get(key, "json") || [];
    const invites = Array.isArray(list) ? list : [];
    const invite = invites.find(x => x.id === id);
    if (!invite) return json({ error: "Davet bulunamadı." }, 404);
    invite.status = status === "read" ? invite.status : status;
    invite.read = true;
    await kv.put(key, JSON.stringify(invites));
    return json({ ok: true, invite });
  }
  return json({ error: "Method not allowed" }, 405);
}

async function handleAdminApi(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: "Admin paneli için Steam ile giriş yapmalısın." }, 401);
  if (!ADMIN_STEAM_IDS.has(String(user.steamId))) return json({ error: "Bu işlem için yönetici yetkisi gerekli." }, 403);
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return json({ error: "KINGTEAM_SESSIONS KV bağlantısı ayarlanmamış." }, 503);
  const key = "community-ads-v1";
  if (request.method === "GET") {
    const stored = await kv.get(key, "json");
    const { data, changed } = pruneExpiredAds(stored);
    // Expired entries are hidden on reads; the next mutation prunes them.
    return json({ ok: true, ads: data, admin: { steamId: user.steamId, name: user.name } });
  }
  if (request.method === "DELETE") {
    let body; try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const type = String(body.type || ""), id = String(body.id || "");
    if (!["players", "clans"].includes(type) || !id) return json({ error: "İlan bilgileri geçersiz." }, 400);
    const stored = await kv.get(key, "json");
    const { data } = pruneExpiredAds(stored);
    const before = data[type].length;
    data[type] = data[type].filter(item => String(item.id) !== id);
    if (data[type].length === before) return json({ error: "İlan bulunamadı." }, 404);
    await kv.put(key, JSON.stringify(data));
    return json({ ok: true, ads: data });
  }
  return json({ error: "Method not allowed" }, 405);
}

const REQUEST_TYPES = {
  "admin-application": "Admin başvurusu",
  support: "Destek talebi",
  report: "Şikayet / rapor",
  suggestion: "Öneri / istek"
};
async function handleCommunityRequest(request, env) {
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return json({ error: "KINGTEAM_SESSIONS KV bağlantısı ayarlanmamış." }, 503);
  let form;
  try { form = await request.formData(); } catch { return json({ error: "Form verileri okunamadı." }, 400); }
  const type = String(form.get("type") || "");
  if (!Object.hasOwn(REQUEST_TYPES, type)) return json({ error: "Form türü geçersiz." }, 400);
  const remoteAddress = request.headers.get("CF-Connecting-IP") || "unknown";
  const rateKey = `community-request-rate:${await hmac(remoteAddress, env.KINGTEAM_SESSION_SECRET || "")}`;
  const rateCount = Number(await kv.get(rateKey) || 0);
  if (rateCount >= 5) return json({ error: "Kısa sürede çok fazla form gönderdin. Birkaç dakika sonra tekrar dene." }, 429);
  await kv.put(rateKey, String(rateCount + 1), { expirationTtl: 600 });
  let fields;
  try { fields = JSON.parse(String(form.get("fields") || "{}")); } catch { return json({ error: "Form alanları geçersiz." }, 400); }
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return json({ error: "Form alanları geçersiz." }, 400);
  const cleanFields = Object.fromEntries(Object.entries(fields).slice(0, 12).map(([label, value]) => [
    String(label).trim().slice(0, 60), String(value || "").trim().slice(0, 1800)
  ]).filter(([label, value]) => label && value));
  if (!Object.keys(cleanFields).length) return json({ error: "Form açıklaması boş olamaz." }, 400);
  const files = form.getAll("attachments").filter(file => file && typeof file === "object" && typeof file.arrayBuffer === "function" && file.size > 0);
  if (files.length > 5 || files.reduce((sum, file) => sum + file.size, 0) > 8 * 1024 * 1024) return json({ error: "En fazla 5 dosya ve toplam 8 MB ekleyebilirsin." }, 413);
  const user = await getSessionUser(request, env);
  const item = {
    id: crypto.randomUUID(), type, typeLabel: REQUEST_TYPES[type], fields: cleanFields,
    files: files.map(file => String(file.name || "Dosya").slice(0, 120)),
    steamId: user?.steamId || "", sender: user?.name || "Ziyaretçi",
    status: "new", createdAt: new Date().toISOString(), discordSent: false
  };
  const key = "community-requests-v1";
  if(files.length){
    for(let i=0;i<files.length;i++){
      await kv.put("kt-request-file:"+item.id+":"+i,await files[i].arrayBuffer(),{expirationTtl:604800});
    }
    item.attachmentExpiry=Date.now()+604800000;
  }

  let discordSent = false;
  const webhook = String(env.DISCORD_WEBHOOK_URL || "").trim();
  if (webhook) {
    const details = Object.entries(cleanFields).map(([label, value]) => `**${label}**\n${value}`).join("\n\n").slice(0, 1600);
    const payload = { content: `📨 **${REQUEST_TYPES[type]}**\n${details}${user?.steamId ? `\n\nSteam ID: ${user.steamId}` : ""}`, allowed_mentions: { parse: [] } };
    try {
      let discordResponse;
      if (files.length) {
        const discordForm = new FormData();
        discordForm.set("payload_json", JSON.stringify(payload));
        files.forEach((file, index) => discordForm.append(`files[${index}]`, file, String(file.name || `ek-${index + 1}`)));
        discordResponse = await fetch(webhook, { method: "POST", body: discordForm, signal: AbortSignal.timeout(12000) });
      } else {
        discordResponse = await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(12000) });
      }
      discordSent = discordResponse.ok;
    } catch (error) { console.error("Discord bildirim isteği başarısız oldu:", error); }
  }
  item.discordSent = discordSent;
  const latest = await kv.get(key, "json");
  const updated = Array.isArray(latest) ? latest : [];
  updated.unshift(item);
  await kv.put(key, JSON.stringify(updated.slice(0, 300)));
  return json({ ok: true, discordSent, item }, 201);
}
async function handleAdminRequestsApi(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: "Admin paneli için Steam ile giriş yapmalısın." }, 401);
  if (!ADMIN_STEAM_IDS.has(String(user.steamId))) return json({ error: "Bu işlem için yönetici yetkisi gerekli." }, 403);
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return json({ error: "KINGTEAM_SESSIONS KV bağlantısı ayarlanmamış." }, 503);
  const key = "community-requests-v1";
  if (request.method === "GET") {
    const stored = await kv.get(key, "json");
    return json({ ok: true, requests: Array.isArray(stored) ? stored : [] });
  }
  if (request.method === "PATCH") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const id = String(body.id || ""), status = String(body.status || "");
    if (!id || !["new", "seen", "closed"].includes(status)) return json({ error: "Başvuru durumu geçersiz." }, 400);
    const stored = await kv.get(key, "json");
    const requests = Array.isArray(stored) ? stored : [];
    const item = requests.find(entry => entry.id === id);
    if (!item) return json({ error: "Başvuru bulunamadı." }, 404);
    item.status = status;
    await kv.put(key, JSON.stringify(requests));
    return json({ ok: true, item });
  }
  return json({ error: "Method not allowed" }, 405);
}

const RUST_SERVER = { address: "157.85.85.77:25954", queryAddress: "157.85.85.77:25955", joinAddress: "dual-magenta-centipede.shockbyte.gg:25954" };
async function handleServerStatus(env) {
  // A recent authenticated Rust heartbeat takes priority over Steam discovery.
  const ns = env.KINGTEAM_WALLET_DO;
  if (ns) {
    try {
      const res = await ns.get(ns.idFromName("kingteam-clans-v1")).fetch("https://clans.internal/internal/clan-ranking?status=1");
      if (res.ok) {
        const {server,updated} = await res.json();
        if (server && Date.now()-updated < 150000) {
          return json({ online:true, address:RUST_SERVER.address, players:server.online,
            maxPlayers:server.capacity || 30, mapSize:server.size, lastWipe:server.wipe, updated });
        }
      }
    } catch { /* Fall back to Steam if the Rust bridge is unavailable. */ }
  }
  const endpoint = new URL("https://api.steampowered.com/ISteamApps/GetServersAtAddress/v1/");
  endpoint.searchParams.set("addr", RUST_SERVER.queryAddress);
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return json({ online: false, address: RUST_SERVER.address, maxPlayers: 30, error: "Steam sunucu sorgusu başarısız." }, 502, { "Cache-Control": "public, max-age=5" });
    const result = await response.json();
    const servers = Array.isArray(result.response?.servers) ? result.response.servers : [];
    const server = servers.find(item => Number(item.appid) === 252490) || servers[0];
    if (!server) return json({ online: false, address: RUST_SERVER.address, maxPlayers: 30 }, 200, { "Cache-Control": "public, max-age=5" });
    const playerCount = server.players == null ? null : Number(server.players);
    const maxPlayers = Number(server.max_players);
    return json({
      online: true,
      address: RUST_SERVER.address,
      name: String(server.name || "KING TEAM").slice(0, 100),
      players: Number.isFinite(playerCount) ? Math.max(0, Math.floor(playerCount)) : null,
      maxPlayers: Number.isFinite(maxPlayers) && maxPlayers > 0 ? Math.floor(maxPlayers) : 30,
      map: String(server.map || "")
    }, 200, { "Cache-Control": "public, max-age=5" });
  } catch (error) {
    console.error("Rust sunucu durumu alınamadı:", error);
    return json({ online: false, address: RUST_SERVER.address, maxPlayers: 30, error: "Sunucu durumu alınamadı." }, 502, { "Cache-Control": "public, max-age=5" });
  }
}


async function handleKingTeamWalletApi(request, env) {
  const user = await getSessionUser(request, env);
  if (!user || !/^7656119\d{10}$/.test(String(user.steamId || ""))) return json({ error: "KingCoin için Steam ile giriş yapmalısın." }, 401);
  const namespace = env.KINGTEAM_WALLET_DO;
  if (!namespace) return json({ error: "KingCoin cüzdan servisi henüz etkinleştirilmedi." }, 503);
  const stub = namespace.get(namespace.idFromName("kingteam-wallet-global"));
  const url = new URL(request.url);
  let internalPath = "/internal/wallet";
  const payload = { steamId: String(user.steamId) };
  if (url.pathname === "/api/wallet/daily-claim" && request.method === "POST") {
    internalPath = "/internal/daily-claim";
  } else if (url.pathname === "/api/wallet/vip-purchase" && request.method === "POST") {
    internalPath = "/internal/vip-purchase";
    let body;
    try { body = await request.json(); } catch { return json({ error: "Satın alma isteği okunamadı." }, 400); }
    payload.rank = String(body.rank || "");
    payload.requestId = String(body.requestId || "");
    payload.replaceMembership = body.replaceMembership === true;
    try { payload.shopierMembership = await env.KINGTEAM_SESSIONS?.get("vip-membership:" + String(user.steamId), "json") || null; } catch { payload.shopierMembership = null; }
  } else if (url.pathname === "/api/wallet/promo-redeem" && request.method === "POST") {
    internalPath = "/internal/promo-redeem";
    let body;
    try { body = await request.json(); } catch { return json({ error: "Kod okunamadı." }, 400); }
    payload.code = String(body.code || "");

  } else if (url.pathname !== "/api/wallet" || request.method !== "GET") {
    return json({ error: "Method not allowed" }, 405);
  }
  const response = await stub.fetch("https://wallet.internal" + internalPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const responseText = await response.text();
  let result;
  try { result = JSON.parse(responseText); } catch { return new Response(responseText, { status: response.status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } }); }
  if (result.wallet) {
    const candidates = [];
    if (result.wallet.ownMembership) candidates.push(result.wallet.ownMembership);
    for (const item of Array.isArray(result.wallet.history) ? result.wallet.history : []) {
      const match = String(item.label || "").match(/^(ER|YÜZBAŞI|ORGENERAL) VIP satın alımı · (\d+) gün$/u);
      const purchasedAt = Date.parse(item.date || "");
      if (!match || !Number.isFinite(purchasedAt)) continue;
      candidates.push({ rank: match[1], purchasedAt, expiresAt: purchasedAt + Number(match[2]) * 24 * 60 * 60 * 1000 });
    }
    try {
      const shopier = await env.KINGTEAM_SESSIONS?.get("vip-membership:" + String(user.steamId), "json");
      if (shopier) candidates.push(shopier);
    } catch (error) { console.error("VIP üyelik kaydı okunamadı:", error); }
    const latest = candidates.sort((a, b) => Number(b.purchasedAt) - Number(a.purchasedAt))[0];
    const active = latest && Number(latest.expiresAt) > Date.now() ? latest : null;
    delete result.wallet.ownMembership;
    result.wallet.membership = active ? { rank: active.rank, purchasedAt: Number(active.purchasedAt), expiresAt: Number(active.expiresAt) } : null;
  }
  return json(result, response.status);
}

// The Rust server publishes a full snapshot. No player names or Steam IDs are stored.
async function clanToken(env) {
  if (!env.KINGTEAM_SESSION_SECRET || env.KINGTEAM_SESSION_SECRET.length < 32) return null;
  return hmac("kingteam/clan-ranking/write/v1", env.KINGTEAM_SESSION_SECRET);
}

function cleanClanBoard(data) {
  if (!data || typeof data.version !== "string" || !/^[0-9]{18,19}$/.test(data.version) ||
      typeof data.season !== "string" || !/^[0-9a-f]{32}$/.test(data.season) ||
      !Array.isArray(data.rows) || data.rows.length > 100) return null;
  const rows = [], tags = new Set();
  for (const row of data.rows) {
    if (!row || typeof row.tag !== "string" || !/^[A-Z0-9]{2,4}$/.test(row.tag) || tags.has(row.tag) ||
        !Number.isInteger(row.members) || row.members < 1 || row.members > 8 || row.score > 100) return null;
    const record = { tag: row.tag, members: row.members };
    tags.add(row.tag);
    for (const key of ["score", "kills", "loot", "barrels", "crates", "ore", "wood", "totalKills"]) {
      const n = row[key];
      if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) return null;
      record[key] = n;
    }
    rows.push(record);
  }
  const result = { season: data.season, version: data.version, rows };
  // Legacy versions publish only rows. Keep those clients working during the rollout.
  if (data.players === undefined && data.kills === undefined && data.server === undefined) return result;
  for (const category of ["players","kills"]) {
    const list = data[category];
    if (!Array.isArray(list) || list.length > 100) return null;
    result[category] = [];
    for (const r of list) {
      if (!r || typeof r.name !== "string" || r.name.length > 44 || !r.name.trim() ||
          typeof r.tag !== "string" || (r.tag !== "" && !/^[A-Z0-9]{2,4}$/.test(r.tag)) ||
          r.score > 100 || (category === "kills" && !r.kills)) return null;
      const player = { name:r.name, tag:r.tag };
      for (const key of ["kills","score","loot","wood","ore","crates","barrels"]) {
        if (!Number.isFinite(r[key]) || r[key] < 0 || r[key] > Number.MAX_SAFE_INTEGER ||
            (key !== "score" && key !== "loot" && !Number.isInteger(r[key]))) return null;
        player[key] = r[key];
      }
      result[category].push(player);
    }
    result[category].sort((a,b)=>category==="kills" ? b.kills-a.kills || b.loot-a.loot :
        b.score-a.score || b.kills-a.kills || b.loot-a.loot);
  }
  const s = data.server;
  if (!s || ![s.online,s.capacity,s.size].every(x=>Number.isSafeInteger(x) && x>=0 && x<=100000) ||
      typeof s.wipe !== "string" || s.wipe.length > 48 || !Number.isFinite(Date.parse(s.wipe))) return null;
  result.server = {online:s.online,capacity:s.capacity,size:s.size,wipe:new Date(s.wipe).toISOString()};
  return result;
}

async function clanBoard(request, env) {
  const ns = env.KINGTEAM_WALLET_DO;
  if (!ns) return json({error: "Sıralama hazır değil."}, 503);
  const board = ns.get(ns.idFromName("kingteam-clans-v1"));
  const endpoint = "https://clans.internal/internal/clan-ranking";
  if (request.method === "GET") return board.fetch(endpoint);
  if (request.method !== "POST") return json({error: "Geçersiz yöntem."}, 405);
  const token = await clanToken(env);
  if (!token) return json({error: "Bağlantı hazırlanamadı."}, 503);
  const provided = request.headers.get("Authorization") || "";
  const wanted = "Bearer " + token;
  let mismatch = provided.length ^ wanted.length;
  for (let i = 0; i < wanted.length; i++) mismatch |= (provided.charCodeAt(i) || 0) ^ wanted.charCodeAt(i);
  if (mismatch) return json({error: "Yetkisiz istek."}, 403);
  if (Number(request.headers.get("content-length")) > 131072) return json({error:"Veri çok büyük."}, 413);
  const raw = await request.text();
  if (raw.length > 131072) return json({error:"Veri çok büyük."}, 413);
  let snapshot;
  try { snapshot = cleanClanBoard(JSON.parse(raw)); } catch {}
  if (!snapshot) return json({error:"Geçersiz sıralama."}, 400);
  return board.fetch(endpoint, {method:"POST", body:JSON.stringify(snapshot)});
}

async function handleRequest(request, env) {
  const url = new URL(request.url), path = url.pathname;
  if (path === "/api/admin/password/login" && request.method === "POST") {
    const admin = await getSessionUser(request, env);
    if (!admin || !ADMIN_STEAM_IDS.has(String(admin.steamId))) return json({ error: "Önce yetkili Steam hesabınla giriş yapmalısın." }, 403);
    const secret = String(env.ADMIN_PANEL_PASSWORD || "");
    if (!secret) return json({ error: "Admin parolası Cloudflare Worker gizli ayarına eklenmemiş." }, 503);
    let body;
    try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const supplied = String(body.password || "");
    const suppliedHash = await sha256Hex(supplied), secretHash = await sha256Hex(secret);
    let mismatch = suppliedHash.length ^ secretHash.length;
    for (let i = 0; i < Math.max(suppliedHash.length, secretHash.length); i++) mismatch |= (suppliedHash.charCodeAt(i) || 0) ^ (secretHash.charCodeAt(i) || 0);
    if (!supplied || supplied.length > 256 || mismatch) return json({ error: "Parola yanlış." }, 403);
    const expiresAt = Date.now() + ADMIN_GATE_SECONDS * 1000;
    const value = await signedValue({ steamId: String(admin.steamId), expiresAt }, secret);
    return json({ ok: true }, 200, { "Set-Cookie": cookie(ADMIN_GATE_COOKIE, value, ADMIN_GATE_SECONDS) });
  }
  if (path === "/api/admin/password/logout" && request.method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": cookie(ADMIN_GATE_COOKIE, "", 0) });
  }
  if (path.startsWith("/api/admin/")) {
    const admin = await getSessionUser(request, env);
    if (!admin || !ADMIN_STEAM_IDS.has(String(admin.steamId))) return json({ error: "Yönetici Steam girişi gerekli." }, 403);
    if (!(await adminGateValid(request, env, admin.steamId))) return json({ error: "Admin paneli parolası gerekli." }, 401);
  }
  if (path === "/api/analytics/visit") return analyticsApi(request, env);
  if (path === "/api/admin/request-file" && request.method==="GET") {
    const id=url.searchParams.get("id")||"", index=url.searchParams.get("index")||"";
    if(!/^[0-9a-f-]{36}$/.test(id)||!/^[0-4]$/.test(index))return json({error:"Ek bulunamadı."},404);
    const file=await env.KINGTEAM_SESSIONS.get("kt-request-file:"+id+":"+index,"arrayBuffer");
    if(!file)return json({error:"Ek bulunamadı veya saklama süresi doldu."},404);
    return new Response(file,{headers:{"Content-Type":"application/octet-stream","Content-Disposition":"attachment","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
  }
  if (path === "/api/admin/analytics") return analyticsApi(request, env, true);
  if (path === "/api/admin/clans/config" && request.method === "GET") {
    const token = await clanToken(env);
    if (!token) return json({error:"Sunucu anahtarı eksik."}, 503);
    return json({Endpoint: new URL("/api/kt-clans", request.url).href, Token:token}, 200, {
      "Content-Disposition": 'attachment; filename="Clans.json"', "X-Content-Type-Options":"nosniff"
    });
  }
  if (path === "/api/kt-clans") return clanBoard(request, env);
  if (path === "/api/wallet" || path === "/api/wallet/daily-claim" || path === "/api/wallet/vip-purchase" || path === "/api/wallet/promo-redeem") return handleKingTeamWalletApi(request, env);
  if (path === "/api/admin/vip-promo-codes" && request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const rank = String(body.rank || "").trim().toLocaleUpperCase("tr-TR");
    const days = Number(body.days), maxUses = Number(body.maxUses);
    if (!["ER", "YÜZBAŞI", "ORGENERAL"].includes(rank) || !Number.isInteger(days) || days < 1 || days > 365 || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
      return json({ error: "Rütbe, gün veya kullanım sayısı geçersiz." }, 400);
    }
    const namespace = env.KINGTEAM_WALLET_DO;
    if (!namespace) return json({ error: "Promosyon kayıt servisi ayarlı değil." }, 503);
    const code = "KG-" + rank.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z]/g, "") + "-" + randomToken().slice(0, 20).toUpperCase();
    const codeHash = await sha256Hex(code);
    const stub = namespace.get(namespace.idFromName("kingteam-wallet-global"));
    const response = await stub.fetch("https://wallet.internal/internal/create-vip-promo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codeHash, rank, days, maxUses })
    });
    const result = await response.json();
    if (!response.ok || !result.ok) return json({ error: result.error || "Kod oluşturulamadı." }, response.status || 500);
    return json({ ok: true, code, rank, days, maxUses });
  }
  if (path === "/api/admin/coin-promo-codes" && request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "Geçersiz istek." }, 400); }
    const amount = Number(body.amount), maxUses = Number(body.maxUses);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) return json({ error: "KingCoin miktarı veya kullanım sayısı geçersiz." }, 400);
    const namespace = env.KINGTEAM_WALLET_DO;
    if (!namespace) return json({ error: "Promosyon kayıt servisi ayarlı değil." }, 503);
    const code = "KG-KCOIN-" + randomToken().slice(0, 24).toUpperCase();
    const codeHash = await sha256Hex(code);
    const stub = namespace.get(namespace.idFromName("kingteam-wallet-global"));
    const response = await stub.fetch("https://wallet.internal/internal/create-coin-promo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codeHash, amount, maxUses }) });
    const result = await response.json();
    if (!response.ok || !result.ok) return json({ error: result.error || "Kod oluşturulamadı." }, response.status || 500);
    return json({ ok: true, code, amount, maxUses });
  }
  if (path === "/api/admin/visitors" && request.method === "GET") {
    const admin = await getSessionUser(request, env);
    if (!admin || !ADMIN_STEAM_IDS.has(String(admin.steamId))) return json({ error: "Yönetici girişi gerekli." }, 403);
    const ns = env.KINGTEAM_WALLET_DO;
    if (!ns) return json({ error: "Kayıt servisi ayarlı değil." }, 503);
    const stub = ns.get(ns.idFromName("kingteam-wallet-global"));
    const response = await stub.fetch("https://wallet.internal/internal/login-events", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (path === "/api/shopier/webhook" && request.method === "POST") return handleShopierWebhook(request, env);
  if (path === "/api/vip-bridge/jobs" && request.method === "GET") return getVipBridgeJobs(request, env);
  if (path === "/api/vip-bridge/ack" && request.method === "POST") return acknowledgeVipBridgeJob(request, env);
  if (path === "/api/admin/shopier/setup" && request.method === "POST") {
    const admin = await getSessionUser(request, env);
    if (!admin || !ADMIN_STEAM_IDS.has(String(admin.steamId))) return json({ error: "Yönetici girişi gerekli." }, 403);
    return setupShopierWebhook(request, env);
  }
  if (path === "/api/admin/vip-bridge/token" && request.method === "GET") {
    const admin = await getSessionUser(request, env);
    if (!admin || !ADMIN_STEAM_IDS.has(String(admin.steamId))) return json({ error: "Yönetici girişi gerekli." }, 403);
    return getVipBridgeToken(env);
  }
  if (path === "/api/server-status" && request.method === "GET") return handleServerStatus(env);
  if (path === "/api/ads" && ["GET", "POST", "DELETE"].includes(request.method)) return handleAdsApi(request, env);
  if (path === "/api/admin/ads" && ["GET", "DELETE"].includes(request.method)) return handleAdminApi(request, env);
  if (path === "/api/requests" && request.method === "POST") return handleCommunityRequest(request, env);
  if (path === "/api/admin/requests" && ["GET", "PATCH"].includes(request.method)) return handleAdminRequestsApi(request, env);
  if (path === "/api/invites" && ["GET", "POST", "PATCH"].includes(request.method)) return handleInvitesApi(request, env);
  if (path === "/api/auth/steam" && request.method === "GET") return startSteamLogin(request);
  if (path === CALLBACK_PATH && request.method === "GET") return steamCallback(request, env);
  if (path === "/api/me" && request.method === "GET") {
    const user = await verifySignedValue(readCookie(request, SESSION_COOKIE), env.KINGTEAM_SESSION_SECRET || "");
    if (!user || user.expiresAt <= Date.now()) return json({ authenticated: false });
    return json({ authenticated: true, steamLinked: true, steamId: user.steamId, name: user.name, avatar: user.avatar, rustHours: user.rustHours ?? null, isAdmin: ADMIN_STEAM_IDS.has(String(user.steamId)) });
  }
  if (path === "/api/logout" && (request.method === "GET" || request.method === "POST")) {
    const headers = new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
    headers.append("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
    headers.append("Set-Cookie", cookie(ADMIN_GATE_COOKIE, "", 0));
    return new Response(JSON.stringify({ok:true}),{headers});
  }
  if (path.startsWith("/api/")) return json({error:"API uç noktası veya yöntem bulunamadı."},404);
  return env.ASSETS.fetch(request);
}
export default {
  async fetch(request, env) {
    try { return await handleRequest(request, env); }
    catch (error) { console.error("KINGTEAM Worker error:", error); return json({ error: "Sunucu hatası oluştu." }, 500); }
  },
};


export class KingTeamWalletDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS wallets (steam_id TEXT PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0, last_daily TEXT NOT NULL DEFAULT '')");
    sql.exec("CREATE TABLE IF NOT EXISTS wallet_history (id INTEGER PRIMARY KEY AUTOINCREMENT, steam_id TEXT NOT NULL, label TEXT NOT NULL, delta INTEGER NOT NULL, created_at INTEGER NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS wallet_history_by_player ON wallet_history (steam_id, id DESC)");
    sql.exec("CREATE TABLE IF NOT EXISTS vip_jobs (order_id TEXT PRIMARY KEY, steam_id TEXT NOT NULL, rank TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS vip_requests (steam_id TEXT NOT NULL, request_id TEXT NOT NULL, order_id TEXT NOT NULL, rank TEXT NOT NULL, PRIMARY KEY (steam_id, request_id))");
    sql.exec("CREATE TABLE IF NOT EXISTS promo_redemptions (code TEXT NOT NULL, steam_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (code, steam_id))");
    sql.exec("CREATE TABLE IF NOT EXISTS vip_promo_codes (code_hash TEXT PRIMARY KEY, rank TEXT NOT NULL, days INTEGER NOT NULL, max_uses INTEGER NOT NULL, created_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS coin_promo_codes (code_hash TEXT PRIMARY KEY, amount INTEGER NOT NULL, max_uses INTEGER NOT NULL, created_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS vip_purchase_locks (steam_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS wallet_membership (steam_id TEXT PRIMARY KEY, rank TEXT NOT NULL, purchased_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS steam_login_events (id INTEGER PRIMARY KEY AUTOINCREMENT, steam_id TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL)");
  }

  todayKey() {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  randomInt(max) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0];
    return Math.floor((value / 0x100000000) * max);
  }

  wallet(steamId) {
    const sql = this.ctx.storage.sql;
    const row = sql.exec("SELECT balance, last_daily FROM wallets WHERE steam_id = ?", steamId).toArray()[0] || { balance: 0, last_daily: "" };
    const history = sql.exec(
      "SELECT label, delta, created_at FROM wallet_history WHERE steam_id = ? ORDER BY id DESC LIMIT 100",
      steamId
    ).toArray().map(item => ({ label: item.label, delta: Number(item.delta), date: new Date(Number(item.created_at)).toISOString() }));
    return {
      balance: Number(row.balance) || 0,
      history,
      canClaimToday: String(row.last_daily || "") !== this.todayKey(),
      lastDaily: row.last_daily || "",
      ownMembership: this.ownMembership(steamId)
    };
  }

  ownMembership(steamId) {
    const sql=this.ctx.storage.sql;
    const current=sql.exec("SELECT rank, purchased_at AS purchasedAt, expires_at AS expiresAt FROM wallet_membership WHERE steam_id=?",steamId).toArray()[0];
    if(current)return current;
    // Existing wallets are backfilled lazily from their retained VIP transaction history.
    const rows=sql.exec("SELECT label, created_at FROM wallet_history WHERE steam_id=? AND label LIKE '% VIP satın alımı · % gün' ORDER BY id DESC",steamId).toArray();
    for(const item of rows){
      const membership=this.membershipFromLabel(item.label,Number(item.created_at));
      if(membership)return membership;
    }
    return null;
  }

  membershipFromLabel(label, now) {
    const match=String(label).match(/^(ER|YÜZBAŞI|ORGENERAL) VIP satın alımı · (\d+) gün$/u);
    return match ? {rank:match[1],purchasedAt:now,expiresAt:now+Number(match[2])*86400000} : null;
  }

  record(steamId, label, delta, now) {
    const sql = this.ctx.storage.sql;
    const membership=this.membershipFromLabel(label,now);
    if(membership)sql.exec("INSERT INTO wallet_membership(steam_id,rank,purchased_at,expires_at) VALUES(?,?,?,?) ON CONFLICT(steam_id) DO UPDATE SET rank=excluded.rank,purchased_at=excluded.purchased_at,expires_at=excluded.expires_at",steamId,membership.rank,membership.purchasedAt,membership.expiresAt);
    sql.exec("INSERT INTO wallet_history (steam_id, label, delta, created_at) VALUES (?, ?, ?, ?)", steamId, label, delta, now);
    sql.exec("DELETE FROM wallet_history WHERE steam_id = ? AND id NOT IN (SELECT id FROM wallet_history WHERE steam_id = ? ORDER BY id DESC LIMIT 100)", steamId, steamId);
  }

  response(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/internal/clan-ranking") {
      const storage = this.ctx.storage;
      if (request.method === "GET") {
        const latest = (await storage.get("latest")) || {season:null, rows:[], updated:null};
        if (url.searchParams.get("status")==="1") return json({server:latest.server,updated:latest.updated});
        return json(latest);
      }
      const data = cleanClanBoard(await request.json());
      if (!data) return json({error:"Geçersiz veri."}, 400);
      const accepted = await storage.transaction(async tx => {
        const previous = await tx.get("latest");
        if (previous && BigInt(previous.version) >= BigInt(data.version)) return false;
        await tx.put("latest", {...data, updated:Date.now()});
        return true;
      });
      return new Response(accepted ? "ok" : "stale", {status:accepted ? 200 : 409, headers:{"Cache-Control":"no-store"}});
    }
    let body = {};
    try { body = await request.json(); } catch { return this.response({ error: "Geçersiz istek." }, 400); }
    if (["/internal/site-visit","/internal/site-analytics"].includes(url.pathname)) return handleAnalyticsStorage(this.ctx,url.pathname,body);
    const sql = this.ctx.storage.sql;
    if (url.pathname === "/internal/create-coin-promo") {
      const codeHash = String(body.codeHash || "");
      const amount = Number(body.amount), maxUses = Number(body.maxUses);
      if (!/^[a-f0-9]{64}$/.test(codeHash) || !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) return this.response({ error: "KingCoin promosyon bilgileri geçersiz." }, 400);
      sql.exec("INSERT INTO coin_promo_codes (code_hash, amount, max_uses, created_at) VALUES (?, ?, ?, ?)", codeHash, amount, maxUses, Date.now());
      return this.response({ ok: true });
    }
    if (url.pathname === "/internal/create-vip-promo") {
      const codeHash = String(body.codeHash || "");
      const rank = String(body.rank || "");
      const days = Number(body.days), maxUses = Number(body.maxUses);
      if (!/^[a-f0-9]{64}$/.test(codeHash) || !["ER", "YÜZBAŞI", "ORGENERAL"].includes(rank) || !Number.isInteger(days) || days < 1 || days > 365 || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) return this.response({ error: "VIP promosyon bilgileri geçersiz." }, 400);
      sql.exec("INSERT INTO vip_promo_codes (code_hash, rank, days, max_uses, created_at) VALUES (?, ?, ?, ?, ?)", codeHash, rank, days, maxUses, Date.now());
      return this.response({ ok: true });
    }
    if (url.pathname === "/internal/login-event") {
      const steamId = String(body.steamId || ""), name = String(body.name || "Steam oyuncusu").slice(0, 48);
      if (!/^7656119\d{10}$/.test(steamId)) return this.response({ error: "SteamID geçersiz." }, 400);
      sql.exec("INSERT INTO steam_login_events (steam_id, name, created_at) VALUES (?, ?, ?)", steamId, name, Date.now());
      sql.exec("DELETE FROM steam_login_events WHERE id NOT IN (SELECT id FROM steam_login_events ORDER BY id DESC LIMIT 1000)");
      return this.response({ ok: true });
    }
    if (url.pathname === "/internal/login-events") {
      const events = sql.exec("SELECT steam_id AS steamId, name, created_at AS createdAt FROM steam_login_events ORDER BY id DESC LIMIT 1000").toArray();
      return this.response({ events });
    }
    if (url.pathname === "/internal/jobs") {
      const jobs = sql.exec("SELECT order_id, steam_id, rank, expires_at FROM vip_jobs ORDER BY created_at ASC LIMIT 100")
        .toArray().map(row => ({ orderId: row.order_id, steamId: row.steam_id, rank: row.rank, expiresAt: Number(row.expires_at) }));
      return this.response({ jobs });
    }
    if (url.pathname === "/internal/ack") {
      const orderId = String(body.orderId || "");
      if (!/^(?:kcoin|vip_promo|wheel_vip)_[A-Za-z0-9-]{20,60}$/.test(orderId)) return this.response({ error: "Sipariş numarası geçersiz." }, 400);
      sql.exec("DELETE FROM vip_jobs WHERE order_id = ?", orderId);
      return this.response({ ok: true });
    }
    const steamId = String(body.steamId || "");
    if (!/^7656119\d{10}$/.test(steamId)) return this.response({ error: "Steam hesabı doğrulanamadı." }, 401);
    sql.exec("INSERT OR IGNORE INTO wallets (steam_id, balance, last_daily) VALUES (?, 0, '')", steamId);
    if (url.pathname === "/internal/wallet") return this.response({ ok: true, wallet: this.wallet(steamId) });
    if (url.pathname === "/internal/promo-redeem") {
      const code = String(body.code || "").trim().toUpperCase();
      const codeHash = await sha256Hex(code);
      const coinPromo = sql.exec("SELECT amount, max_uses FROM coin_promo_codes WHERE code_hash = ?", codeHash).toArray()[0];
      if (coinPromo) {
        const result = this.ctx.storage.transactionSync(() => {
          const exists = sql.exec("SELECT code FROM promo_redemptions WHERE code = ? AND steam_id = ?", codeHash, steamId).toArray()[0];
          if (exists) return { error: "Bu promosyon kodunu daha önce kullandın.", status: 409, wallet: this.wallet(steamId) };
          const uses = Number(sql.exec("SELECT COUNT(*) AS total FROM promo_redemptions WHERE code = ?", codeHash).toArray()[0]?.total) || 0;
          if (uses >= Number(coinPromo.max_uses)) return { error: "Bu KingCoin promosyon kodunun kullanım hakkı dolmuş.", status: 409, wallet: this.wallet(steamId) };
          const amount = Number(coinPromo.amount), now = Date.now();
          sql.exec("INSERT INTO wallets (steam_id, balance, last_daily) VALUES (?, 0, '') ON CONFLICT(steam_id) DO NOTHING", steamId);
          sql.exec("UPDATE wallets SET balance = balance + ? WHERE steam_id = ?", amount, steamId);
          sql.exec("INSERT INTO promo_redemptions (code, steam_id, created_at) VALUES (?, ?, ?)", codeHash, steamId, now);
          this.record(steamId, "KINGTEAM " + amount.toLocaleString("tr-TR") + " KingCoin promosyonu", amount, now);
          return { amount, wallet: this.wallet(steamId) };
        });
        if (result.error) return this.response({ error: result.error, wallet: result.wallet }, result.status);
        return this.response({ ok: true, amount: result.amount, wallet: result.wallet });
      }
      const vipPromo = sql.exec("SELECT rank, days, max_uses FROM vip_promo_codes WHERE code_hash = ?", codeHash).toArray()[0];
      if (vipPromo) {
        const result = this.ctx.storage.transactionSync(() => {
          const exists = sql.exec("SELECT code FROM promo_redemptions WHERE code = ? AND steam_id = ?", codeHash, steamId).toArray()[0];
          if (exists) return { error: "Bu promosyon kodunu daha önce kullandın.", status: 409, wallet: this.wallet(steamId) };
          const uses = Number(sql.exec("SELECT COUNT(*) AS total FROM promo_redemptions WHERE code = ?", codeHash).toArray()[0]?.total) || 0;
          if (uses >= Number(vipPromo.max_uses)) return { error: "Bu VIP promosyon kodunun kullanım hakkı dolmuş.", status: 409, wallet: this.wallet(steamId) };
          const now = Date.now(), days = Number(vipPromo.days), rank = String(vipPromo.rank);
          const orderId = "vip_promo_" + crypto.randomUUID();
          const expiresAt = now + days * 24 * 60 * 60 * 1000;
          sql.exec("INSERT INTO vip_jobs (order_id, steam_id, rank, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", orderId, steamId, rank, expiresAt, now);
          sql.exec("INSERT INTO promo_redemptions (code, steam_id, created_at) VALUES (?, ?, ?)", codeHash, steamId, now);
          this.record(steamId, rank + " VIP satın alımı · " + days + " gün", 0, now);
          return { reward: { type: "vip", rank, days }, wallet: this.wallet(steamId) };
        });
        if (result.error) return this.response({ error: result.error, wallet: result.wallet }, result.status);
        return this.response({ ok: true, amount: 0, reward: result.reward, wallet: result.wallet });
      }
      const personalCode = code === PERSONAL_PROMO_CODE && steamId === "76561199192137522";
      const limitedCode = codeHash === LIMITED_PROMO_CODE_SHA256;
      const personal500kCode = steamId === "76561199192137522" && (codeHash === PERSONAL_500K_PROMO_SHA256 || codeHash === PERSONAL_500K_PROMO_2_SHA256);
      if (!personalCode && !limitedCode && !personal500kCode) return this.response({ error: "Kod geçersiz veya bu Steam hesabında kullanılamaz." }, 403);
      const result = this.ctx.storage.transactionSync(() => {
        const exists = sql.exec("SELECT code FROM promo_redemptions WHERE code = ? AND steam_id = ?", code, steamId).toArray()[0];
        if (exists) return { error: "Bu promosyon kodu zaten kullanılmış.", status: 409, wallet: this.wallet(steamId) };
        if (limitedCode) {
          const uses = Number(sql.exec("SELECT COUNT(*) AS total FROM promo_redemptions WHERE code = ?", code).toArray()[0]?.total) || 0;
          if (uses >= 2) return { error: "Bu kodun iki kullanım hakkı da dolmuş.", status: 409, wallet: this.wallet(steamId) };
        }
        const now = Date.now(), amount = limitedCode || personal500kCode ? 500000 : 10000;
        sql.exec("UPDATE wallets SET balance = balance + ? WHERE steam_id = ?", amount, steamId);
        sql.exec("INSERT INTO promo_redemptions (code, steam_id, created_at) VALUES (?, ?, ?)", code, steamId, now);
        const label = limitedCode || personal500kCode ? "KINGTEAM 500.000 KCoin promosyonu" : "Kişiye özel promosyon kodu";
        this.record(steamId, label, amount, now);
        return { amount, wallet: this.wallet(steamId) };
      });
      if (result.error) return this.response({ error: result.error, wallet: result.wallet }, result.status);
      return this.response({ ok: true, amount: result.amount, wallet: result.wallet });
    }

    if (url.pathname === "/internal/daily-claim") {
      const today = this.todayKey();
      const vipWon = this.randomInt(100) === 0;
      const band = this.randomInt(100);
      const amount = band < 80 ? 20 + this.randomInt(41) : (band < 90 ? this.randomInt(20) : 61 + this.randomInt(40));
      const result = this.ctx.storage.transactionSync(() => {
        const current = sql.exec("SELECT last_daily FROM wallets WHERE steam_id = ?", steamId).toArray()[0];
        if (current?.last_daily === today) return { error: "Bugünkü KingCoin ödülünü zaten aldın.", status: 409, wallet: this.wallet(steamId) };
        const now = Date.now();
        sql.exec("UPDATE wallets SET last_daily = ? WHERE steam_id = ?", today, steamId);
        if (vipWon) {
          const rank = "ER", days = 7, expiresAt = now + days * 24 * 60 * 60 * 1000;
          const orderId = "wheel_vip_" + crypto.randomUUID();
          sql.exec("INSERT INTO vip_jobs (order_id, steam_id, rank, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", orderId, steamId, rank, expiresAt, now);
          this.record(steamId, rank + " VIP satın alımı · " + days + " gün", 0, now);
          return { reward: { type: "vip", rank, days }, wallet: this.wallet(steamId) };
        }
        sql.exec("UPDATE wallets SET balance = balance + ? WHERE steam_id = ?", amount, steamId);
        this.record(steamId, "Günlük kasa ödülü", amount, now);
        return { reward: { type: "coin", amount }, wallet: this.wallet(steamId) };
      });
      if (result.error) return this.response({ error: result.error, wallet: result.wallet }, result.status);
      return this.response({ ok: true, reward: result.reward, wallet: result.wallet });
    }

    if (url.pathname === "/internal/vip-purchase") {
      const ranks = {
        "ER": { cost: 10000 },
        "YÜZBAŞI": { cost: 15000 },
        "ORGENERAL": { cost: 30000 }
      };
      const rank = String(body.rank || "");
      const packageInfo = ranks[rank];
      const requestId = String(body.requestId || "");
      if (!packageInfo || !/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) return this.response({ error: "VIP paketi veya satın alma isteği geçersiz." }, 400);
      const result = this.ctx.storage.transactionSync(() => {
        const previous = sql.exec("SELECT order_id, rank FROM vip_requests WHERE steam_id = ? AND request_id = ?", steamId, requestId).toArray()[0];
        if (previous) return { duplicate: true, orderId: previous.order_id, rank: previous.rank, wallet: this.wallet(steamId) };
        const now = Date.now();
        const ownMembership = this.ownMembership(steamId);
        const shopierMembership = body.shopierMembership || null;
        const latestMembership = [ownMembership, shopierMembership].filter(Boolean).sort((a,b)=>Number(b.purchasedAt)-Number(a.purchasedAt))[0];
        const activeMembership = latestMembership && Number(latestMembership.expiresAt)>now ? latestMembership : null;
        if (activeMembership) {
          if (activeMembership.rank === rank) return { error: "Bu VIP rütben zaten aktif. Aynı rütbeyi süresi dolmadan tekrar alamazsın.", status: 409, wallet: this.wallet(steamId) };
          if (!body.replaceMembership) return { error: "Aktif VIP üyeliğin var. Farklı rütbeye geçişi onaylamalısın.", status: 409, wallet: this.wallet(steamId) };
          const lock = sql.exec("SELECT expires_at FROM vip_purchase_locks WHERE steam_id = ?", steamId).toArray()[0];
          if (Number(lock?.expires_at) > now) return { error: "Bu üyelik döneminde rütbe değişikliği zaten kullanıldı. Mevcut VIP süresi bitince yeniden satın alabilirsin.", status: 409, wallet: this.wallet(steamId) };
        }
        const row = sql.exec("SELECT balance FROM wallets WHERE steam_id = ?", steamId).toArray()[0];
        const balance = Number(row?.balance) || 0;
        if (balance < packageInfo.cost) return { error: "Bu VIP için yeterli KingCoin bakiyen yok.", status: 409, wallet: this.wallet(steamId) };
        const orderId = "kcoin_" + crypto.randomUUID();
        const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
        if (activeMembership) sql.exec("INSERT INTO vip_purchase_locks (steam_id, expires_at) VALUES (?, ?) ON CONFLICT(steam_id) DO UPDATE SET expires_at = excluded.expires_at", steamId, expiresAt);
        sql.exec("UPDATE wallets SET balance = balance - ? WHERE steam_id = ?", packageInfo.cost, steamId);
        this.record(steamId, rank + " VIP satın alımı · 30 gün", -packageInfo.cost, now);
        sql.exec("INSERT INTO vip_jobs (order_id, steam_id, rank, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", orderId, steamId, rank, expiresAt, now);
        sql.exec("INSERT INTO vip_requests (steam_id, request_id, order_id, rank) VALUES (?, ?, ?, ?)", steamId, requestId, orderId, rank);
        return { orderId, rank, wallet: this.wallet(steamId) };
      });
      if (result.error) return this.response({ error: result.error, wallet: result.wallet }, result.status);
      return this.response({
        ok: true, queued: true, duplicate: Boolean(result.duplicate),
        orderId: result.orderId || "", rank: result.rank || rank, wallet: result.wallet
      });
    }
    return this.response({ error: "Method not allowed" }, 405);
  }
}
