/**
 * RAVA MODE — API de conversions Meta (Vercel Serverless Function)
 *
 * Reçoit { ref, fbp, fbc, url } depuis le site après une commande enregistrée, relit la commande dans
 * Supabase (les données ne viennent donc jamais du navigateur) puis envoie « Purchase » et « Lead » à Meta
 * avec le même identifiant d'événement que le Pixel (ref et ref_lead) pour la déduplication.
 *
 * Variables d'environnement à créer dans Vercel (Settings → Environment Variables) :
 *   META_CAPI_TOKEN        jeton d'accès (Gestionnaire d'événements → Paramètres → API de conversions)
 *   SUPABASE_SERVICE_KEY   clé secrète Supabase (jamais dans le code du site)
 *   META_PIXEL_ID          (facultatif) par défaut : 1265827039343887
 *   SUPABASE_URL           (facultatif) par défaut : le projet actuel
 *   META_TEST_EVENT_CODE   (facultatif) code « Tester les événements » pour les essais
 *   META_GRAPH_VERSION     (facultatif) par défaut : v23.0
 */
const crypto = require('crypto');

const PIXEL_ID = process.env.META_PIXEL_ID || '1265827039343887';
const SB_URL = (process.env.SUPABASE_URL || 'https://cnovkkilcvobthwjjkvr.supabase.co').replace(/\/+$/, '');
const GRAPH = process.env.META_GRAPH_VERSION || 'v23.0';
const SITE = 'https://www.rava-mode.com/';

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const clean = (v) => String(v || '').trim().toLowerCase();

function phoneDigits(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '212' + d.slice(1);
  else if (d.length === 9) d = '212' + d;
  return d;
}

function buildUserData(order, body, req) {
  const parts = clean(order.customer_name).split(/\s+/).filter(Boolean);
  const city = clean(String(order.city_address || '').split('—')[0]).replace(/[^a-z\u0600-\u06ff]/g, '');
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const u = { country: [sha('ma')], external_id: [sha(order.ref)] };
  const ph = phoneDigits(order.phone);
  if (ph.length >= 11) u.ph = [sha(ph)];
  if (parts[0]) u.fn = [sha(parts[0])];
  if (parts.length > 1) u.ln = [sha(parts.slice(1).join(' '))];
  if (city) u.ct = [sha(city)];
  if (ip) u.client_ip_address = ip;
  if (req.headers['user-agent']) u.client_user_agent = String(req.headers['user-agent']);
  if (typeof body.fbp === 'string' && /^fb\.\d\.\d+\.\d+$/.test(body.fbp)) u.fbp = body.fbp;
  if (typeof body.fbc === 'string' && /^fb\.\d\.\d+\..{6,}$/.test(body.fbc)) u.fbc = body.fbc;
  return u;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method' });

  // Appels acceptés uniquement depuis le site lui-même
  const origin = String(req.headers.origin || '');
  const host = String(req.headers.host || '');
  if (origin && host && !origin.endsWith('//' + host)) return res.status(403).json({ ok: false, error: 'origin' });

  const token = process.env.META_CAPI_TOKEN;
  const sbKey = process.env.SUPABASE_SERVICE_KEY;
  if (!token || !sbKey) return res.status(500).json({ ok: false, error: 'configuration manquante' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const ref = String(body.ref || '');
  if (!/^RV-[A-Z0-9]{4,10}$/.test(ref)) return res.status(400).json({ ok: false, error: 'ref' });

  try {
    // 1) relire la commande côté serveur
    const headers = { apikey: sbKey };
    if (sbKey.startsWith('eyJ')) headers.Authorization = 'Bearer ' + sbKey;
    const r = await fetch(
      SB_URL + '/rest/v1/orders?ref=eq.' + encodeURIComponent(ref) +
      '&select=ref,customer_name,phone,city_address,total_dh,offer_type,created_at&limit=1',
      { headers }
    );
    const rows = r.ok ? await r.json() : [];
    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order) return res.status(404).json({ ok: false, error: 'commande introuvable' });

    const created = order.created_at ? new Date(order.created_at).getTime() : Date.now();
    if (Date.now() - created > 60 * 60 * 1000) return res.status(409).json({ ok: false, error: 'commande trop ancienne' });

    // 2) événements
    const url = typeof body.url === 'string' && body.url.startsWith('https://') ? body.url.slice(0, 500) : SITE;
    const time = Math.floor(created / 1000);
    const total = Number(order.total_dh) || 299;
    const userData = buildUserData(order, body, req);
    const base = { event_time: time, action_source: 'website', event_source_url: url, user_data: userData };

    const payload = {
      data: [
        Object.assign({}, base, {
          event_name: 'Lead',
          event_id: ref + '_lead',
          custom_data: { content_name: 'RAVA RUNNER 01 COD', value: total, currency: 'MAD' }
        }),
        Object.assign({}, base, {
          event_name: 'Purchase',
          event_id: ref,
          custom_data: {
            value: total, currency: 'MAD', content_name: 'RAVA RUNNER 01', content_ids: ['RAVA-RUNNER-01'],
            content_type: 'product', num_items: order.offer_type === 'duo' ? 2 : 1
          }
        })
      ]
    };
    if (process.env.META_TEST_EVENT_CODE) payload.test_event_code = process.env.META_TEST_EVENT_CODE;

    // 3) envoi à Meta
    const m = await fetch('https://graph.facebook.com/' + GRAPH + '/' + PIXEL_ID + '/events?access_token=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const out = await m.json().catch(() => ({}));
    if (!m.ok) return res.status(502).json({ ok: false, error: 'meta', detail: (out && out.error && out.error.message) || m.status });
    return res.status(200).json({ ok: true, events_received: out.events_received });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'serveur' });
  }
};
