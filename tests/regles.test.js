import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePoints, valueAt, movesAt, costOf, proceedsOf } from '../prix.js';
import { parseCSV, readRow, sameKey, toCSV } from '../csv.js';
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
