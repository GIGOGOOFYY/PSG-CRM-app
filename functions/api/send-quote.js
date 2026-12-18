/**
 * Cloudflare Pages Function — /api/send-quote
 *
 * Proxies POST /api/send-quote -> Worker /wa-send-quote
 * server-side so the browser never has to reach workers.dev directly
 * (the corporate network blocks it, but Cloudflare->Cloudflare works fine).
 *
 * SECURITY (2026-12-18 emergency fix): the destination used to come from a
 * client-supplied X-Worker-Base header, which let any caller point this
 * server-side fetch() at an arbitrary URL (SSRF / open proxy). The
 * destination is now looked up here, server-side, from crm_app_settings
 * (the same place the Admin > WhatsApp settings screen already stores it),
 * and validated against an allowlist before use. The client can no longer
 * choose where this function sends requests.
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
};

// Same project/anon key already public in public/index.html (DEFAULT_SB_URL/DEFAULT_SB_KEY) —
// not a new secret introduced by this fix.
const SB_URL = 'https://qeyeonucnlsmbeomrrwt.supabase.co';
const SB_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFleWVvbnVjbmxzbWJlb21ycnd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQxODk0OTksImV4cCI6MjA5OTc2NTQ5OX0.SmacOxNWOR4HLCOQf_gkHYHFTqBWMDNWrpFAKHP5nns';

// Hostnames this function is allowed to forward requests to. The legitimate
// WhatsApp bot Worker lives on *.workers.dev; tighten this to an exact
// hostname if/when the bot gets a fixed custom domain.
function isAllowedWorkerHost(hostname) {
  return /\.workers\.dev$/i.test(hostname);
}

// Defense in depth: never let this function reach internal/private network
// addresses even if crm_app_settings were ever tampered with.
function isBlockedHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1') return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true; // link-local / cloud metadata
  if (h === 'metadata.google.internal') return true;
  return false;
}

async function getWorkerBase() {
  const res = await fetch(
    `${SB_URL}/rest/v1/crm_app_settings?key=eq.wa_config&select=value`,
    { headers: { apikey: SB_ANON_KEY, Authorization: `Bearer ${SB_ANON_KEY}` } }
  );
  if (!res.ok) throw new Error('Could not read Worker configuration');
  const rows = await res.json();
  const url = rows && rows[0] && rows[0].value && rows[0].value.waWorkerUrl;
  if (!url) throw new Error('Bot Worker URL not configured — set it in Admin > WhatsApp settings');

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Configured Worker URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:') throw new Error('Configured Worker URL must use https');
  if (isBlockedHost(parsed.hostname)) throw new Error('Configured Worker URL points to a blocked address');
  if (!isAllowedWorkerHost(parsed.hostname)) throw new Error('Configured Worker URL host is not on the allowlist');

  return parsed.origin;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function onRequestPost({ request }) {
  try {
    const workerBase = await getWorkerBase();
    const apiKey = request.headers.get('X-API-Key') || '';
    const body = await request.text();

    const workerRes = await fetch(`${workerBase}/wa-send-quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body,
    });

    const text = await workerRes.text();
    return new Response(text, {
      status: workerRes.status,
      headers: { 'Content-Type': 'application/json', ...CORS },
    });
  } catch (err) {
    return Response.json(
      { ok: false, error: err.message },
      { status: 400, headers: CORS }
    );
  }
}
