// Règles de prix partagées entre l'application, le relevé et les tests.

export const round2 = (n) => Math.round(Number(n) * 100) / 100;
export const shiftDate = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// Lignes à écrire pour intégrer une série de cotes quotidiennes à l'historique déjà enregistré.
// On ne garde un jour que si la cote a changé, pour une base légère ; une cote corrigée par la source
// remplace la ligne du même jour. points et existing : [{ date, value }].
export function mergePoints(points, existing) {
  const known = [...existing].sort((a, b) => (a.date < b.date ? -1 : 1));
  const byDate = new Map(known.map((r) => [r.date, round2(r.value)]));
  const rows = [];
  let current = null, k = 0;
  for (const p of [...points].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    while (k < known.length && known[k].date < p.date) current = byDate.get(known[k++].date);
    const value = round2(p.value);
    if (!(value > 0)) continue;
    const same = byDate.get(p.date);
    if (same != null ? same !== value : current !== value) {
      rows.push({ date: p.date, value });
      byDate.set(p.date, value);
    }
    current = value;
  }
  return rows;
}

// Valeur en vigueur à une date : ligne la plus récente, valeur manuelle prioritaire le même jour
export function valueAt(rows, date) {
  let best = null;
  for (const r of rows) {
    if (r.date > date) continue;
    if (!best || r.date > best.date || (r.date === best.date && r.source === 'manuel')) best = r;
  }
  return best;
}

// Hausses et baisses sur N jours. Une cote manuelle n'est jamais comparée à une cote automatique :
// l'écart viendrait du changement de méthode, pas du marché.
export function movesAt(items, history, asOf, days) {
  const by = new Map();
  for (const h of history) (by.get(h.item_id) ?? by.set(h.item_id, []).get(h.item_id)).push(h);
  return items.map((i) => {
    const rows = (by.get(i.id) ?? []).filter((h) => applies(i, h));
    const a = valueAt(rows, shiftDate(asOf, -days)), b = valueAt(rows, asOf);
    if (!a || !b || a.source !== b.source || !(Number(a.value) > 0)) return null;
    const unit = round2(b.value - a.value);
    return unit ? { i, unit, delta: round2(unit * i.quantity), pct: (unit / a.value) * 100 } : null;
  }).filter(Boolean);
}

// Alerte « Variations » : mêmes seuils que la collection Pokémon
export const ALERT = { pct: 15, minEur: 1, days: 7 };
export const isAlert = (m) => Math.abs(m.pct) >= ALERT.pct && Math.abs(m.unit) >= ALERT.minEur;

export const median = (values) => {
  const v = values.map(Number).filter((n) => n > 0).sort((a, b) => a - b), m = v.length >> 1;
  return v.length ? round2(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) : null;
};

// Opportunité : prix en boutique, livré, nettement sous son prix habituel (médiane de 90 jours).
// Plafond : ni au-dessus du prix conseillé, ni au-dessus de la cote (le plus haut des deux). Sans lui, un set retiré,
// revendu trois fois son prix puis « soldé » à deux fois, passerait pour une affaire.
export const OPP = { min: 0.15, strong: 0.30, minDays: 20, maxAgeDays: 3 };
// Remise sur le prix conseillé, pour choisir les sets du catalogue dont le prix habituel mérite d'être vérifié
export const discount = (s) => (s.rrp > 0 && s.total_price > 0 ? 1 - s.total_price / s.rrp : null);
export const shopOf = (x, now = Date.now()) => (x.shop_price > 0 && x.shop_at && now - Date.parse(x.shop_at) < OPP.maxAgeDays * 864e5 ? Number(x.shop_price) : null);
export function opportunity(x, value, now = Date.now()) {
  const price = shopOf(x, now), usual = Number(x.shop_usual);
  if (price == null || !(usual > 0) || price > Math.max(Number(x.rrp) || 0, Number(value) || 0)) return null;
  const drop = 1 - price / usual;
  return drop >= OPP.min ? { drop, price, usual } : null;
}

// Retrait de la vente prévu dans les 3 mois, et set encore trouvable en boutique. Une date dépassée compte
// tant que la source ne dit pas le set retiré : c'est le plus souvent une estimation.
export const RETIRE_MONTHS = 3;
export const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
export function retiresSoon(x, today) {
  if (!x.retire_on || x.retirement === 'Retiré de la vente') return false;
  const [y, m] = today.split('-').map(Number);
  // Même jour, 3 mois plus tard ; ramené au dernier jour si le mois est plus court
  const end = lastDay(y, m + RETIRE_MONTHS), limit = `${end.slice(0, 8)}${today.slice(8) < end.slice(8) ? today.slice(8) : end.slice(8)}`;
  return x.retire_on <= limit;
}

// Un set ouvert n'est pas valorisé par Brickfact, qui ne cote que le scellé
export const applies = (i, h) => h.source === 'manuel' || !i.opened;
export const costOf = (i) => (i.purchase_price == null ? null : round2(i.purchase_price * i.quantity + Number(i.purchase_fees ?? 0)));
export const proceedsOf = (i) => round2((i.sold_price ?? 0) * i.quantity - Number(i.sold_fees ?? 0));
export const isSold = (i) => !!i.sold_date;
export const isGift = (i) => i.purchase_price != null && Number(i.purchase_price) === 0;
