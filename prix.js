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

// Un set ouvert n'est pas valorisé par Brickfact, qui ne cote que le scellé
export const applies = (i, h) => h.source === 'manuel' || !i.opened;
export const costOf = (i) => (i.purchase_price == null ? null : round2(i.purchase_price * i.quantity + Number(i.purchase_fees ?? 0)));
export const proceedsOf = (i) => round2((i.sold_price ?? 0) * i.quantity - Number(i.sold_fees ?? 0));
export const isSold = (i) => !!i.sold_date;
export const isGift = (i) => i.purchase_price != null && Number(i.purchase_price) === 0;
