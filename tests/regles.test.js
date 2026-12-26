import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePoints, valueAt, movesAt, costOf, proceedsOf, opportunity, median, isAlert, discount, retiresSoon, lastDay } from '../prix.js';
import { parseCSV, readRow, sameKey, toCSV, toDate, decodeText, missingCSV, readPurchases } from '../csv.js';
import { encrypt, decrypt } from '../scripts/backup.js';
import { availability } from '../scripts/brickfact.js';

const pts = (...v) => v.map((value, k) => ({ date: `2026-01-0${k + 1}`, value }));

test('mergePoints ne garde que les changements', () => {
  assert.deepEqual(mergePoints(pts(10, 10, 12, 12), []), [{ date: '2026-01-01', value: 10 }, { date: '2026-01-03', value: 12 }]);
});

test('mergePoints : relancer le relevé ne crée rien, même quand la fenêtre glisse', () => {
  const stored = mergePoints(pts(10, 10, 12, 12), []);
  assert.deepEqual(mergePoints(pts(10, 10, 12, 12), stored), []);
  assert.deepEqual(mergePoints(pts(10, 10, 12, 12).slice(1), stored), []);
});

test('mergePoints remplace une cote corrigée le même jour et ignore les zéros', () => {
  const points = [{ date: '2026-01-02', value: 503.27 }, { date: '2026-01-03', value: 0 }];
  assert.deepEqual(mergePoints(points, [{ date: '2026-01-02', value: 428 }]), [{ date: '2026-01-02', value: 503.27 }]);
});

test('valueAt : la valeur manuelle prime le même jour', () => {
  const rows = [
    { date: '2026-01-02', value: 5, source: 'manuel' },
    { date: '2026-01-02', value: 4, source: 'brickfact' },
    { date: '2026-01-04', value: 9, source: 'brickfact' },
  ];
  assert.equal(valueAt(rows, '2026-01-03').value, 5);
  assert.equal(valueAt(rows, '2026-01-01'), null);
});

test('movesAt compte la quantité et ne mélange pas deux sources', () => {
  const history = (source) => [
    { item_id: 'a', date: '2026-01-01', value: 10, source: 'brickfact' },
    { item_id: 'a', date: '2026-01-08', value: 12, source },
  ];
  const [m] = movesAt([{ id: 'a', quantity: 2 }], history('brickfact'), '2026-01-08', 7);
  assert.equal(m.delta, 4);
  assert.equal(m.pct, 20);
  assert.deepEqual(movesAt([{ id: 'a', quantity: 2 }], history('manuel'), '2026-01-08', 7), []);
});

test('set ouvert : cote Brickfact ignorée, état conservé par le CSV', () => {
  const h = [{ item_id: 'a', date: '2026-01-01', value: 10, source: 'brickfact' }, { item_id: 'a', date: '2026-01-08', value: 12, source: 'brickfact' }];
  assert.deepEqual(movesAt([{ id: 'a', quantity: 1, opened: true }], h, '2026-01-08', 7), []);
  const x = readRow({ numero: '123', nom: 'A', etat: 'Ouvert' });
  assert.equal(x.item.opened, true);
  assert.equal(readRow(parseCSV(toCSV([x.item]))[0]).item.opened, true);
});

test('coût et vente : frais compris, cadeau à 0 €, prix inconnu sans coût', () => {
  assert.equal(costOf({ purchase_price: 10.1, quantity: 3, purchase_fees: 2 }), 32.3);
  assert.equal(costOf({ purchase_price: 0, quantity: 1 }), 0);
  assert.equal(costOf({ purchase_price: null, quantity: 1 }), null);
  assert.equal(proceedsOf({ sold_price: 20, quantity: 2, sold_fees: 5 }), 35);
});

test('disponibilité : libellés Brickfact normalisés', () => {
  assert.equal(availability('Déjà EOL'), 'Retiré de la vente');
  assert.equal(availability('En bref'), 'Retrait proche');
  assert.equal(availability('Au loin'), 'Encore en vente');
  assert.equal(availability(null), null);
});

const HEAD = 'numero;nom;theme;quantite;etat;paye_unite_eur;date_achat;valeur_unite_eur;valeur_source;valeur_date';

test('CSV : lecture, refus d\'un état inconnu et des valeurs illisibles', () => {
  const [ok, used, bad] = parseCSV([
    `\uFEFF${HEAD}`,
    '123-1;"Le ""Nom""; long";T;2;Scellé;9,50;2025-01-02;12.00;Brickfact;2026-12-24',
    '124;B;T;1;Abîmé;1;;;;',
    '125;C;T;1;Scellé;abc;;;;',
  ].join('\r\n'));
  const x = readRow(ok);
  assert.equal(x.item.set_number, '123');
  assert.equal(x.item.name, 'Le "Nom"; long');
  assert.equal(x.item.purchase_price, 9.5);
  assert.deepEqual(x.price, { value: 12, date: '2026-12-24', source: 'brickfact' });
  assert.throws(() => readRow(used), /inconnu/);
  assert.throws(() => readRow(bad), /illisible/);
  assert.throws(() => readRow({ ...ok, date_achat: '2025-02-30' }), /AAAA-MM-JJ/);
});

test('CSV : un export se réimporte à l\'identique, sans formule de tableur', () => {
  const [r] = parseCSV(`${HEAD}\n123;=1+1;T;1;Scellé;0.00;2025-01-02;12.00;Brickfact;2026-12-24`);
  const x = readRow(r);
  const out = toCSV([{ ...x.item, current: x.price }]);
  assert.match(out, /'=1\+1/);
  assert.equal(sameKey(readRow(parseCSV(out)[0]).item), sameKey(x.item));
});

test('sauvegarde : relue avec le bon mot de passe seulement', () => {
  const b = encrypt('{"a":"é"}', 'un mot de passe long');
  assert.equal(decrypt(b, 'un mot de passe long'), '{"a":"é"}');
  assert.throws(() => decrypt(b, 'un autre mot de passe'));
});

test('opportunité : décote réelle, plafonnée au prix conseillé et à la cote', () => {
  const now = Date.parse('2026-12-26T12:00:00Z'), shop_at = '2026-12-26T06:00:00Z';
  const o = (x, value) => opportunity({ shop_at, ...x }, value, now);
  assert.equal(Math.round(o({ shop_price: 19.9, shop_usual: 24.58, rrp: 27.99 }, 20.13).drop * 100), 19);
  assert.equal(o({ shop_price: 75, shop_usual: 88.91, rrp: 44.99 }, 39.93), null, 'set retiré vendu trop cher');
  assert.equal(o({ shop_price: 558.99, shop_usual: 649.99, rrp: 649.99 }, 541.67), null, '14 % ne suffit pas');
  assert.equal(o({ shop_price: 10, shop_usual: null, rrp: 20 }, 20), null, 'pas assez d\'historique');
  assert.equal(o({ shop_price: 10, shop_usual: 20, rrp: 20, shop_at: '2026-12-20T06:00:00Z' }, 20), null, 'prix trop vieux');
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
});

test('alerte de variation : 15 % et 1 € au moins', () => {
  assert.equal(isAlert({ pct: -16, unit: -2 }), true);
  assert.equal(isAlert({ pct: 30, unit: 0.9 }), false);
  assert.equal(isAlert({ pct: 14.9, unit: 50 }), false);
});

test('remise sur le prix conseillé', () => {
  assert.equal(discount({ rrp: 100, total_price: 80 }).toFixed(2), '0.20');
  assert.equal(discount({ rrp: null, total_price: 80 }), null);
  assert.equal(discount({ rrp: 100, total_price: null }), null);
});

test('prix d\'achat manquants : aller-retour par Excel', () => {
  const items = [{ id: 'a', set_number: '123', name: 'Été ; 1', quantity: 2, current: { value: 12.5 } }, { id: 'b', set_number: '456', name: 'B', quantity: 1 }, { id: 'c', set_number: '789', name: 'C', quantity: 1 }];
  const rows = parseCSV(missingCSV(items));
  assert.equal(rows[0].valeur_unitaire, '12,5');
  Object.assign(rows[0], { prix_achat_unitaire: '1 049,90 €', date_achat: '5/3/2025', frais: '4,5' });
  Object.assign(rows[2], { prix_achat_unitaire: 'dix' });
  const { updates, errors } = readPurchases([...rows, { id: 'zzz', prix_achat_unitaire: '3' }], items);
  assert.deepEqual(updates.map((u) => [u.item.id, u.patch]), [['a', { purchase_price: 1049.9, purchase_date: '2025-03-05', purchase_fees: 4.5 }]]);
  assert.equal(errors.length, 2);
  assert.equal(readPurchases([{ id: 'b', prix_achat_unitaire: '0', date_achat: '31/02/2025' }], items).errors.length, 1);
  assert.deepEqual(readPurchases([{ id: 'b', prix_achat_unitaire: '0' }], items).updates[0].patch, { purchase_price: 0 });
});

test('fichier enregistré par Excel : dates françaises et accents Windows', () => {
  assert.equal(toDate('26/12/2026'), '2026-12-26');
  assert.equal(toDate(''), null);
  assert.equal(toDate('32/01/2026'), undefined);
  assert.equal(decodeText(new Uint8Array([0xc9, 0x74, 0xe9])), 'Été');
  assert.equal(decodeText(new TextEncoder().encode('Été')), 'Été');
});

test('retrait sous 3 mois', () => {
  const soon = (retire_on, today = '2026-12-26', retirement = 'Retrait proche') => retiresSoon({ retire_on, retirement }, today);
  assert.equal(lastDay(2026, 12), '2026-12-31');
  assert.equal(lastDay(2028, 2), '2028-02-29');
  assert.equal(soon('2026-12-31'), true);
  assert.equal(soon('2027-02-28'), true);
  assert.equal(soon('2027-03-31'), false);
  assert.equal(soon('2027-02-28', '2026-11-30'), true, 'mois plus court');
  assert.equal(soon('2026-11-30'), true, 'date dépassée mais set encore en vente');
  assert.equal(soon('2026-12-31', '2026-12-26', 'Retiré de la vente'), false);
  assert.equal(soon(null), false);
});
