// Lecture et écriture du CSV de la collection (mêmes colonnes à l'import et à l'export).
export const CSV_COLUMNS = ['numero', 'nom', 'theme', 'quantite', 'etat', 'paye_unite_eur', 'date_achat', 'valeur_unite_eur', 'valeur_source', 'valeur_date', 'frais_achat', 'date_vente', 'prix_vente_unite', 'frais_vente', 'notes'];

export const num = (v) => {
  const s = String(v ?? '').replace(/[\s\u202f€]/g, '').replace(',', '.');
  return s === '' ? null : Number(s);
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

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
  const date = (k) => { if (!r[k]) return null; if (!isDate(r[k])) fail(`${k} doit être au format AAAA-MM-JJ`); return r[k]; };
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
