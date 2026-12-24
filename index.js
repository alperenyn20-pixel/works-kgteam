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
    return player ? { steamId, name: player.personaname || fallback.name, avatar: player.avatarfull || player.avatarmedium || "" } : fallback;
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
async function handleRequest(request, env) {
  const url = new URL(request.url), path = url.pathname;
  if (path === "/api/auth/steam" && request.method === "GET") return startSteamLogin(request);
  if (path === CALLBACK_PATH && request.method === "GET") return steamCallback(request, env);
  if (path === "/api/me" && request.method === "GET") {
    const user = await verifySignedValue(readCookie(request, SESSION_COOKIE), env.KINGTEAM_SESSION_SECRET || "");
    if (!user || user.expiresAt <= Date.now()) return json({ authenticated: false });
    return json({ authenticated: true, steamLinked: true, steamId: user.steamId, name: user.name, avatar: user.avatar });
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
