import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { lineChart, donutChart } from './chart.js';
import { round2, shiftDate, movesAt, costOf, proceedsOf, isSold, isGift, applies } from './prix.js';
import { parseCSV, readRow, sameKey, toCSV, num } from './csv.js';

// À changer avec CACHE dans sw.js à chaque mise à jour
const APP_VERSION = 6;
const app = document.getElementById('app');
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Mode discret : montants masqués à l'écran (les exports et la base ne changent pas)
const isDiscret = () => document.documentElement.classList.contains('discret');
const money = (n, digits) => (n == null || Number.isNaN(Number(n)) ? '—' : isDiscret() ? '•••• €' : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: digits, minimumFractionDigits: digits }));
const eur = (n) => money(n, 2), eur0 = (n) => money(n, 0);
const signed = (n, f = eur) => `${n >= 0 ? '+' : '−'}${f(Math.abs(n))}`;
const pct = (n) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
const tone = (n) => (n >= 0 ? 'up' : 'down');
const plural = (n, s) => `${n} ${s}${n > 1 ? 's' : ''}`;
const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const frDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('fr-FR') : '—');

function toast(msg, ms = 3000) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}
if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  app.innerHTML = '<div class="notice">Configuration manquante : renseigne SUPABASE_URL et SUPABASE_ANON_KEY dans <code>config.js</code> (voir README).</div>';
  throw new Error('config.js non renseigné');
}
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let user = null;
const check = ({ data, error }) => { if (error) throw error; return data; };

async function selectAll(build) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const data = check(await build().range(from, from + 999));
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

// ---------------------------------------------------------------------------
// Données, avec une copie sur l'appareil pour consulter hors ligne
// ---------------------------------------------------------------------------
// Préfixe « lego- » : l'adresse GitHub Pages, donc ce stockage, est partagée avec la collection Pokémon
const SNAPSHOT = 'lego-hors-ligne';
const isNetErr = (e) => !navigator.onLine || /fetch|network|load failed/i.test(e?.message ?? '');
const readSnapshot = () => { try { const s = JSON.parse(localStorage.getItem(SNAPSHOT)); return Array.isArray(s?.items) ? s : null; } catch { return null; } };
let cache = null, generation = 0, offline = false;
const invalidate = () => { cache = null; historyCache = null; generation++; };

function setOffline(savedAt) {
  offline = !!savedAt;
  $('offline').hidden = !savedAt;
  if (savedAt) $('offline').textContent = `Hors ligne : collection du ${new Date(savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, en lecture seule.`;
}
async function loadItems() {
  if (cache) return cache;
  const gen = generation;
  try {
    const [items, values] = await Promise.all([
      selectAll(() => sb.from('items').select('*').order('created_at', { ascending: false }).order('id')),
      selectAll(() => sb.from('item_values').select('*').order('item_id')),
    ]);
    const by = new Map(values.map((v) => [v.item_id, v]));
    const fresh = items.map((i) => ({ ...i, current: by.get(i.id) ?? null }));
    setOffline(null);
    if (gen === generation) {
      cache = fresh;
      try { localStorage.setItem(SNAPSHOT, JSON.stringify({ user: user.id, saved_at: new Date().toISOString(), items: fresh })); } catch { /* stockage plein */ }
    }
    return fresh;
  } catch (e) {
    const snap = isNetErr(e) && readSnapshot();
    if (!snap || snap.user !== user.id) throw e;
    setOffline(snap.saved_at);
    return snap.items;
  }
}
let historyCache = null;
const loadHistory = () => historyCache ??= selectAll(() => sb.from('price_history').select('item_id,date,value,source').order('id')).catch((e) => { historyCache = null; throw e; });
window.addEventListener('online', () => { if (offline) { invalidate(); route(); } });

const valueOf = (i) => (i.current ? round2(i.current.value * i.quantity) : null);
function gainOf(i) {
  const cost = costOf(i), v = isSold(i) ? proceedsOf(i) : valueOf(i);
  if (cost == null || v == null) return null;
  return { eur: round2(v - cost), pct: cost > 0 ? ((v - cost) / cost) * 100 : null };
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
let routeSeq = 0;
async function route() {
  if (!user) return viewLogin();
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  document.querySelectorAll('nav.bottom a').forEach((a) => a.classList.toggle('active', a.dataset.route === (['item', 'modifier'].includes(name) ? 'catalogue' : name === 'assurance' ? 'donnees' : name)));
  const seq = ++routeSeq;
  const view = { '': viewDashboard, catalogue: viewCatalogue, item: viewItem, ajouter: viewForm, modifier: viewForm, donnees: viewData, assurance: viewInsurance }[name] ?? viewDashboard;
  try {
    // Chaque vue renvoie son affichage : une page lente n'écrase pas celle ouverte entre-temps
    const render = await view(arg);
    if (seq !== routeSeq) return;
    render();
    window.scrollTo(0, 0);
  } catch (e) {
    if (seq !== routeSeq) return;
    console.error(e);
    app.innerHTML = `<div class="notice">Erreur : ${esc(e.message ?? e)}</div>`;
  }
}
window.addEventListener('hashchange', route);
const go = (hash) => (location.hash === hash ? route() : (location.hash = hash));

// Bouton occupé pendant l'enregistrement ; une erreur s'affiche et rien n'est perdu
async function busy(button, fn) {
  if (offline) return toast('Hors ligne : modification impossible.');
  button.disabled = true;
  try { await fn(); } catch (e) { console.error(e); toast(`Échec : ${e.message ?? e}`, 6000); } finally { button.disabled = false; }
}

function viewLogin() {
  app.innerHTML = `
    <form id="login" class="card stack">
      <h2>Connexion</h2>
      <div><label for="email">E-mail</label><input id="email" type="email" autocomplete="email" required></div>
      <div><label for="pw">Mot de passe</label><input id="pw" type="password" autocomplete="current-password" minlength="8" required></div>
      <button class="primary" type="submit">Se connecter</button>
      <button class="secondary" type="button" id="signup">Créer mon compte (première fois)</button>
      <p class="muted small">Une fois ton compte créé, désactive les inscriptions dans Supabase (voir le README).</p>
    </form>`;
  const form = $('login');
  const creds = () => ({ email: $('email').value.trim(), password: $('pw').value });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword(creds());
    if (error) toast(`Connexion impossible : ${error.message}`, 6000);
  });
  $('signup').addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    const { data, error } = await sb.auth.signUp({ ...creds(), options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) return toast(`Création impossible : ${error.message}`, 6000);
    if (!data.session) toast('Compte créé. Valide l\'e-mail reçu, puis connecte-toi.', 8000);
  });
}

// ---------------------------------------------------------------------------
// Listes
// ---------------------------------------------------------------------------
const thumb = (i) => (i.image_url ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" alt="" data-name="${esc(i.set_number)}" src="${esc(i.image_url)}">` : `<span class="thumb">${esc(i.set_number)}</span>`);
// Image refusée ou supprimée : le numéro du set prend sa place
document.addEventListener('error', (e) => {
  if (e.target.matches?.('img[data-name]')) e.target.replaceWith(Object.assign(document.createElement('span'), { className: 'thumb', textContent: e.target.dataset.name }));
}, true);
const priceCell = (i) => (isSold(i) ? `${eur(proceedsOf(i))}<br><span class="sub">vendu</span>` : i.current ? eur(valueOf(i)) : '<span class="muted">sans cote</span>');
const itemList = (items, note = () => '') => `<ul class="list">${items.map((i) => `
  <li><a href="#/item/${i.id}">${thumb(i)}
    <span><span class="name">${esc(i.name)}${i.quantity > 1 ? ` <span class="muted">×${i.quantity}</span>` : ''}</span><br><span class="sub">${esc(i.set_number)} · ${esc(i.theme ?? 'Sans thème')}</span></span>
    <span class="price">${note(i) || priceCell(i)}</span></a></li>`).join('')}</ul>`;
const itemGrid = (items) => `<ul class="list grid">${items.map((i) => {
  const g = gainOf(i);
  return `<li><a href="#/item/${i.id}">${thumb(i)}${i.quantity > 1 ? `<span class="qty">×${i.quantity}</span>` : ''}
    <span class="name">${esc(i.name)}</span><span class="price">${priceCell(i)}</span>
    <span class="gain ${g ? tone(g.eur) : 'muted'}">${isGift(i) ? 'cadeau' : g ? `${signed(g.eur, eur0)}${g.pct == null ? '' : ` · ${pct(g.pct)}`}` : '&nbsp;'}</span></a></li>`;
}).join('')}</ul>`;
const seg = (id, options, current) => `<div class="seg" id="${id}">${options.map((o) => `<button type="button" aria-pressed="${o === current}">${o}</button>`).join('')}</div>`;
const onSeg = (id, fn) => $(id).addEventListener('click', (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
  fn(e.target.textContent);
});

// ---------------------------------------------------------------------------
// Accueil
// ---------------------------------------------------------------------------
const RANGES = { '30 j': [30, 1], '90 j': [90, 1], '1 an': [365, 7], '3 ans': [1095, 14] };
const MOVES = { '7 jours': 7, '30 jours': 30 };
const SPLITS = { 'Thème': (i) => i.theme || 'Sans thème', 'Disponibilité': (i) => i.retirement ?? 'Inconnue', 'Année de sortie': (i) => String(i.release_year ?? 'Inconnue') };
const pick = { range: '90 j', moves: '30 jours', split: 'Thème', open: { moves: false, top: false } };

function groupValues(items, keyOf) {
  const sums = new Map();
  for (const i of items) if (i.current) sums.set(keyOf(i), (sums.get(keyOf(i)) ?? 0) + valueOf(i));
  const all = [...sums].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  return all.length <= 8 ? all : [...all.slice(0, 7), { label: `Autres (${all.length - 7})`, value: all.slice(7).reduce((s, d) => s + d.value, 0), color: 'var(--cat-other)' }];
}

async function viewDashboard() {
  const all = await loadItems();
  const items = all.filter((i) => !isSold(i)), sold = all.filter(isSold);
  const sum = (list, f) => round2(list.reduce((s, i) => s + (f(i) ?? 0), 0));
  const units = items.reduce((s, i) => s + i.quantity, 0);
  const total = sum(items, valueOf);
  // Plus-value : seulement les sets dont on connaît à la fois le coût et la cote
  const known = items.filter((i) => gainOf(i)), gain = sum(known, (i) => gainOf(i).eur), cost = sum(known, costOf);
  const gifts = items.filter(isGift), missing = items.filter((i) => !i.current).length;
  const realized = sold.filter((i) => gainOf(i));
  // Classé sur la valeur d'un seul exemplaire : posséder un set en double ne le fait pas monter
  const top = items.filter((i) => i.current).sort((a, b) => b.current.value - a.current.value).slice(0, 5);

  return () => {
    if (!all.length) {
      app.innerHTML = '<section class="card stack"><h2>Ta collection est vide</h2><p>Importe ton fichier CSV : les données vont directement dans ta base Supabase privée.</p><a class="btn" href="#/donnees">Importer mon CSV</a></section>';
      return;
    }
    app.innerHTML = `
      <div class="muted small">Valeur estimée de la collection</div>
      <div class="hero">${eur(total)}</div>
      <div class="muted small">${plural(items.length, 'set')} · ${plural(units, 'exemplaire')}${missing ? ` · ${missing} sans cote` : ''}</div>
      <div class="tiles" style="margin-top:14px">
        <div class="tile"><div class="label">Payé</div><div class="val">${eur0(cost)}</div></div>
        <div class="tile"><div class="label">Plus-value</div><div class="val ${tone(gain)}">${signed(gain, eur0)}</div></div>
        <div class="tile"><div class="label">Dont cadeaux</div><div class="val">${eur0(sum(gifts, valueOf))}</div></div>
        ${sold.length ? `<div class="tile"><div class="label">Ventes nettes</div><div class="val">${eur0(sum(sold, proceedsOf))}</div></div><div class="tile"><div class="label">Gain réalisé</div><div class="val ${tone(sum(realized, (i) => gainOf(i).eur))}">${signed(sum(realized, (i) => gainOf(i).eur), eur0)}</div></div>` : ''}
      </div>
      <h2>Répartition de la valeur</h2>${seg('splits', Object.keys(SPLITS), pick.split)}<div class="card" id="donut"></div>
      <h2>Évolution de la valeur</h2>${seg('ranges', Object.keys(RANGES), pick.range)}
      <div class="card"><div class="chart" id="chart"><p class="muted small">Chargement…</p></div></div>
      <details class="card fold section" id="sec-moves"${pick.open.moves ? ' open' : ''}><summary><strong>Ce qui bouge</strong><span class="muted small" id="movesum"></span></summary>${seg('moves', Object.keys(MOVES), pick.moves)}<div id="movebody"><p class="muted small">Chargement…</p></div></details>
      <details class="card fold section" id="sec-top"${pick.open.top ? ' open' : ''}><summary><strong>Top 5</strong><span class="muted small">par exemplaire</span></summary>${itemList(top, (i) => eur(i.current.value))}</details>
      <p class="lastrun small" id="lastrun">Cotes : estimation Brickfact en euros pour les sets scellés, valeur saisie à la main pour les sets ouverts. Ce n'est pas un prix de vente garanti.</p>`;
    const drawDonut = () => donutChart($('donut'), groupValues(items, SPLITS[pick.split]));
    drawDonut();
    onSeg('splits', (v) => { pick.split = v; drawDonut(); });
    drawChart();
    onSeg('ranges', (v) => { pick.range = v; drawChart(); });
    drawMoves(items);
    onSeg('moves', (v) => { pick.moves = v; drawMoves(items); });
    // Rubriques repliées au départ ; l'état choisi est gardé tant que l'application reste ouverte
    for (const k of ['moves', 'top']) $(`sec-${k}`).addEventListener('toggle', (e) => { pick.open[k] = e.target.open; });
    showLastRun();
  };
}

async function drawChart() {
  const range = pick.range, [days, step] = RANGES[range], key = `lego-courbe-${range}`;
  let rows;
  try {
    rows = check(await sb.rpc('collection_history', { p_from: shiftDate(localDate(), -days), p_step: step }));
    try { localStorage.setItem(key, JSON.stringify(rows)); } catch { /* stockage plein */ }
  } catch (e) {
    try { rows = isNetErr(e) ? JSON.parse(localStorage.getItem(key)) : null; } catch { rows = null; }
    if (!rows) { if ($('chart')) $('chart').innerHTML = `<p class="muted small">Courbe indisponible : ${esc(e.message)}</p>`; return; }
  }
  if (!$('chart') || range !== pick.range) return;
  const pts = rows.map((r) => ({ d: r.d, v: Number(r.total) })), first = pts.findIndex((p) => p.v > 0);
  lineChart($('chart'), first < 0 ? [] : pts.slice(first), { label: 'Valeur totale' });
}

async function drawMoves(items) {
  const range = pick.moves;
  let html, summary = '';
  try {
    const moves = movesAt(items, await loadHistory(), localDate(), MOVES[range]).sort((a, b) => b.delta - a.delta);
    const note = (m) => `<span class="${tone(m.delta)}">${signed(m.delta)}</span><br><span class="sub">${pct(m.pct)}</span>`;
    const block = (title, list) => { const by = new Map(list.map((m) => [m.i.id, m])); return list.length ? `<details class="card fold" open><summary><strong>${title}</strong><span class="muted small">${list.length}</span></summary>${itemList(list.slice(0, 5).map((m) => m.i), (i) => note(by.get(i.id)))}</details>` : ''; };
    const up = moves.filter((m) => m.delta > 0), down = moves.filter((m) => m.delta < 0).reverse();
    const net = round2(moves.reduce((s, m) => s + m.delta, 0));
    if (moves.length) summary = `<span class="${tone(net)}">${signed(net, eur0)}</span> en ${range}`;
    html = moves.length ? `<p class="small muted">Effet des cotes : <strong class="${tone(net)}">${signed(net)}</strong>, achats et ventes exclus. Les 5 plus fortes de chaque sens.</p>${block('Hausses', up)}${block('Baisses', down)}` : '<p class="muted small">Pas encore assez d\'historique sur cette période.</p>';
  } catch (e) { html = `<p class="muted small">Variations indisponibles : ${esc(e.message)}</p>`; }
  if ($('movebody') && range === pick.moves) { $('movebody').innerHTML = html; $('movesum').innerHTML = summary; }
}

// Dernier relevé, d'après GitHub Actions ; le dépôt se déduit de l'adresse GitHub Pages
async function showLastRun() {
  const owner = location.hostname.match(/^([\w-]+)\.github\.io$/)?.[1], repo = location.pathname.split('/')[1];
  if (!owner || !repo) return;
  try {
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/prix.yml/runs?per_page=1&status=completed`);
    const run = (await res.json()).workflow_runs?.[0];
    if (!run || !$('lastrun')) return;
    const late = run.conclusion !== 'success' || Date.now() - Date.parse(run.updated_at) > 36 * 3600e3;
    $('lastrun').classList.toggle('late', late);
    $('lastrun').insertAdjacentHTML('afterbegin', `<strong>Dernier relevé : ${esc(new Date(run.updated_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))}${run.conclusion === 'success' ? '' : ', en échec'}</strong><br>`);
  } catch { /* information facultative */ }
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
const SORTS = {
  'Valeur': (a, b) => (valueOf(b) ?? -1) - (valueOf(a) ?? -1),
  'Plus-value (€)': (a, b) => (gainOf(b)?.eur ?? -Infinity) - (gainOf(a)?.eur ?? -Infinity),
  'Plus-value (%)': (a, b) => (gainOf(b)?.pct ?? -Infinity) - (gainOf(a)?.pct ?? -Infinity),
  'Achat récent': (a, b) => (b.purchase_date ?? '').localeCompare(a.purchase_date ?? ''),
  'Nom': (a, b) => a.name.localeCompare(b.name, 'fr'),
  'Numéro': (a, b) => Number(a.set_number) - Number(b.set_number),
};
const STATES = { 'En collection': (i) => !isSold(i), 'Cadeaux': (i) => !isSold(i) && isGift(i), 'En plusieurs exemplaires': (i) => !isSold(i) && i.quantity > 1, 'En moins-value': (i) => !isSold(i) && gainOf(i)?.eur < 0, 'Ouverts': (i) => !isSold(i) && !!i.opened, 'Sans cote': (i) => !isSold(i) && !i.current, 'Vendus': isSold };
const filters = { q: '', theme: '', state: 'En collection', sort: 'Valeur' };
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

async function viewCatalogue() {
  const all = await loadItems();
  const themes = [...new Set(all.map((i) => i.theme).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  if (filters.theme && !themes.includes(filters.theme)) filters.theme = '';
  return () => {
    const opts = (list, cur) => list.map((o) => `<option${o === cur ? ' selected' : ''}>${esc(o)}</option>`).join('');
    app.innerHTML = `<div class="filters">
        <input id="q" type="search" placeholder="Nom ou numéro" aria-label="Rechercher" value="${esc(filters.q)}">
        <select id="theme" aria-label="Thème"><option value="">Tous les thèmes</option>${opts(themes, filters.theme)}</select>
        <select id="state" aria-label="Filtre">${opts(Object.keys(STATES), filters.state)}</select>
        <select id="sort" aria-label="Tri">${opts(Object.keys(SORTS), filters.sort)}</select>
      </div><p class="muted small" id="count"></p><div id="results"></div>`;
    const draw = () => {
      const words = fold(filters.q).split(/\s+/).filter(Boolean);
      const list = all.filter((i) => STATES[filters.state](i) && (!filters.theme || i.theme === filters.theme) && words.every((w) => fold(`${i.set_number} ${i.name} ${i.theme}`).includes(w))).sort(SORTS[filters.sort]);
      $('count').textContent = `${plural(list.length, 'set')} · ${eur(list.reduce((s, i) => s + ((isSold(i) ? proceedsOf(i) : valueOf(i)) ?? 0), 0))}`;
      $('results').innerHTML = list.length ? itemGrid(list) : '<p class="muted">Aucun set ne correspond.</p>';
    };
    for (const k of ['q', 'theme', 'state', 'sort']) $(k).addEventListener('input', () => { filters[k] = $(k).value; draw(); });
    draw();
  };
}

// ---------------------------------------------------------------------------
// Fiche d'un set
// ---------------------------------------------------------------------------
async function viewItem(id) {
  const i = (await loadItems()).find((x) => x.id === id);
  if (!i) throw new Error('set introuvable');
  const g = gainOf(i), cost = costOf(i);
  return () => {
    const facts = [['Thème', i.theme], ['Pièces', i.pieces?.toLocaleString('fr-FR')], ['Sortie', i.release_year], ['Disponibilité', i.retirement], ['Prix conseillé', i.rrp == null ? null : eur(i.rrp)],
      ['Acheté le', i.purchase_date && frDate(i.purchase_date)], ['Frais d\'achat', Number(i.purchase_fees) ? eur(i.purchase_fees) : null], ['Vendu le', i.sold_date && frDate(i.sold_date)], ['Notes', i.notes]].filter(([, v]) => v != null && v !== '');
    app.innerHTML = `
      ${i.image_url ? `<img class="big hero" referrerpolicy="no-referrer" alt="" data-name="${esc(i.set_number)}" src="${esc(i.image_url)}">` : ''}
      <div class="itemhead"><h2>${esc(i.name)}</h2><div class="chips"><span class="chip">${esc(i.set_number)}</span><span class="chip">${i.opened ? 'Ouvert' : 'Neuf, scellé'}</span><span class="chip">×${i.quantity}</span>${isGift(i) ? '<span class="chip">Cadeau</span>' : ''}${isSold(i) ? '<span class="chip">Vendu</span>' : ''}</div></div>
      <div class="tiles quad" style="margin-top:14px">
        <div class="tile"><div class="label">${isSold(i) ? 'Vente nette' : 'Valeur'}</div><div class="val">${eur(isSold(i) ? proceedsOf(i) : valueOf(i))}</div><div class="sub">${isSold(i) ? `${eur(i.sold_price)} l'unité` : i.current ? `${eur(i.current.value)} l'unité` : 'sans cote'}</div></div>
        <div class="tile"><div class="label">Coût</div><div class="val">${eur(cost)}</div><div class="sub">${i.purchase_price == null ? 'non renseigné' : `${eur(i.purchase_price)} l'unité`}</div></div>
        <div class="tile"><div class="label">${isSold(i) ? 'Gain réalisé' : 'Plus-value'}</div><div class="val ${g ? tone(g.eur) : ''}">${g ? signed(g.eur) : '—'}</div><div class="sub">${g?.pct == null ? '&nbsp;' : pct(g.pct)}</div></div>
        <div class="tile"><div class="label">Source</div><div class="val">${i.current ? (i.current.source === 'manuel' ? 'Manuelle' : 'Brickfact') : '—'}</div><div class="sub">${i.current ? `inchangée depuis le ${frDate(i.current.date)}` : '&nbsp;'}</div></div>
      </div>
      <h2>Historique de la cote (à l'unité)</h2><div class="card"><div class="chart" id="hist"><p class="muted small">Chargement…</p></div></div>
      <h2>Détails</h2><dl class="facts card">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      <details class="card fold" style="margin-top:16px"><summary><strong>Saisir une valeur à la main</strong></summary>
        <form id="manual" class="stack"><p class="muted small">${i.opened ? 'Set ouvert : Brickfact ne cote que le scellé, donc seule la valeur que tu saisis ici compte. Pense à la mettre à jour.' : 'Elle l\'emporte sur la cote Brickfact du même jour, puis la prochaine cote qui change reprend la main.'}</p>
          <div class="row2"><div><label for="mvalue">Valeur unitaire (€)</label><input id="mvalue" name="value" inputmode="decimal" required></div><div><label for="mdate">Date</label><input id="mdate" type="date" max="${localDate()}" value="${localDate()}" required></div></div>
          <button class="primary">Enregistrer</button></form></details>
      ${isSold(i) ? '' : `<details class="card fold"><summary><strong>Marquer comme vendu</strong></summary>
        <form id="sell" class="stack"><div class="row2"><div><label for="sqty">Quantité</label><input id="sqty" type="number" min="1" max="${i.quantity}" value="${i.quantity}" required></div><div><label for="sdate">Date</label><input id="sdate" type="date" value="${localDate()}" required></div></div>
          <div class="row2"><div><label for="sprice">Prix unitaire (€)</label><input id="sprice" name="price" inputmode="decimal" required></div><div><label for="sfees">Frais totaux (€)</label><input id="sfees" name="fees" inputmode="decimal"></div></div>
          <button class="primary">Enregistrer la vente</button></form></details>`}
      <div class="actions">${isSold(i) ? '<button class="secondary" id="unsell">Annuler la vente</button>' : ''}<a class="btn" href="#/modifier/${i.id}">Modifier</a><button class="danger" id="delete">Supprimer</button></div>`;
    loadHistory().then((h) => {
      const by = new Map();
      for (const r of h.filter((r) => r.item_id === i.id && applies(i, r)).sort((a, b) => a.date.localeCompare(b.date) || (a.source === 'manuel') - (b.source === 'manuel'))) by.set(r.date, { d: r.date, v: Number(r.value) });
      const pts = [...by.values()], end = i.sold_date ?? localDate();
      if (pts.length && pts.at(-1).d < end) pts.push({ d: end, v: pts.at(-1).v });
      if ($('hist')) lineChart($('hist'), pts, { label: 'Cote', step: true });
    }).catch((e) => { if ($('hist')) $('hist').innerHTML = `<p class="muted small">Historique indisponible : ${esc(e.message)}</p>`; });
    const submit = (form, fn) => $(form)?.addEventListener('submit', (e) => { e.preventDefault(); busy(e.submitter ?? e.target.querySelector('button'), fn); });
    submit('manual', async () => {
      const value = amount('mvalue', 'valeur');
      check(await sb.from('price_history').upsert({ item_id: i.id, date: $('mdate').value, value, source: 'manuel' }, { onConflict: 'item_id,date,source' }));
      invalidate(); toast('Valeur enregistrée.'); route();
    });
    submit('sell', async () => { await sell(i, { quantity: Number($('sqty').value), date: $('sdate').value, price: amount('sprice', 'prix'), fees: amount('sfees', 'frais', true) }); invalidate(); toast('Vente enregistrée.'); go('#/catalogue'); });
    $('unsell')?.addEventListener('click', (e) => busy(e.target, async () => { check(await sb.from('items').update({ sold_date: null, sold_price: null, sold_fees: null }).eq('id', i.id)); invalidate(); route(); }));
    $('delete').addEventListener('click', (e) => { if (confirm(`Supprimer « ${i.name} » et son historique ? C'est définitif.`)) busy(e.target, async () => { check(await sb.from('items').delete().eq('id', i.id)); invalidate(); go('#/catalogue'); }); });
  };
}
function amount(id, label, optional = false) {
  const n = num($(id).value);
  if (n == null && optional) return null;
  if (!(n >= 0 && n < 1e8)) throw new Error(`${label} illisible`);
  return round2(n);
}

// Vente partielle : une ligne « vendue » est créée avec son historique et sa part des frais, puis la ligne d'origine diminue.
async function sell(i, { quantity, date, price, fees }) {
  if (!(quantity >= 1 && quantity <= i.quantity)) throw new Error('quantité illisible');
  if (i.purchase_date && date < i.purchase_date) throw new Error('la vente est antérieure à l\'achat');
  const sale = { sold_date: date, sold_price: price, sold_fees: fees };
  if (quantity === i.quantity) return check(await sb.from('items').update(sale).eq('id', i.id));
  const { current, id, user_id, created_at, updated_at, ...rest } = i;
  const history = (await loadHistory()).filter((h) => h.item_id === i.id);
  const share = i.purchase_fees == null ? null : round2((i.purchase_fees * quantity) / i.quantity);
  const copy = { ...rest, ...sale, id: crypto.randomUUID(), quantity, purchase_fees: share };
  check(await sb.from('items').insert(copy));
  try {
    if (history.length) check(await sb.from('price_history').insert(history.map((h) => ({ ...h, item_id: copy.id }))));
    check(await sb.from('items').update({ quantity: i.quantity - quantity, purchase_fees: share == null ? null : round2(i.purchase_fees - share) }).eq('id', i.id));
  } catch (e) { await sb.from('items').delete().eq('id', copy.id); throw e; }
}

// ---------------------------------------------------------------------------
// Ajout et modification
// ---------------------------------------------------------------------------
async function viewForm(id) {
  const all = await loadItems();
  const i = id ? all.find((x) => x.id === id) : null;
  if (id && !i) throw new Error('set introuvable');
  const themes = [...new Set(all.map((x) => x.theme).filter(Boolean))].sort();
  // Colonne absente tant que schema.sql n'a pas été relancé
  const canOpen = !all.length || 'opened' in all[0];
  return () => {
    const field = (name, label, attrs = '', value = i?.[name]) => `<div><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" value="${esc(value ?? '')}" ${attrs}></div>`;
    app.innerHTML = `<form id="form" class="card stack"><h2>${i ? 'Modifier le set' : 'Ajouter un set'}</h2>
      ${field('set_number', 'Numéro du set', 'inputmode="numeric" pattern="[0-9]{3,9}" title="3 à 9 chiffres" required')}
      ${field('name', 'Nom', 'required maxlength="200"')}
      ${field('theme', 'Thème', 'list="themes"')}<datalist id="themes">${themes.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
      <div class="row2">${field('quantity', 'Quantité', 'type="number" min="1" required', i?.quantity ?? 1)}${field('purchase_date', 'Date d\'achat', 'type="date"')}</div>
      <div class="row2">${field('purchase_price', 'Prix payé à l\'unité (€), 0 = cadeau', 'inputmode="decimal"')}${field('purchase_fees', 'Frais totaux (€)', 'inputmode="decimal"')}</div>
      ${canOpen ? `<label class="check"><input type="checkbox" id="f-opened"${i?.opened ? ' checked' : ''}><span>Set ouvert (non scellé) : pas de cote automatique, valeur à saisir à la main</span></label>` : ''}
      ${field('notes', 'Notes')}
      ${i ? '' : `${field('value', 'Valeur actuelle à l\'unité (€), facultatif', 'inputmode="decimal"')}<p class="muted small">La cote et l'image arrivent au prochain relevé.</p>`}
      <button class="primary">Enregistrer</button></form>`;
    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.target.querySelector('button.primary'), async () => {
        const text = (k) => $(`f-${k}`).value.trim() || null;
        const row = { set_number: text('set_number'), name: text('name'), theme: text('theme'), quantity: Number(text('quantity')), purchase_date: text('purchase_date'), purchase_price: amount('f-purchase_price', 'prix', true), purchase_fees: amount('f-purchase_fees', 'frais', true), notes: text('notes'), ...(canOpen ? { opened: $('f-opened').checked } : {}) };
        const value = i ? null : amount('f-value', 'valeur', true);
        let target = i?.id;
        if (i) {
          // Autre numéro : la fiche et les cotes de l'ancien set ne valent plus rien
          const other = row.set_number !== i.set_number;
          if (other && !confirm('Le numéro change : l\'historique des cotes de l\'ancien set sera effacé. Continuer ?')) return;
          if (other) { check(await sb.from('price_history').delete().eq('item_id', i.id)); Object.assign(row, { pieces: null, release_year: null, retirement: null, rrp: null, image_url: null, details_at: null }); }
          check(await sb.from('items').update(row).eq('id', i.id));
        } else {
          target = crypto.randomUUID();
          check(await sb.from('items').insert({ id: target, ...row }));
          if (value != null) check(await sb.from('price_history').insert({ item_id: target, date: localDate(), value, source: 'manuel' }));
        }
        invalidate(); toast('Enregistré.'); go(`#/item/${target}`);
      });
    });
  };
}

// ---------------------------------------------------------------------------
// Données : import, export, restauration
// ---------------------------------------------------------------------------
function download(name, content, type) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([content], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function insertAll(table, rows, options, log) {
  for (let k = 0; k < rows.length; k += 200) {
    check(await sb.from(table).upsert(rows.slice(k, k + 200), options));
    log(`${table === 'items' ? 'Sets' : 'Cotes'} : ${Math.min(k + 200, rows.length)}/${rows.length}`);
  }
}

async function viewData() {
  const items = await loadItems();
  return () => {
    app.innerHTML = `
      <section class="card stack"><h2>Importer un CSV</h2><p class="muted small">Le fichier est lu dans ton navigateur et va directement dans ta base privée. Un achat déjà présent (même set, même date, même prix) est ignoré.</p>
        <input type="file" id="csv" accept=".csv,text/csv" aria-label="Fichier CSV"><div id="preview"></div></section>
      <section class="card stack" style="margin-top:14px"><h2>Exporter</h2><a class="btn" href="#/assurance">Inventaire pour l'assurance (PDF)</a><button class="secondary" id="xcsv">Exporter en CSV</button><button class="secondary" id="xjson">Sauvegarde complète (JSON)</button><p class="muted small">Ces fichiers contiennent tes prix d'achat : ne les mets pas dans le dépôt GitHub.</p></section>
      <section class="card stack" style="margin-top:14px"><h2>Restaurer une sauvegarde</h2><p class="muted small">Fichier .json, .pkbk ou .zip téléchargé depuis GitHub. Rien n'est écrasé : seul ce qui manque est ajouté.</p>
        <form id="restore" class="stack"><input type="file" id="bfile" accept=".json,.pkbk,.zip" aria-label="Sauvegarde" required><div><label for="bpw">Mot de passe (fichier chiffré)</label><input id="bpw" type="password" autocomplete="off"></div><button class="secondary">Restaurer</button></form><pre class="log muted" id="blog"></pre></section>
      <p class="muted small center">Version ${APP_VERSION} · ${plural(items.length, 'ligne')}<br>LEGO® est une marque du groupe LEGO, qui n'est pas lié à cette application.</p>`;
    $('csv').addEventListener('change', async () => {
      const file = $('csv').files[0];
      if (!file) return;
      const errors = [], rows = [], seen = new Set((await loadItems()).map(sameKey));
      let dup = 0;
      for (const r of parseCSV(await file.text())) {
        try { const x = readRow(r), k = sameKey(x.item); if (seen.has(k)) dup++; else { seen.add(k); rows.push(x); } } catch (e) { errors.push(e.message); }
      }
      const total = (f) => eur(rows.reduce((s, x) => s + x.item.quantity * (f(x) ?? 0), 0));
      $('preview').innerHTML = `<p><strong>${plural(rows.length, 'set')}</strong> à importer, ${plural(rows.reduce((s, x) => s + x.item.quantity, 0), 'exemplaire')}<br>Payé : ${total((x) => x.item.purchase_price)} · Valeur : ${total((x) => x.price?.value)}${dup ? `<br>${dup} déjà présent${dup > 1 ? 's' : ''}, ignoré${dup > 1 ? 's' : ''}` : ''}</p>
        ${errors.length ? `<div class="notice">${plural(errors.length, 'ligne')} en erreur, non importée${errors.length > 1 ? 's' : ''} :<br>${errors.slice(0, 10).map(esc).join('<br>')}</div>` : ''}
        ${rows.length ? '<button class="primary" id="doimport" style="margin-top:10px">Importer</button>' : ''}<pre class="log muted" id="ilog"></pre>`;
      $('doimport')?.addEventListener('click', (e) => busy(e.target, async () => {
        const log = (m) => { if ($('ilog')) $('ilog').textContent = m; };
        // Mêmes colonnes sur toutes les lignes d'un envoi ; « opened » seulement si le fichier contient un set ouvert
        const anyOpened = rows.some((x) => x.item.opened);
        for (const x of rows) { x.item.id ??= crypto.randomUUID(); if (anyOpened) x.item.opened ??= false; }
        // Relançable après une coupure : mêmes identifiants, rien n'est créé deux fois
        await insertAll('items', rows.map((x) => x.item), { onConflict: 'id', ignoreDuplicates: true }, log);
        await insertAll('price_history', rows.filter((x) => x.price).map((x) => ({ item_id: x.item.id, date: x.price.date ?? localDate(), value: x.price.value, source: x.price.source })), { onConflict: 'item_id,date,source', ignoreDuplicates: true }, log);
        invalidate(); toast(`${plural(rows.length, 'set')} importé${rows.length > 1 ? 's' : ''}.`); go('#/');
      }));
    });
    $('xcsv').addEventListener('click', () => download(`collection-lego-${localDate()}.csv`, toCSV(items), 'text/csv;charset=utf-8'));
    $('xjson').addEventListener('click', (e) => busy(e.target, async () => {
      const history = await selectAll(() => sb.from('price_history').select('*').order('id'));
      download(`collection-lego-${localDate()}.json`, JSON.stringify({ app: 'collection-lego', exported_at: new Date().toISOString(), items: items.map(({ current, ...i }) => i), history }), 'application/json');
    }));
    $('restore').addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.target.querySelector('button'), async () => {
        const log = (m) => { if ($('blog')) $('blog').textContent = m; };
        const b = await readBackup($('bfile').files[0], $('bpw').value);
        // user_id retiré : tout revient au compte connecté
        await insertAll('items', b.items.map(({ user_id, current, ...r }) => r), { onConflict: 'id', ignoreDuplicates: true }, log);
        await insertAll('price_history', b.history.map(({ id, user_id, ...r }) => r), { onConflict: 'item_id,date,source', ignoreDuplicates: true }, log);
        invalidate(); toast('Sauvegarde restaurée.'); go('#/');
      });
    });
  };
}

// ---------------------------------------------------------------------------
// Inventaire pour l'assurance : page imprimable (Imprimer → Enregistrer en PDF), sets non vendus,
// classés par thème puis par valeur. Montants toujours affichés, même en mode discret.
// ---------------------------------------------------------------------------
async function viewInsurance() {
  const items = (await loadItems()).filter((i) => !isSold(i));
  return () => {
    const withImages = localStorage.getItem('lego-assur-img') !== '0', owner = localStorage.getItem('lego-assur-titulaire') ?? '';
    const price = (n) => (n == null ? '—' : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }));
    const sum = (list, f) => round2(list.reduce((t, i) => t + (f(i) ?? 0), 0)), units = (list) => sum(list, (i) => i.quantity);
    const unvalued = items.filter((i) => !i.current), unknown = items.filter((i) => costOf(i) == null), opened = items.filter((i) => i.opened);
    const lastDate = items.map((i) => i.current?.date ?? '').sort().at(-1);
    const themes = [...items.reduce((m, i) => { const k = i.theme || 'Sans thème'; return m.set(k, [...(m.get(k) ?? []), i]); }, new Map())].sort((a, b) => sum(b[1], valueOf) - sum(a[1], valueOf));
    const detail = (i) => [`n° ${i.set_number}`, i.opened ? 'ouvert' : 'neuf, scellé', i.pieces ? `${i.pieces.toLocaleString('fr-FR')} pièces` : '', i.release_year ? `sorti en ${i.release_year}` : ''].filter(Boolean).join(' · ');
    const bought = (i) => [i.purchase_date && frDate(i.purchase_date), isGift(i) ? 'cadeau' : i.purchase_price != null && `${price(i.purchase_price)} l'unité`].filter(Boolean).join('<br>') || '—';
    app.innerHTML = `
      <div class="noprint stack">
        <p><a href="#/donnees">← Données</a></p>
        <p class="small muted">Touche le bouton, puis choisis « Enregistrer au format PDF » comme imprimante. Les montants s'affichent même en mode discret.</p>
        <div><label for="as-owner">Titulaire (imprimé en tête, gardé sur cet appareil seulement)</label><input id="as-owner" value="${esc(owner)}" placeholder="Prénom Nom" autocomplete="name"></div>
        <label class="check"><input type="checkbox" id="as-img"${withImages ? ' checked' : ''}><span>Avec les images</span></label>
        <button class="primary" id="as-print">Imprimer / Enregistrer en PDF</button>
      </div>
      <article class="assurdoc">
        <h1>Inventaire de collection LEGO</h1>
        <p>Établi le ${frDate(localDate())}<span id="as-name"></span></p>
        <table class="assur sum"><tbody>
          <tr><td>Exemplaires</td><td class="num">${units(items)} (${plural(items.length, 'ligne')})</td></tr>
          <tr><td>Valeur estimée totale</td><td class="num"><strong>${price(sum(items, valueOf))}</strong></td></tr>
          <tr><td>Coût d'achat connu, frais compris</td><td class="num">${price(sum(items, costOf))}</td></tr>
          ${opened.length ? `<tr><td>Dont exemplaires ouverts</td><td class="num">${units(opened)}</td></tr>` : ''}
          ${unknown.length ? `<tr><td>Exemplaires sans prix d'achat connu</td><td class="num">${units(unknown)}</td></tr>` : ''}
          ${unvalued.length ? `<tr><td>Exemplaires sans valeur estimée (comptés 0 €)</td><td class="num">${units(unvalued)}</td></tr>` : ''}
        </tbody></table>
        ${themes.map(([theme, list]) => `<h2>${esc(theme)} : ${plural(units(list), 'exemplaire')}, ${price(sum(list, valueOf))}</h2>
        <table class="assur"><thead><tr>${withImages ? '<th></th>' : ''}<th>Désignation</th><th class="num">Qté</th><th>Achat</th><th class="num">Valeur unitaire</th><th class="num">Valeur totale</th></tr></thead>
        <tbody>${list.sort((a, b) => (valueOf(b) ?? -1) - (valueOf(a) ?? -1)).map((i) => `<tr>
          ${withImages ? `<td>${i.image_url ? `<img referrerpolicy="no-referrer" alt="" src="${esc(i.image_url)}">` : ''}</td>` : ''}
          <td><strong>${esc(i.name)}</strong><br><span class="small">${esc(detail(i))}</span></td><td class="num">${i.quantity}</td><td class="small">${bought(i)}</td>
          <td class="num">${price(i.current?.value)}</td><td class="num"><strong>${price(valueOf(i))}</strong></td></tr>`).join('')}</tbody></table>`).join('')}
        <p class="small">Valeurs estimées${lastDate ? `, dernière cote du ${frDate(lastDate)}` : ''} : estimation de marché Brickfact pour les sets neufs et scellés, valeur saisie à la main pour les sets ouverts. Ce sont des estimations, pas une expertise.</p>
      </article>`;
    const showOwner = () => { const v = $('as-owner').value.trim(); $('as-name').textContent = v ? ` · Titulaire : ${v}` : ''; localStorage.setItem('lego-assur-titulaire', v); };
    showOwner();
    $('as-owner').addEventListener('input', showOwner);
    $('as-img').addEventListener('change', (e) => { localStorage.setItem('lego-assur-img', e.target.checked ? '1' : '0'); route(); });
    $('as-print').addEventListener('click', async (e) => {
      const button = e.target, label = button.textContent, title = document.title;
      button.disabled = true;
      button.textContent = 'Chargement des images…';
      // Images chargées avant l'impression, sinon elles manqueraient dans le PDF ; 15 s au plus
      const images = [...app.querySelectorAll('.assurdoc img')].map((img) => img.decode().catch(() => img.remove()));
      await Promise.race([Promise.all(images), new Promise((done) => setTimeout(done, 15000))]);
      button.disabled = false;
      button.textContent = label;
      // Le titre de la page devient le nom proposé pour le PDF
      document.title = `inventaire-lego-${localDate()}`;
      window.print();
      document.title = title;
    });
  };
}

const inflate = async (bytes, format) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format))).arrayBuffer());
async function unzipFirst(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let end = buf.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('fichier zip illisible');
  const cd = dv.getUint32(end + 16, true), method = dv.getUint16(cd + 10, true), size = dv.getUint32(cd + 20, true), at = dv.getUint32(cd + 42, true);
  const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true), raw = buf.slice(start, start + size);
  if (method === 0) return raw;
  if (method === 8) return inflate(raw, 'deflate-raw');
  throw new Error('compression zip non gérée');
}
async function readBackup(file, password) {
  let buf = new Uint8Array(await file.arrayBuffer());
  const text = (b) => new TextDecoder().decode(b);
  if (text(buf.slice(0, 2)) === 'PK' && buf[2] === 3) buf = await unzipFirst(buf);
  if (text(buf.slice(0, 5)) === 'PKBK1') {
    if (!password) throw new Error('fichier chiffré : saisis le mot de passe de la sauvegarde');
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: buf.slice(5, 21), iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    let plain;
    try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(21, 33) }, key, buf.slice(33)); } catch { throw new Error('mot de passe incorrect, ou fichier abîmé'); }
    buf = await inflate(plain, 'gzip');
  }
  let json;
  try { json = JSON.parse(text(buf)); } catch { json = null; }
  // Une sauvegarde Pokémon a le même format : la refuser
  if (json?.app !== 'collection-lego' || !Array.isArray(json.items) || !Array.isArray(json.history)) throw new Error('ce fichier n\'est pas une sauvegarde de la collection LEGO');
  return json;
}

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------
const discretBtn = $('discret');
function applyDiscret(on) {
  document.documentElement.classList.toggle('discret', on);
  discretBtn.setAttribute('aria-pressed', on);
  discretBtn.title = on ? 'Afficher les montants' : 'Masquer les montants';
  discretBtn.setAttribute('aria-label', discretBtn.title);
}
applyDiscret(localStorage.getItem('lego-discret') === '1');
discretBtn.addEventListener('click', () => { const on = !isDiscret(); localStorage.setItem('lego-discret', on ? '1' : '0'); applyDiscret(on); route(); });
$('logout').addEventListener('click', async () => {
  Object.keys(localStorage).filter((k) => k === SNAPSHOT || k.startsWith('lego-courbe-')).forEach((k) => localStorage.removeItem(k));
  // Cette application seulement, sur cet appareil
  await sb.auth.signOut({ scope: 'local' });
});
sb.auth.onAuthStateChange((event, session) => {
  const before = user?.id;
  user = session?.user ?? null;
  // Sans réseau, la session peut ne pas se rafraîchir : lecture de la dernière copie
  if (!user && event !== 'SIGNED_OUT' && !navigator.onLine) { const s = readSnapshot(); if (s?.user) user = { id: s.user }; }
  if (before === user?.id && event !== 'INITIAL_SESSION') return;
  invalidate();
  for (const id of ['nav', 'logout', 'discret']) $(id).hidden = !user;
  // Hors du rappel : appeler Supabase depuis onAuthStateChange peut bloquer la session
  setTimeout(route, 0);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
