// Cotes des sets scellés, par le serveur MCP public de Brickfact (https://brickfact.com/blog/guidebooks/lego-api).
// C'est l'interface que Brickfact ouvre aux programmes, sans compte ni clé. Ne jamais lire les pages du site à la place.
// Une requête à la fois, avec une pause ; en cas de 429, on attend la durée demandée par le serveur.

import { median, OPP } from '../prix.js';

const URL = process.env.BRICKFACT_MCP_URL || 'https://mcp.brickfact.com/mcp';
const PAUSE = Number(process.env.BRICKFACT_PAUSE_MS ?? 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class QuotaError extends Error {}

// Disponibilité : libellés de Brickfact (« Déjà EOL », « En bref », « Au loin »…) ramenés à trois cas
export function availability(status) {
  if (!status) return null;
  if (/EOL|retired/i.test(status) && !/soon/i.test(status)) return 'Retiré de la vente';
  return /en bref|soon|bient/i.test(status) ? 'Retrait proche' : 'Encore en vente';
}

export async function connect() {
  let session = null, seq = 0;

  async function send(method, params, notification = false) {
    const body = { jsonrpc: '2.0', method, params };
    if (!notification) body.id = ++seq;
    for (let attempt = 0; ; attempt++) {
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
        if (attempt >= 3 || wait > 300) throw new QuotaError(`limite de Brickfact atteinte (réessayer dans ${wait} s)`);
        await sleep(wait * 1000);
        continue;
      }
      if (error || res.status >= 500) {
        if (attempt >= 2) throw error ?? new Error(`Brickfact : ${res.status}`);
        await sleep(3000 * (attempt + 1));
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
        rrp: d.currency === 'EUR' && d.rrp > 0 ? d.rrp : null,
        image_url: /^https:\/\/image-cdn\.brickfact\.com\//.test(d.image_url ?? '') ? d.image_url : null,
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
        shop_url: /^https:\/\/brickfact\.com\//.test(d.comparison_url ?? '') ? d.comparison_url : null,
      };
    },
  };
}
