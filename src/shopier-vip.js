const PRODUCTS = {
  "54637544": { rank: "ER", group: "vip_er", kit: "er" },
  "54637546": { rank: "YÜZBAŞI", group: "vip_yuzbasi", kit: "yuzbasi" },
  "54637550": { rank: "ORGENERAL", group: "vip_orgeneral", kit: "orgeneral" }
};
const WEBHOOK_TOKEN_KEY = "shopier:webhook-token";
const BRIDGE_TOKEN_KEY = "vip-bridge:token";
const JOB_PREFIX = "vip-job:";
const RECEIPT_PREFIX = "shopier:paid:";
const MEMBERSHIP_PREFIX = "vip-membership:";

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}
async function signatureMatches(rawBody, token, header) {
  if (!token || !header) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const standard = bytesToBase64(digest);
  const urlSafe = standard.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  const supplied = header.trim().replace(/^sha256=/i, "");
  const normalized = supplied.replace(/=+$/, "");
  return constantTimeEqual(supplied, standard) || constantTimeEqual(normalized, standard.replace(/=+$/, "")) ||
    constantTimeEqual(normalized, urlSafe) || constantTimeEqual(supplied.toLowerCase(), hex);
}
function orderIdFrom(payload) {
  const candidate = payload?.order || payload?.data?.order || payload?.data || payload;
  const value = candidate?.id || candidate?.orderId || payload?.orderId;
  const id = String(value || "").trim();
  return /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : "";
}
async function readShopierOrder(orderId, env) {
  const response = await fetch("https://api.shopier.com/v1/orders/" + encodeURIComponent(orderId), {
    headers: { Authorization: "Bearer " + env.SHOPIER_API_TOKEN, Accept: "application/json" }
  });
  if (!response.ok) return null;
  const value = await response.json();
  return value?.order || value?.data?.order || value?.data || value;
}
function rankForOrder(order) {
  const items = Array.isArray(order?.lineItems) ? order.lineItems : [];
  const candidates = [...items, order || {}];
  for (const item of candidates) {
    const ids = [item?.productId, item?.product_id, item?.product?.id, item?.product?.productId, item?.id]
      .map(value => String(value ?? ""));
    for (const id of ids) if (PRODUCTS[id]) return PRODUCTS[id];
  }
  for (const item of candidates) {
    const name = String(item?.productName || item?.name || item?.title || item?.product?.name || "").trim().toLocaleUpperCase("tr-TR");
    const match = Object.values(PRODUCTS).find(product => product.rank === name);
    if (match) return match;
  }
  return null;
}
function steamIdFromNote(order) {
  const note = String(order?.note || order?.shippingInfo?.note || "");
  const ids = note.match(/\b7656119\d{10}\b/g) || [];
  return ids.length === 1 ? ids[0] : "";
}
function randomSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function setupShopierWebhook(request, env) {
  if (!env.KINGTEAM_SESSIONS) return reply({ error: "Site depolaması ayarlı değil." }, 503);
  if (!env.SHOPIER_API_TOKEN) return reply({ error: "Shopier anahtarı Cloudflare'da ayarlı değil." }, 503);
  const existing = await env.KINGTEAM_SESSIONS.get(WEBHOOK_TOKEN_KEY);
  if (existing) return reply({ ok: true, alreadyConfigured: true });
  const webhookUrl = new URL("/api/shopier/webhook", request.url).toString();
  const response = await fetch("https://api.shopier.com/v1/webhooks", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.SHOPIER_API_TOKEN, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ event: "order.created", url: webhookUrl })
  });
  const result = await response.json().catch(() => ({}));
  const token = String(result?.token || result?.data?.token || "");
  if (!response.ok || !token) {
    console.error("Shopier webhook kaydı başarısız:", response.status);
    return reply({ error: "Shopier webhook kaydedilemedi. Shopier API yanıtını kontrol et." }, 502);
  }
  await env.KINGTEAM_SESSIONS.put(WEBHOOK_TOKEN_KEY, token);
  if (result?.id) await env.KINGTEAM_SESSIONS.put("shopier:webhook-id", String(result.id));
  return reply({ ok: true, created: true, event: "order.created" });
}

export async function handleShopierWebhook(request, env) {
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv || !env.SHOPIER_API_TOKEN) return reply({ error: "Shopier bağlantısı ayarlı değil." }, 503);
  const token = await kv.get(WEBHOOK_TOKEN_KEY);
  if (!token) return reply({ error: "Shopier webhook kurulumu tamamlanmamış." }, 503);
  const rawBody = await request.text();
  const signature = request.headers.get("Shopier-Signature") || "";
  if (!await signatureMatches(rawBody, token, signature)) return reply({ error: "Geçersiz Shopier imzası." }, 401);
  let payload;
  try { payload = JSON.parse(rawBody); } catch { return reply({ error: "Geçersiz bildirim." }, 400); }
  const orderId = orderIdFrom(payload);
  if (!orderId) return reply({ error: "Sipariş numarası bulunamadı." }, 400);
  if (await kv.get(RECEIPT_PREFIX + orderId)) return reply({ ok: true, duplicate: true });

  const order = await readShopierOrder(orderId, env);
  if (!order) return reply({ error: "Shopier siparişi doğrulanamadı." }, 502);
  if (String(order.paymentStatus || "").toLowerCase() !== "paid") return reply({ ok: true, paid: false });
  const product = rankForOrder(order);
  if (!product) {
    await kv.put("shopier:unmatched:" + orderId, JSON.stringify({ orderId, reason: "vip-product-not-matched", createdAt: Date.now() }), { expirationTtl: 60 * 60 * 24 * 30 });
    await kv.put(RECEIPT_PREFIX + orderId, "unmatched", { expirationTtl: 60 * 60 * 24 * 365 });
    return reply({ ok: true, delivered: false, reason: "product-not-matched" });
  }
  const steamId = steamIdFromNote(order);
  if (!steamId) {
    await kv.put("shopier:unmatched:" + orderId, JSON.stringify({ orderId, rank: product.rank, reason: "steamid-missing-from-order-note", createdAt: Date.now() }), { expirationTtl: 60 * 60 * 24 * 30 });
    await kv.put(RECEIPT_PREFIX + orderId, "unmatched", { expirationTtl: 60 * 60 * 24 * 365 });
    return reply({ ok: true, delivered: false, reason: "steamid-required-in-order-note" });
  }
  const createdAt = Date.parse(order.dateCreated || "") || Date.now();
  const job = {
    orderId, steamId, rank: product.rank, group: product.group, kit: product.kit,
    purchasedAt: createdAt, expiresAt: createdAt + 30 * 24 * 60 * 60 * 1000
  };
  await kv.put(JOB_PREFIX + orderId, JSON.stringify(job), { expirationTtl: 60 * 60 * 24 * 365 });
  await kv.put(MEMBERSHIP_PREFIX + steamId, JSON.stringify({ rank: product.rank, purchasedAt: createdAt, expiresAt: createdAt + 30 * 24 * 60 * 60 * 1000 }), { expirationTtl: 60 * 60 * 24 * 365 });
  await kv.put(RECEIPT_PREFIX + orderId, JSON.stringify({ rank: product.rank, steamId, createdAt }), { expirationTtl: 60 * 60 * 24 * 365 });
  return reply({ ok: true, queued: true, rank: product.rank });
}

async function bridgeToken(env) {
  const kv = env.KINGTEAM_SESSIONS;
  let token = await kv.get(BRIDGE_TOKEN_KEY);
  if (!token) {
    token = randomSecret();
    await kv.put(BRIDGE_TOKEN_KEY, token);
  }
  return token;
}
function hasBridgeAuth(request, token) {
  return constantTimeEqual(request.headers.get("Authorization") || "", "Bearer " + token);
}
export async function getVipBridgeToken(env) {
  if (!env.KINGTEAM_SESSIONS) return reply({ error: "Site depolaması ayarlı değil." }, 503);
  return reply({ token: await bridgeToken(env) });
}
export async function getVipBridgeJobs(request, env) {
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return reply({ error: "Site depolaması ayarlı değil." }, 503);
  if (!hasBridgeAuth(request, await bridgeToken(env))) return reply({ error: "Yetkisiz." }, 401);
  const listing = await kv.list({ prefix: JOB_PREFIX, limit: 100 });
  const jobs = [];
  for (const entry of listing.keys) {
    const job = await kv.get(entry.name, "json");
    if (job) jobs.push(job);
  }
  const namespace = env.KINGTEAM_WALLET_DO;
  if (namespace) {
    const stub = namespace.get(namespace.idFromName("kingteam-wallet-global"));
    const response = await stub.fetch("https://wallet.internal/internal/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    if (response.ok) {
      const walletJobs = await response.json();
      if (Array.isArray(walletJobs.jobs)) jobs.push(...walletJobs.jobs);
    }
  }
  return reply({ jobs });
}
export async function acknowledgeVipBridgeJob(request, env) {
  const kv = env.KINGTEAM_SESSIONS;
  if (!kv) return reply({ error: "Site depolaması ayarlı değil." }, 503);
  if (!hasBridgeAuth(request, await bridgeToken(env))) return reply({ error: "Yetkisiz." }, 401);
  let body;
  try { body = await request.json(); } catch { return reply({ error: "Geçersiz istek." }, 400); }
  const orderId = String(body?.orderId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(orderId)) return reply({ error: "Sipariş numarası geçersiz." }, 400);
  if (orderId.startsWith("kcoin_") || orderId.startsWith("vip_promo_") || orderId.startsWith("wheel_vip_")) {
    const namespace = env.KINGTEAM_WALLET_DO;
    if (!namespace) return reply({ error: "KingCoin cüzdan servisi ayarlı değil." }, 503);
    const stub = namespace.get(namespace.idFromName("kingteam-wallet-global"));
    const response = await stub.fetch("https://wallet.internal/internal/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId })
    });
    return new Response(await response.text(), {
      status: response.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
  await kv.delete(JOB_PREFIX + orderId);
  return reply({ ok: true });
}
