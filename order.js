// Fonction serveur Vercel : reçoit la commande et l'envoie par e-mail (Resend).
// Variables d'environnement Vercel : RESEND_API_KEY (obligatoire), ORDER_EMAIL, EMAIL_FROM.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PHONE = /^0[5-7]\d{8}$/;
// Tarifs de livraison par code wilaya : [à domicile, Stop Desk] (null = non indiqué). Grille indicative E-com Delivery.
const SHIP={"01":[1100,750],"02":[680,400],"03":[880,550],"04":[700,350],"05":[700,400],"06":[700,400],"07":[950,620],"08":[1100,720],"09":[500,350],"10":[700,520],"11":[1600,1120],"12":[900,570],"13":[900,570],"14":[850,520],"15":[630,400],"16":[450,200],"17":[950,570],"18":[900,520],"19":[690,400],"20":[900,570],"21":[900,520],"22":[900,520],"23":[700,400],"24":[900,520],"25":[680,400],"26":[800,520],"27":[900,520],"28":[850,570],"29":[900,520],"30":[950,670],"31":[580,380],"32":[1100,670],"33":[1700,1200],"34":[800,520],"35":[550,350],"36":[850,520],"37":[1350,900],"38":[900,520],"39":[950,670],"40":[900,520],"41":[900,520],"42":[550,350],"43":[900,520],"44":[900,520],"45":[1100,670],"46":[900,520],"47":[950,620],"48":[900,520],"49":[1400,1000],"50":[null,null],"51":[950,620],"52":[1100,970],"53":[1600,1100],"54":[null,null],"55":[950,670],"56":[2400,1750],"57":[950,600],"58":[1000,550]};
const clean = (v, max = 150) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const dzd = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' DA';
const fail = (res, code, error) => res.status(code).json({ ok: false, error });

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return fail(res, 405, 'method');
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.website) return fail(res, 400, 'refused'); // champ piège anti-robot

  const key = process.env.RESEND_API_KEY;
  if (!key) return fail(res, 500, 'config');

  // Les prix viennent TOUJOURS du fichier products.json du serveur, jamais du navigateur.
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'products.json'), 'utf8'));
  } catch (e) {
    console.error('products.json illisible');
    return fail(res, 500, 'catalog');
  }
  const catalog = new Map((data.products || []).map((p) => [p.id, p]));
  const palette = data.palette || {};

  const c = body.customer || {};
  const customer = {
    first: clean(c.first, 60), last: clean(c.last, 60),
    phone: clean(c.phone, 30).replace(/[ .-]/g, '').replace(/^(\+|00)213/, '0'),
    email: clean(c.email, 120), wilaya: clean(c.wilaya, 60), address: clean(c.address, 200),
  };
  if (!customer.first || !customer.last || !customer.wilaya || customer.address.length < 5) return fail(res, 400, 'fields');
  if (!PHONE.test(customer.phone)) return fail(res, 400, 'phone');
  if (customer.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) return fail(res, 400, 'email');

  // Frais de livraison : calculés côté serveur d'après la wilaya (ex. "16 - Alger") et le mode choisi.
  const mode = body.delivery === 'desk' ? 'desk' : 'home';
  const rate = SHIP[customer.wilaya.slice(0, 2)];
  const shipFee = rate ? rate[mode === 'desk' ? 1 : 0] : null;
  if (!Number.isInteger(shipFee)) return fail(res, 400, 'delivery');

  const raw = Array.isArray(body.items) ? body.items : [];
  if (raw.length < 1 || raw.length > 30) return fail(res, 400, 'cart');
  const lines = [];
  let subtotal = 0;
  for (const it of raw) {
    const p = catalog.get(it && it.id);
    const qty = it && it.qty;
    if (!p || !Number.isInteger(qty) || qty < 1 || qty > 20) return fail(res, 400, 'item');
    const options = Array.isArray(p.colors) ? p.colors.filter((k) => palette[k]) : [];
    let colorName = '';
    if (options.length) {
      if (!options.includes(it.color)) return fail(res, 400, 'color');
      colorName = palette[it.color].fr;
    } else if (it.color) return fail(res, 400, 'color');
    const price = Number(p.price);
    if (!(price > 0)) return fail(res, 500, 'catalog');
    subtotal += price * qty;
    lines.push(`- ${qty} x ${(p.name && p.name.fr) || p.id}${colorName ? ' (' + colorName + ')' : ''} : ${dzd(price * qty)}`);
  }
  const total = subtotal + shipFee;

  const ref = 'YZ-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const text = [
    `Commande ${ref} - À CONFIRMER`, '',
    `Prénom : ${customer.first}`, `Nom : ${customer.last}`, `Téléphone : ${customer.phone}`,
    `E-mail : ${customer.email || 'non renseigné'}`, `Wilaya : ${customer.wilaya}`, `Adresse : ${customer.address}`, '',
    ...lines, `Sous-total produits : ${dzd(subtotal)}`,
    `Livraison (${mode === 'desk' ? 'Stop Desk' : 'à domicile'}) : ${dzd(shipFee)}`,
    `TOTAL À PAYER À LA LIVRAISON : ${dzd(total)}`, 'Paiement à la livraison',
  ].join('\n');

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'YOUZ Store <onboarding@resend.dev>',
        to: [process.env.ORDER_EMAIL || 'moonskyfall31@gmail.com'],
        subject: `Nouvelle commande ${ref}`,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      console.error('Resend a refusé la commande', ref, r.status);
      return fail(res, 502, 'send');
    }
  } catch (e) {
    console.error('Envoi impossible', ref);
    return fail(res, 502, 'send');
  }
  return res.status(200).json({ ok: true, ref, total });
};
