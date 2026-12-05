// =====================================================================
// guide-share: two public front doors into the same Companion Guide.
//
//   Path 1 "I already have the book"   page /get-the-guide/        path=book
//   Path 2 Ro or Larry's invite link    page /guide/invite/?c=CODE  path=invite
//
//   GET  ?path=book            -> { ok, usable, optin, order_no }   (peek, never consumes)
//   GET  ?c=<code>             -> { ok, usable, optin }             (peek, never consumes)
//   POST { path, code?, email, name?, where_got_it?, order_no?, wants_emails?, hp, ts }
//
// The visitor types their OWN email and we email THEM their own private
// /guide/?t=<claim_token> link. Nothing on the page reveals whether an
// email already has the guide: granted, resent, cooldown, revoked and bot
// rejects all return the identical body.
//
// Switches live in public.guide_share_settings and guide_share_links (see
// docs/guide-share/README.md). Everything ships OFF. Optional extra kill switch:
// Edge secret GUIDE_SHARE_ON=0 stops both paths regardless of the table.
//
// Amazon orders are NOT verified. Amazon gives authors no buyer data. The
// optional order number (off by default) is a format check only.
//
// Never logs raw emails, tokens, codes or IPs.
// Deploy: supabase functions deploy guide-share --no-verify-jwt
// =====================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { shareEmail, type Kind } from "./emails.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";
const SITE_URL = (Deno.env.get("SITE_URL") ?? "https://neverfightorargue.com").replace(/\/$/, "");
const ALLOWED = [SITE_URL, "https://neverfightorargue.com", "https://www.neverfightorargue.com"];
const ENV_KILL = ["0", "false", "off", "no"].includes((Deno.env.get("GUIDE_SHARE_ON") ?? "").trim().toLowerCase());
const SALT = Deno.env.get("GUIDE_SHARE_SALT") ?? ("guide-share:" + SERVICE_KEY.slice(-24));
const MAX_BODY = 4 * 1024;
const MIN_FILL_MS = 2000;
const WHERE = new Set(["amazon", "event", "website", "friend_church", "other"]);
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const ORDER_RE = /^\d{3}-\d{7}-\d{7}$/;
// Same spirit as the backfill exclusions: placeholder and test domains never get mail.
const PLACEHOLDER_RE = /@(example\.(com|net|org)|test\.com|.*\.(test|invalid|example|localhost))$|^(test|noreply|no-reply|none|nobody|asdf)@/;
const CODE_RE = /^[a-z0-9-]{10,40}$/;

// Same message for everyone whatever happened, so nothing leaks.
const GENERIC = { ok: true, result: "sent" };
const UNAVAILABLE = { ok: false, result: "unavailable" };
const BUSY = { ok: false, result: "busy" };
const SLOW = { ok: false, result: "slow_down" };

function cors(origin: string | null) {
  const ok = !!origin && (ALLOWED.includes(origin) || origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1"));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : SITE_URL,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clientIp(req: Request): string {
  const xff = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  return (req.headers.get("cf-connecting-ip") || xff || req.headers.get("x-real-ip") || "unknown").trim();
}

function firstName(name: string): string {
  const n = name.trim();
  return n ? n.split(/\s+/)[0] : "";
}

async function sendBrevo(to: string, subject: string, html: string, text: string) {
  if (!BREVO_API_KEY) return { ok: false, messageId: null as string | null, err: "no BREVO_API_KEY" };
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": BREVO_API_KEY, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: "Larry & Ro", email: "hello@neverfightorargue.com" },
      replyTo: { email: "hello@neverfightorargue.com" },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });
  const body = await res.text();
  let messageId: string | null = null;
  try { messageId = JSON.parse(body).messageId ?? null; } catch { /* ignore */ }
  if (!res.ok) {
    console.error("guide-share brevo error", res.status);
    return { ok: false, messageId, err: `brevo ${res.status}` };
  }
  return { ok: true, messageId };
}

Deno.serve(async (req) => {
  const headers = cors(req.headers.get("origin"));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "GET" && req.method !== "POST") return json({ ok: false }, 405);

  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const ipHash = await sha256Hex(clientIp(req) + "|" + SALT);

  // ---------- GET peek ----------
  if (req.method === "GET") {
    const url = new URL(req.url);
    const path = url.searchParams.get("path") === "book" ? "book" : "invite";
    const code = (url.searchParams.get("c") ?? "").trim().toLowerCase();
    const { data: allowed } = await db.rpc("fn_rate_ok", { p_bucket: "guide_share_peek", p_ip: ipHash, p_max: 30, p_window_sec: 60 });
    if (allowed === false) return json({ ok: false, usable: false, result: "slow_down" }, 429);
    if (ENV_KILL || (path === "invite" && !CODE_RE.test(code))) return json({ ok: true, usable: false });
    const { data, error } = await db.rpc("guide_share_peek", { p_path: path, p_code: code });
    if (error) {
      console.error("guide-share peek failed", error.code);
      return json({ ok: false, usable: false }, 500);
    }
    const d = (data ?? {}) as Record<string, unknown>;
    return json({ ok: true, usable: !!d.usable, optin: !!d.optin, ...(path === "book" ? { order_no: d.order_no ?? "off" } : {}) });
  }

  // ---------- POST request ----------
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ ok: false, error: "too_large" }, 413);
  let b: Record<string, unknown> = {};
  try { b = JSON.parse(raw); } catch { return json({ ok: false, error: "bad_request" }, 400); }
  if (ENV_KILL) return json(UNAVAILABLE);

  const path = b.path === "book" ? "book" : b.path === "invite" ? "invite" : null;
  if (!path) return json({ ok: false, error: "bad_request" }, 400);
  const code = typeof b.code === "string" ? b.code.trim().toLowerCase() : "";
  if (path === "invite" && !CODE_RE.test(code)) return json(UNAVAILABLE);

  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const where = typeof b.where_got_it === "string" ? b.where_got_it.trim() : "";
  const orderNo = typeof b.order_no === "string" ? b.order_no.trim() : "";
  const wantsEmails = b.wants_emails === true;

  // Shape checks. These answer only "is this a real-looking email", nothing about accounts.
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return json({ ok: false, error: "invalid_email" }, 400);
  if (name.length > 80) return json({ ok: false, error: "name_too_long" }, 400);
  if (where && !WHERE.has(where)) return json({ ok: false, error: "bad_request" }, 400);
  if (orderNo && (orderNo.length > 30 || !ORDER_RE.test(orderNo))) return json({ ok: false, error: "invalid_order_no" }, 400);

  // Bot traps and placeholders: logged as rejected, same body as success.
  let botReason: string | null = null;
  if (typeof b.hp === "string" && b.hp.trim() !== "") botReason = "honeypot";
  else if (typeof b.ts !== "number" || b.ts < MIN_FILL_MS) botReason = "too_fast";
  else if (PLACEHOLDER_RE.test(email)) botReason = "placeholder_email";

  const { data, error } = await db.rpc("guide_share_request", {
    p_path: path,
    p_code: path === "invite" ? code : null,
    p_email: email,
    p_name: name,
    p_where: path === "book" ? where : "",
    p_order_no: path === "book" ? orderNo : "",
    p_wants_emails: wantsEmails,
    p_ip_hash: ipHash,
    p_bot_reason: botReason,
  });
  if (error || !data) {
    console.error("guide-share request failed", error?.code);
    return json({ ok: false, error: "server" }, 500);
  }
  const r = data as { outcome: string; claim_id: string; claim_token: string | null; enrolled: boolean; is_test: boolean };

  if (r.outcome === "unavailable" || r.outcome === "capped") return json(UNAVAILABLE);
  if (r.outcome === "daily_cap") return json(BUSY);
  if (r.outcome === "rate_limited") return json(SLOW);
  if ((r.outcome !== "granted" && r.outcome !== "resent") || !r.claim_token) return json(GENERIC);

  const rendered = shareEmail({
    kind: path as Kind,
    firstName: firstName(name),
    guideUrl: `${SITE_URL}/guide/?t=${r.claim_token}`,
    siteUrl: SITE_URL,
    enrolled: !!r.enrolled,
    testPrefix: r.is_test ? "[TEST] " : "",
  });
  const sent = await sendBrevo(email, rendered.subject, rendered.html, rendered.text);
  if (sent.ok) {
    await db.from("guide_share_claims").update({ email_sent_at: new Date().toISOString(), brevo_message_id: sent.messageId }).eq("id", r.claim_id);
  } else {
    // Entitlement stays. The person can ask again after the cooldown (failed rows do not count).
    await db.from("guide_share_claims").update({ outcome: "failed", reject_reason: sent.err ?? "brevo_failed" }).eq("id", r.claim_id);
  }
  return json(GENERIC);
});
