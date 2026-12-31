// Cotes des sets scellés, par le serveur MCP public de Brickfact (https://brickfact.com/blog/guidebooks/lego-api).
// C'est l'interface que Brickfact ouvre aux programmes, sans compte ni clé. Ne jamais lire les pages du site à la place.
// Une requête à la fois, avec une pause ; en cas de 429, on attend la durée demandée par le serveur.

import { discount, lastDay, median, OPP } from '../prix.js';

const URL = process.env.BRICKFACT_MCP_URL || 'https://mcp.brickfact.com/mcp';
const PAUSE = Number(process.env.BRICKFACT_PAUSE_MS ?? 500);
// Attente totale acceptée par relevé quand Brickfact répond « trop de requêtes » (429)
const PATIENCE = Number(process.env.BRICKFACT_PATIENCE_S ?? 900);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class QuotaError extends Error {}

const image = (url) => (/^https:\/\/image-cdn\.brickfact\.com\//.test(url ?? '') ? url : null);
const compare = (url) => (/^https:\/\/brickfact\.com\//.test(url ?? '') ? url : null);

// Mois inconnu : fin d'année
const retireOn = (d) => (d.retirement_year >= 2000 && d.retirement_year < 2100 ? lastDay(d.retirement_year, d.retirement_month >= 1 && d.retirement_month <= 12 ? d.retirement_month : 12) : null);
const setRow = (s) => ({
  set_number: String(s.set_id), name: String(s.name).slice(0, 200), pieces: s.pieces ?? null, release_year: s.release_year ?? null,
  retirement: availability(s.retirement_status), rrp: s.rrp > 0 ? s.rrp : null, image_url: image(s.image_url),
});
const valid = (s) => /^\d{3,9}$/.test(s.set_id) && s.name;

// Disponibilité : libellés de Brickfact (« Déjà EOL », « En bref », « Au loin »…) ramenés à trois cas
export function availability(status) {
  if (!status) return null;
  if (/EOL|retired/i.test(status) && !/soon/i.test(status)) return 'Retiré de la vente';
  return /en bref|soon|bient/i.test(status) ? 'Retrait proche' : 'Encore en vente';
}

export async function connect() {
  let session = null, seq = 0, waited = 0;

  async function send(method, params, notification = false) {
    const body = { jsonrpc: '2.0', method, params };
    if (!notification) body.id = ++seq;
    for (let attempt = 0; ;) {
      let res = null, error = null;
      try {
        res = await fetch(URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': 'collection-lego/1.0', ...(session ? { 'Mcp-Session-Id': session } : {}) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30000),
        });
      } catch (e) { error = e; }
      if (res?.status === 429) {
        const wait = Number(res.headers.get('retry-after')) || 60;
        // Une seule fois par relevé : qui limite, et comment (réponse du serveur, sans donnée de la collection)
        if (!waited) console.log(`Brickfact limite les requêtes (demande n° ${seq}) : ${[...res.headers].filter(([k]) => /^(retry-after|server|cf-mitigated|(x-)?ratelimit.*)$/i.test(k)).map(([k, v]) => `${k}=${v}`).join(', ')} ; ${(await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`);
        if (waited + wait > PATIENCE) throw new QuotaError(`limite de Brickfact atteinte, après ${waited} s d'attente`);
        waited += wait;
        await sleep(wait * 1000);
        continue;
      }
      if (error || res.status >= 500) {
        if (attempt >= 2) throw error ?? new Error(`Brickfact : ${res.status}`);
        await sleep(3000 * ++attempt);
        continue;
      }
      if (!res.ok) throw new Error(`Brickfact : ${res.status}`);
      session = res.headers.get('mcp-session-id') ?? session;
      const text = await res.text();
      if (notification) return null;
      const json = (res.headers.get('content-type') ?? '').includes('event-stream')
        ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).find((m) => m.id === body.id)
        : JSON.parse(text);
      if (!json) throw new Error('Brickfact : réponse vide');
      if (json.error) throw new Error(`Brickfact : ${json.error.message}`);
      return json.result;
    }
  }

  async function tool(name, setNumber, args = {}) {
    await sleep(PAUSE);
    const r = await send('tools/call', { name, arguments: { market: 'FR', language: 'fr', set_id: Number(setNumber), ...args } });
    const data = r?.structuredContent;
    if (r?.isError || !data) throw new Error('Brickfact : pas de donnée pour ce set');
    if (Number(data.set_id) !== Number(setNumber)) throw new Error('Brickfact : la réponse concerne un autre set');
    return data;
  }

  async function search(args) {
    await sleep(PAUSE);
    const r = await send('tools/call', { name: 'search_sets', arguments: { market: 'FR', language: 'fr', price_basis: 'delivered', limit: 20, ...args } });
    const d = r?.structuredContent;
    if (r?.isError || !Array.isArray(d?.sets) || d.currency !== 'EUR') throw new Error('Brickfact : recherche par thème impossible');
    return d;
  }

  await send('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'collection-lego', version: '1.0' } });
  await send('notifications/initialized', {}, true);

  return {
    // Cotes des 30 derniers jours : rattrape aussi les jours où le relevé n'a pas tourné
    async values(setNumber) {
      const d = await tool('get_price_history', setNumber, { range: '1M' });
      if (d.currency !== 'EUR' || d.kind !== 'market_valuation') throw new Error('Brickfact : ce n\'est pas une cote en euros');
      return (d.points ?? []).filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number(p.value) > 0);
    },
    async details(setNumber) {
      const d = await tool('get_set_details', setNumber);
      return {
        name: d.name ? String(d.name).slice(0, 200) : null,
        pieces: d.pieces ?? null,
        release_year: d.release_year ?? null,
        retirement: availability(d.retirement_status),
        retire_on: retireOn(d),
        retire_estimate: d.retirement_date_is_estimate ?? null,
        rrp: d.currency === 'EUR' && d.rrp > 0 ? d.rrp : null,
        image_url: image(d.image_url),
      };
    },
    // Meilleur prix livré du jour en boutique, et prix habituel : médiane des 90 derniers jours, aujourd'hui exclu
    async shop(setNumber) {
      const d = await tool('assess_deal', setNumber, { days: 90 });
      if (d.currency !== 'EUR') throw new Error('Brickfact : prix en boutique pas en euros');
      const today = new Date().toISOString().slice(0, 10);
      const past = (d.points ?? []).filter((p) => p.date < today && Number(p.value) > 0).map((p) => p.value);
      const price = Number(d.current_total) > 0 ? Number(d.current_total) : null;
      return {
        shop_price: price,
        shop_usual: past.length >= OPP.minDays ? median(past) : null,
        shop_name: price && d.current_retailer ? String(d.current_retailer).slice(0, 80) : null,
        shop_url: compare(d.comparison_url),
      };
    },
    // Sets d'un groupe de thèmes vendus au moins 15 % sous leur prix conseillé. On ne lit que les pages les plus remisées,
    // jamais le catalogue entier : le tri par remise les met à une extrémité (la fin, à ce jour), après les sets sans prix conseillé.
    async discounted(themeIds) {
      const page = (n) => search({ theme_ids: themeIds, sort: 'discount', page: n });
      const best = (d) => Math.max(...d.sets.map((s) => discount(s) ?? -Infinity));
      const first = await page(1), last = Math.max(1, Math.ceil(first.total / 20)), found = new Map();
      const keep = (d) => { for (const s of d.sets) if (discount(s) >= OPP.min) found.set(s.set_id, s); };
      keep(first);
      const forward = best(first) >= OPP.min;
      for (let k = 0, n = forward ? 2 : last; k < 12 && n > 1 && n <= last; k++, n += forward ? 1 : -1) {
        const d = await page(n);
        keep(d);
        if (Number.isFinite(best(d)) && best(d) < OPP.min) break;
      }
      return [...found.values()].filter(valid).map(setRow);
    },
    // Sets d'un groupe de thèmes annoncés « bientôt retirés » et encore en vente
    async retiring(themeIds) {
      const found = new Map();
      for (let n = 1; n <= 6; n++) {
        const d = await search({ theme_ids: themeIds, retirement: 'retiring_soon', sort: 'price_asc', page: n });
        for (const s of d.sets) found.set(s.set_id, s);
        if (n * 20 >= d.total) break;
      }
      return [...found.values()].filter(valid).map(setRow);
    },
    // Date de retrait et meilleure offre livrée, en une seule requête
    async retirementOf(setNumber) {
      const d = await tool('get_set_details', setNumber, { price_basis: 'delivered' });
      const best = (d.offers ?? []).filter((o) => o.total > 0 && o.currency === 'EUR').sort((a, b) => a.total - b.total)[0];
      return {
        retirement: availability(d.retirement_status), retire_on: retireOn(d), retire_estimate: d.retirement_date_is_estimate ?? null,
        shop_price: best?.total ?? null, shop_usual: null, shop_name: best?.retailer ? String(best.retailer).slice(0, 80) : null, shop_url: compare(d.comparison_url),
      };
    },
  };
}
