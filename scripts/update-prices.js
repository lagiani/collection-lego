// Relevé quotidien des cotes Brickfact, lancé par GitHub Actions (.github/workflows/prix.yml).
// Le journal d'un dépôt public est lisible par tous : n'y écrire que des nombres de sets, jamais un nom, un numéro ou un prix.
import { mergePoints, opportunity, retiresSoon, shiftDate } from '../prix.js';
import { connect, QuotaError } from './brickfact.js';
import { supabase } from './supabase.js';

// Thèmes surveillés pour les décotes hors collection : nom affiché, identifiants Brickfact (outil list_themes)
const THEMES = { 'Star Wars': [5], 'Harry Potter': [25], 'Batman et Marvel': [38, 51, 34, 22], 'Pokémon': [166] };

const db = supabase();
const items = await db.selectAll('items?select=*&sold_date=is.null&order=id');
// Table absente (404) tant que schema.sql n'a pas été relancé
const wishes = await db.selectAll('wishlist?select=*&order=id').catch((e) => { if (e.status === 404) return []; throw e; });
if (!items.length && !wishes.length) {
  console.log('Aucun set à relever : importe d\'abord la collection dans l\'application.');
  process.exit(0);
}
const today = new Date().toISOString().slice(0, 10);
// Historique récent, plus la dernière cote connue de chaque set (qui peut être plus ancienne si elle n'a pas bougé)
const existing = new Map();
for (const r of await db.selectAll(`price_history?select=item_id,date,value&source=eq.brickfact&date=gte.${shiftDate(today, -400)}&order=id`)) {
  (existing.get(r.item_id) ?? existing.set(r.item_id, []).get(r.item_id)).push({ date: r.date, value: Number(r.value) });
}

const bySet = new Map();
for (const i of items) (bySet.get(i.set_number) ?? bySet.set(i.set_number, []).get(i.set_number)).push(i);
console.log(`${items.length} lignes, ${bySet.size} sets différents.`);

const source = await connect().catch((e) => {
  console.error(`Relevé impossible : ${e.message}. Rien n'est perdu, le prochain relevé relit 30 jours.`);
  process.exit(1);
});
// Les sets ouverts gardent leur valeur manuelle : pour eux, seule la fiche est complétée
const toPrice = [...bySet.values()].filter((lines) => lines.some((i) => !i.opened)).length;
let rows = [], priced = 0, written = 0, empty = 0, failed = 0, detailed = 0;
const reasons = new Map();
async function flush() {
  if (!rows.length) return;
  await db.write('POST', 'price_history?on_conflict=item_id,date,source', rows, 'resolution=merge-duplicates');
  written += rows.length;
  rows = [];
}
const DETAILS_MAX_AGE = 30 * 864e5;
// Fiche à relire : absente, vieille d'un mois, ou date de retrait manquante pour un set bientôt retiré
const outdated = (x) => !x.details_at || Date.now() - Date.parse(x.details_at) > DETAILS_MAX_AGE || (x.retire_on === null && x.retirement === 'Retrait proche');
// Colonnes de retrait absentes tant que schema.sql n'a pas été relancé
const fit = ({ retire_on, retire_estimate, ...d }, x) => ('retire_on' in x ? { ...d, retire_on, retire_estimate } : d);
let quota = false;
for (const [number, lines] of bySet) {
  try {
    const sealed = lines.filter((i) => !i.opened);
    const points = sealed.length ? await source.values(number) : [];
    if (sealed.length) { if (points.length) priced++; else empty++; }
    for (const i of sealed) for (const r of mergePoints(points, existing.get(i.id) ?? [])) rows.push({ item_id: i.id, user_id: i.user_id, ...r, source: 'brickfact' });
    if (rows.length >= 500) await flush();
    // Fiche du set (image, pièces, statut) : à l'ajout, puis une fois par mois
    if (lines.some(outdated)) {
      const { name, ...d } = await source.details(number);
      for (const i of lines) await db.write('PATCH', `items?id=eq.${i.id}`, { ...fit(d, i), details_at: new Date().toISOString() });
      detailed++;
    }
  } catch (e) {
    if (e.supabase) throw e;
    failed++;
    reasons.set(e.message, (reasons.get(e.message) ?? 0) + 1);
    if (e instanceof QuotaError) { quota = true; break; }
  }
}
await flush();
console.log(`${priced} sets cotés, ${empty} sans cote, ${failed} en erreur, ${written} changements de cote enregistrés, ${detailed} fiches complétées.`);
for (const [why, n] of reasons) console.log(`  ${n} × ${why}`);

// Souhaits, puis prix en boutique : après les cotes, qui passent en premier si la limite de la source est atteinte.
// Un échec ici est signalé dans le journal sans faire échouer le relevé.
let shops = 0, wished = 0, missed = 0;
const attempt = async (fn) => {
  if (quota) return;
  try { await fn(); } catch (e) { if (e.supabase) throw e; missed++; if (e instanceof QuotaError) quota = 'boutiques'; }
};
const quotaOnPrices = quota;
for (const w of wishes) await attempt(async () => {
  const row = { value: (await source.values(w.set_number)).at(-1)?.value ?? null };
  if (outdated(w)) {
    const { name, ...d } = await source.details(w.set_number);
    Object.assign(row, fit(d, w), { name: w.name ?? name, details_at: new Date().toISOString() });
  }
  await db.write('PATCH', `wishlist?id=eq.${w.id}`, row);
  wished++;
});
// Un seul appel par set, même s'il est à la fois possédé et souhaité
const targets = new Map();
for (const w of wishes) targets.set(w.set_number, [`wishlist?id=eq.${w.id}`]);
if (items.length && 'shop_at' in items[0]) for (const [number, lines] of bySet) targets.set(number, [...(targets.get(number) ?? []), ...lines.map((i) => `items?id=eq.${i.id}`)]);
for (const [number, paths] of targets) await attempt(async () => {
  const row = { ...await source.shop(number), shop_at: new Date().toISOString() };
  for (const path of paths) await db.write('PATCH', path, row);
  shops++;
});
console.log(`${wished} souhaits et ${shops} prix en boutique mis à jour, ${missed} en erreur.`);
// Décotes des thèmes surveillés ; un set déjà possédé ou souhaité vient d'être vérifié plus haut
if (await db.selectAll('deals?select=set_number&order=set_number').catch((e) => { if (e.status === 404) return null; throw e; })) {
  const seen_at = new Date().toISOString(), deals = new Map();
  const dated = await db.selectAll('deals?select=retire_on&order=set_number').then(() => true, (e) => { if (e.status === 400) return false; throw e; });
  let checked = 0, retiring = 0;
  missed = 0;
  for (const [theme, ids] of Object.entries(THEMES)) {
    let found = [];
    await attempt(async () => { found = await source.discounted(ids); });
    for (const s of found) if (!targets.has(s.set_number) && !deals.has(s.set_number)) await attempt(async () => {
      const row = { ...s, theme, ...await source.shop(s.set_number), shop_at: seen_at, seen_at };
      checked++;
      if (opportunity(row, null)) deals.set(s.set_number, row);
    });
  }
  const nDeals = deals.size;
  // Retraits proches : la recherche ne donne pas la date, il faut lire chaque fiche
  if (dated) {
    for (const row of deals.values()) Object.assign(row, { retire_on: null, retire_estimate: null });
    for (const [theme, ids] of Object.entries(THEMES)) {
      let found = [];
      await attempt(async () => { found = await source.retiring(ids); });
      for (const s of found) if (!targets.has(s.set_number)) await attempt(async () => {
        const d = await source.retirementOf(s.set_number), known = deals.get(s.set_number);
        if (!retiresSoon(d, today)) return;
        if (known) Object.assign(known, { retirement: d.retirement, retire_on: d.retire_on, retire_estimate: d.retire_estimate });
        else if (d.shop_price) deals.set(s.set_number, { ...s, theme, ...d, shop_at: seen_at, seen_at });
        else return;
        retiring++;
      });
    }
  }
  if (deals.size) await db.write('POST', 'deals?on_conflict=set_number', [...deals.values()], 'resolution=merge-duplicates');
  console.log(`Thèmes surveillés : ${checked} sets remisés vérifiés, ${nDeals} décotes retenues, ${retiring} retraits proches, ${missed} en erreur.`);
}
// Échec visible (GitHub envoie un e-mail) si la source ne répond plus correctement
if (quotaOnPrices || priced < toPrice * 0.8) {
  console.error('Relevé incomplet : moins de 80 % des sets cotés, ou limite de la source atteinte.');
  process.exit(1);
}
