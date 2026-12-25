import { setupShopierWebhook, handleShopierWebhook, getVipBridgeToken, getVipBridgeJobs, acknowledgeVipBridgeJob } from "./shopier-vip.js";
const SESSION_COOKIE = "__Host-kt_session";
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
    if (changed) await kv.put(key, JSON.stringify(data));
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
      rustHours: Number.isFinite(Number(user.rustHours)) ? Number(user.rustHours) : null,
      contact: String(item.contact || "").trim().slice(0, 100),
      region: String(item.region || "").slice(0, 40),
      style: String(item.style || "").slice(0, 40),
      desc: String(item.desc || "Yeni ilan").trim().slice(0, 240),
      createdAt: new Date().toISOString()
    };
    if (!clean.name || !clean.contact) return json({ error: "İlan adı ve iletişim bilgisi gerekli." }, 400);
    if (type === "clans") {
      clean.members = 1; clean.maxMembers = 4; clean.recruiting = "Alım açık";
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
    if (changed) await kv.put(key, JSON.stringify(data));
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
  const existing = await kv.get(key, "json");
  const requests = Array.isArray(existing) ? existing : [];
  requests.unshift(item);
  await kv.put(key, JSON.stringify(requests.slice(0, 300)));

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
  requests[0] = item;
  await kv.put(key, JSON.stringify(requests.slice(0, 300)));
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
async function handleServerStatus() {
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

async function handleRequest(request, env) {
  const url = new URL(request.url), path = url.pathname;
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
  if (path === "/api/server-status" && request.method === "GET") return handleServerStatus();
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
    return json({ ok: true }, 200, { "Set-Cookie": cookie(SESSION_COOKIE, "", 0) });
  }
  return env.ASSETS.fetch(request);
}
export default {
  async fetch(request, env) {
    try { return await handleRequest(request, env); }
    catch (error) { console.error("KINGTEAM Worker error:", error); return json({ error: "Sunucu hatası oluştu." }, 500); }
  },
};
