// Vercel Serverless Function : notification Telegram pour Rava Mode
// Variables d'environnement Vercel : TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, NOTIFY_SECRET

const SITE = 'Rava Mode';

const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const cut = (v, n) => {
  const s = String(v == null ? '' : v).trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
};

// Colonnes à afficher en priorité (adaptées à public.orders de Rava Mode)
const PREFERRED = [
  [['ref', 'order_number', 'numero', 'reference', 'id'], '🧾', 'Commande'],
  [['customer_name', 'name', 'nom', 'full_name', 'client'], '👤', 'Client'],
  [['phone', 'telephone', 'tel', 'whatsapp'], '📞', 'Téléphone'],
  [['email'], '✉️', 'Email'],
  [['city_address', 'city', 'ville'], '🏙️', 'Ville / Adresse'],
  [['address', 'adresse'], '📍', 'Adresse'],
  [['items_summary', 'items', 'articles', 'products', 'produits', 'cart', 'panier'], '👟', 'Articles'],
  [['total_dh', 'total', 'amount', 'montant', 'total_price'], '💰', 'Total'],
  [['offer_type'], '🎁', 'Offre'],
  [['payment', 'payment_method', 'paiement'], '💳', 'Paiement'],
  [['message', 'note', 'notes', 'comment'], '💬', 'Message']
];
const NOISE = new Set(['created_at', 'updated_at', 'user_agent', 'page_url', 'status', 'statut']);

function fmt(v, key) {
  if (v == null || v === '') return '';
  if (key === 'offer_type') {
    if (v === 'duo') return 'Offre Duo (2 Paires)';
    if (v === 'solo') return '1 Paire (Solo)';
  }
  if (typeof v === 'object') {
    try {
      if (Array.isArray(v)) {
        return v.map((x) => typeof x === 'object'
          ? Object.values(x).filter((y) => y != null && typeof y !== 'object').join(' · ')
          : String(x)).join('\n   ');
      }
      return JSON.stringify(v);
    } catch (e) { return ''; }
  }
  return String(v);
}

function buildMessage(table, r) {
  const used = new Set();
  const lines = ['🛒 <b>' + esc(SITE) + ' : nouvelle ' + (/contact|lead|message/i.test(table) ? 'demande' : 'commande') + '</b>', ''];
  PREFERRED.forEach(([keys, emoji, label]) => {
    const k = keys.find((x) => r[x] != null && r[x] !== '' && !used.has(x));
    if (!k) return;
    used.add(k);
    let val = fmt(r[k], k);
    if (k === 'total_dh' || k === 'total' || k === 'amount' || k === 'montant' || k === 'total_price') val += ' DH';
    lines.push(emoji + ' ' + label + ' : ' + esc(cut(val, 500)));
  });
  Object.keys(r).forEach((k) => {
    if (used.has(k) || NOISE.has(k) || /(^id$|_id$)/.test(k)) return;
    const v = fmt(r[k], k);
    if (v && v.length <= 200) lines.push('▫️ ' + esc(k) + ' : ' + esc(v));
  });
  return lines.join('\n');
}

function waNumber(phone) {
  let d = String(phone || '').replace(/[^0-9]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = '212' + d.slice(1);
  return d;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method' });

  const secret = process.env.NOTIFY_SECRET;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!secret || !token || !chatId) return res.status(500).json({ ok: false, error: 'missing_env' });
  if (req.headers['x-notify-secret'] !== secret) return res.status(401).json({ ok: false, error: 'unauthorized' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const record = body.record || {};
  const table = String(body.table || '');

  const payload = {
    chat_id: chatId,
    text: buildMessage(table, record),
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  const phone = record.phone || record.telephone || record.tel || record.whatsapp;
  const wa = waNumber(phone);
  if (wa.length >= 9) {
    payload.reply_markup = { inline_keyboard: [[{ text: '💬 Répondre sur WhatsApp', url: 'https://wa.me/' + wa }]] };
  }

  try {
    const tg = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!tg.ok) {
      const detail = await tg.text();
      return res.status(502).json({ ok: false, error: 'telegram', detail: detail.slice(0, 300) });
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(502).json({ ok: false, error: 'network' });
  }
};
