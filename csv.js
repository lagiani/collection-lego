// Lecture et écriture du CSV de la collection (mêmes colonnes à l'import et à l'export).
export const CSV_COLUMNS = ['numero', 'nom', 'theme', 'quantite', 'etat', 'paye_unite_eur', 'date_achat', 'valeur_unite_eur', 'valeur_source', 'valeur_date', 'frais_achat', 'date_vente', 'prix_vente_unite', 'frais_vente', 'notes'];

export const num = (v) => {
  const s = String(v ?? '').replace(/[\s\u202f€]/g, '').replace(',', '.');
  return s === '' ? null : Number(s);
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// Date AAAA-MM-JJ, ou JJ/MM/AAAA : Excel français réécrit les dates ainsi en enregistrant. null si vide, undefined si illisible
export function toDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/), iso = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s;
  return isDate(iso) ? iso : undefined;
}
// Excel enregistre souvent en Windows-1252 : sans ce repli, les accents seraient perdus
export function decodeText(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return new TextDecoder('windows-1252').decode(buffer); }
}

export function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split('\n')[0], count = (c) => first.split(c).length;
  const sep = count(';') >= count(',') ? ';' : ',';
  const rows = [];
  let row = [], field = '', quoted = false;
  const endRow = () => { row.push(field); field = ''; if (row.some((v) => v.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else field += c;
  }
  endRow();
  const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

// Une ligne du CSV → { item, price }, ou une erreur en clair
export function readRow(r) {
  const fail = (m) => { throw new Error(`${r.numero || r.nom || 'ligne vide'} : ${m}`); };
  const amount = (k) => { const n = num(r[k]); if (n != null && !(n >= 0 && n < 1e8)) fail(`${k} illisible`); return n; };
  const date = (k) => { const d = toDate(r[k]); if (d === undefined) fail(`${k} doit être au format AAAA-MM-JJ ou JJ/MM/AAAA`); return d; };
  const number = String(r.numero ?? '').replace(/-1$/, '');
  if (!/^\d{3,9}$/.test(number)) fail('numéro de set illisible');
  if (!r.nom) fail('nom manquant');
  const opened = /^(ouvert|occasion|used|opened)/i.test(r.etat ?? '');
  if (r.etat && !opened && !/^(scell[ée]|neuf|new|sealed)/i.test(r.etat)) fail(`état « ${r.etat} » inconnu : écris Scellé ou Ouvert`);
  const quantity = r.quantite ? num(r.quantite) : 1;
  if (!Number.isInteger(quantity) || quantity < 1) fail('quantité illisible');
  const value = amount('valeur_unite_eur');
  return {
    item: {
      set_number: number, name: r.nom, theme: r.theme || null, quantity, ...(opened ? { opened } : {}),
      purchase_price: amount('paye_unite_eur'), purchase_fees: amount('frais_achat'), purchase_date: date('date_achat'),
      sold_date: date('date_vente'), sold_price: amount('prix_vente_unite'), sold_fees: amount('frais_vente'), notes: r.notes || null,
    },
    price: value == null ? null : { value, date: date('valeur_date'), source: /^brickfact$/i.test(r.valeur_source ?? '') ? 'brickfact' : 'manuel' },
  };
}

// Même achat : même set, même date, même prix payé. Réimporter le fichier n'ajoute donc pas de doublon.
export const sameKey = (i) => [i.set_number, i.purchase_date ?? '', i.purchase_price == null ? '' : Number(i.purchase_price).toFixed(2), i.sold_date ?? ''].join('|');

// Une cellule qui commence par = + - @ serait exécutée comme formule par un tableur
const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCSV = (items) => '\uFEFF' + [CSV_COLUMNS, ...items.map((i) => [
  i.set_number, i.name, i.theme, i.quantity, i.opened ? 'Ouvert' : 'Scellé', i.purchase_price, i.purchase_date, i.current?.value, i.current ? (i.current.source === 'brickfact' ? 'Brickfact' : 'Manuel') : '', i.current?.date,
  i.purchase_fees, i.sold_date, i.sold_price, i.sold_fees, i.notes])].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
export const templateCSV = () => '\uFEFF' + CSV_COLUMNS.join(';') + '\r\n';

// Prix d'achat manquants : liste à remplir (format Excel français), puis lecture du fichier rempli
const MISSING_COLUMNS = ['id', 'numero', 'nom', 'theme', 'quantite', 'valeur_unitaire', 'prix_achat_unitaire', 'date_achat', 'frais'];
const frNum = (n) => (n == null ? '' : String(Math.round(Number(n) * 100) / 100).replace('.', ','));
export const missingCSV = (items) => '\uFEFF' + [MISSING_COLUMNS, ...items.map((i) => [i.id, i.set_number, i.name, i.theme, i.quantity, frNum(i.current?.value), '', i.purchase_date ? i.purchase_date.split('-').reverse().join('/') : '', frNum(i.purchase_fees)])]
  .map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
export function readPurchases(rows, items) {
  const known = new Map(items.map((i) => [i.id, i])), updates = [], errors = [];
  rows.forEach((r, n) => {
    if (!r.prix_achat_unitaire) return;
    try {
      const item = known.get(r.id);
      if (!item) throw new Error('set introuvable (supprimé, ou colonne « id » modifiée ?)');
      const amount = (k) => { const v = num(r[k]); if (v != null && !(v >= 0 && v < 1e8)) throw new Error(`${k} illisible « ${r[k]} »`); return v; };
      const patch = { purchase_price: amount('prix_achat_unitaire') }, date = toDate(r.date_achat), fees = amount('frais');
      if (date === undefined) throw new Error(`date illisible « ${r.date_achat} »`);
      if (date) patch.purchase_date = date;
      if (fees != null) patch.purchase_fees = fees;
      updates.push({ item, patch });
    } catch (e) { errors.push(`Ligne ${n + 2} (${r.nom || r.id || 'sans nom'}) : ${e.message}`); }
  });
  return { updates, errors };
}
