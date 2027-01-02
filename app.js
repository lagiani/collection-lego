import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { lineChart, donutChart } from './chart.js';
import { round2, shiftDate, movesAt, costOf, proceedsOf, isSold, isGift, applies, ALERT, isAlert, OPP, opportunity, shopOf, retiresSoon, RETIRE_MONTHS } from './prix.js';
import { CSV_COLUMNS, parseCSV, decodeText, readRow, sameKey, toCSV, templateCSV, missingCSV, readPurchases, num } from './csv.js';

// À changer avec CACHE dans sw.js à chaque mise à jour
const APP_VERSION = 19;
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
// Lien d'e-mail périmé ou déjà utilisé : Supabase renvoie l'erreur dans l'adresse
const linkError = new URLSearchParams(location.hash.slice(1)).get('error_code');
if (linkError) history.replaceState(null, '', location.pathname);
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
let cache = null, wishCache = null, dealCache = null, generation = 0, offline = false;
const invalidate = () => { cache = null; wishCache = null; dealCache = null; historyCache = null; generation++; };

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
// Souhaits ; null tant que la table n'existe pas (schema.sql à relancer)
const loadWishes = () => wishCache ??= selectAll(() => sb.from('wishlist').select('*').order('created_at', { ascending: false }).order('id'))
  .catch((e) => { wishCache = null; if (['PGRST205', '42P01'].includes(e.code)) return null; throw e; });
// Décotes des thèmes surveillés : seulement celles du dernier relevé. Facultatif : une erreur ne bloque pas la page
const loadDeals = () => dealCache ??= selectAll(() => sb.from('deals').select('*').order('set_number'))
  .then((rows) => { const last = rows.reduce((m, r) => (r.seen_at > m ? r.seen_at : m), ''); return rows.filter((r) => r.seen_at === last); })
  .catch((e) => { dealCache = null; return ['PGRST205', '42P01'].includes(e.code) ? null : []; });
const wishName = (w) => w.name || `Set ${w.set_number}`;
const wishHit = (w) => w.target_price != null && shopOf(w) != null && shopOf(w) <= Number(w.target_price);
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
  document.querySelectorAll('nav.bottom a').forEach((a) => a.classList.toggle('active', a.dataset.route === (['item', 'modifier'].includes(name) ? 'catalogue' : ['assurance', 'motdepasse'].includes(name) ? 'donnees' : ['souhaits', 'opportunites', 'acompleter'].includes(name) ? '' : name)));
  const seq = ++routeSeq;
  const view = { '': viewDashboard, catalogue: viewCatalogue, item: viewItem, ajouter: viewForm, modifier: viewForm, donnees: viewData, assurance: viewInsurance, souhaits: viewWishes, opportunites: viewOpportunities, acompleter: viewTodo, motdepasse: viewPassword, recherche: viewSearch }[name] ?? viewDashboard;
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
      <button class="link" type="button" id="forgot">Mot de passe oublié ?</button>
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
  $('forgot').addEventListener('click', async (e) => {
    if (!$('email').reportValidity()) return;
    e.target.disabled = true;
    const { error } = await sb.auth.resetPasswordForEmail($('email').value.trim(), { redirectTo: location.origin + location.pathname });
    e.target.disabled = false;
    if (error) return toast(error.status === 429 ? 'Trop de demandes : réessaie dans une heure.' : `Envoi impossible : ${error.message}`, 8000);
    toast('Si un compte existe à cette adresse, un e-mail vient de partir. Ouvre son lien pour choisir un nouveau mot de passe.', 10000);
  });
  $('signup').addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    const { data, error } = await sb.auth.signUp({ ...creds(), options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) return toast(`Création impossible : ${error.message}`, 6000);
    if (!data.session) toast('Compte créé. Valide l\'e-mail reçu, puis connecte-toi.', 8000);
  });
}

// Nouveau mot de passe : depuis le lien « mot de passe oublié », ou depuis l'onglet Données
async function viewPassword() {
  return () => {
    app.innerHTML = `<form id="newpw" class="card stack"><h2>Nouveau mot de passe</h2>
      <div><label for="pw1">Nouveau mot de passe (8 caractères au moins)</label><input id="pw1" type="password" autocomplete="new-password" minlength="8" required></div>
      <div><label for="pw2">Confirme-le</label><input id="pw2" type="password" autocomplete="new-password" minlength="8" required></div>
      <button class="primary">Enregistrer</button></form>`;
    $('newpw').addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.target.querySelector('button'), async () => {
        if ($('pw1').value !== $('pw2').value) throw new Error('les deux mots de passe sont différents');
        check(await sb.auth.updateUser({ password: $('pw1').value }));
        toast('Mot de passe changé.'); go('#/');
      });
    });
  };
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
const pick = { range: '90 j', moves: '30 jours', split: 'Thème', tile: null };

function groupValues(items, keyOf) {
  const sums = new Map();
  for (const i of items) if (i.current) sums.set(keyOf(i), (sums.get(keyOf(i)) ?? 0) + valueOf(i));
  const all = [...sums].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  return all.length <= 8 ? all : [...all.slice(0, 7), { label: `Autres (${all.length - 7})`, value: all.slice(7).reduce((s, d) => s + d.value, 0), color: 'var(--cat-other)' }];
}

async function viewDashboard() {
  const [all, wishes, deals] = await Promise.all([loadItems(), loadWishes().catch(() => undefined), loadDeals()]);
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
    const themes = [...items.reduce((m, i) => (i.current ? m.set(i.theme || 'Sans thème', round2((m.get(i.theme || 'Sans thème') ?? 0) + valueOf(i))) : m), new Map())].sort((a, b) => b[1] - a[1]);
    moveLists = {
      top: `<p class="muted small">Classés par valeur d'un exemplaire.</p>${itemList(top, (i) => eur(i.current.value))}`,
      themes: `<ul class="list">${themes.slice(0, 10).map(([t, v]) => { const n = items.filter((i) => (i.theme || 'Sans thème') === t).length; return `<li><a class="themerow" href="#/catalogue" data-theme="${esc(t)}"><span><span class="name">${esc(t)}</span><br><span class="sub">${plural(n, 'set')}</span></span><span class="price">${eur(v)}<br><span class="sub">${total ? Math.round((v / total) * 100) : 0} %</span></span></a></li>`; }).join('')}</ul>`,
    };
    const hits = (wishes ?? []).filter(wishHit).length, opps = Object.values(findOpportunities(items, wishes ?? [], deals ?? [])).flat(), nOpp = opps.length;
    const todo = items.filter((i) => missingOf(i).length).length, priced = [...items, ...(wishes ?? []), ...(deals ?? [])].some((x) => shopOf(x) != null);
    app.innerHTML = `
      <div class="muted small">Valeur estimée de la collection</div>
      <div class="hero">${eur(total)}</div>
      <div class="muted small">${plural(items.length, 'set')} · ${plural(units, 'exemplaire')}${missing ? ` · ${missing} sans cote` : ''}</div>
      <div class="tiles" style="margin-top:14px">
        <div class="tile"><div class="label">Payé</div><div class="val">${eur0(cost)}</div></div>
        <div class="tile"><div class="label">Plus-value</div><div class="val ${tone(gain)}">${signed(gain, eur0)}</div></div>
        <a class="tile" href="#/catalogue" id="gifttile"><div class="label">Dont cadeaux ›</div><div class="val">${eur0(sum(gifts, valueOf))}</div></a>
        ${sold.length ? `<div class="tile"><div class="label">Ventes nettes</div><div class="val">${eur0(sum(sold, proceedsOf))}</div></div><div class="tile"><div class="label">Gain réalisé</div><div class="val ${tone(sum(realized, (i) => gainOf(i).eur))}">${signed(sum(realized, (i) => gainOf(i).eur), eur0)}</div></div>` : ''}
      </div>
      <div class="tiles mini" style="margin-top:8px">
        <a class="tile" href="#/souhaits"><div class="label">Souhaits ›</div><div class="val">${wishes ? wishes.length : '—'}</div><div class="sub">${wishes === null ? 'base à mettre à jour' : !wishes ? 'indisponible' : !wishes.length ? 'liste vide' : hits ? `<strong class="up">${hits} à ta cible</strong>` : 'aucun à ta cible'}</div></a>
        <a class="tile" href="#/opportunites"><div class="label">Opportunités ›</div><div class="val">${priced ? nOpp : '—'}</div><div class="sub">${!priced ? 'au prochain relevé' : nOpp ? `jusqu'à −${Math.round(Math.max(...opps.map((r) => r.o.drop)) * 100)} %` : 'aucune décote'}</div></a>
        <a class="tile" href="#/acompleter"><div class="label">À compléter ›</div><div class="val">${todo}</div><div class="sub">${todo ? `set${todo > 1 ? 's' : ''}` : 'tout est renseigné'}</div></a>
        <button class="tile" type="button" id="vartile" aria-expanded="false" aria-controls="alerts"><div class="label">Variations ›</div><div class="val">…</div><div class="sub">&gt; ${ALERT.pct} % en ${ALERT.days} j</div></button>
        <button class="tile" type="button" id="trendtile"><div class="label">Marché 30 j ›</div><div class="val">…</div><div class="sub">&nbsp;</div></button>
      </div><div id="alerts" hidden></div>
      <h2>Répartition de la valeur</h2>${seg('splits', Object.keys(SPLITS), pick.split)}<div class="card" id="donut"></div>
      <h2>Évolution de la valeur</h2>${seg('ranges', Object.keys(RANGES), pick.range)}
      <div class="card"><div class="chart" id="chart"><p class="muted small">Chargement…</p></div></div>
      <h2 id="moves-title">Ce qui bouge</h2>${seg('moves', Object.keys(MOVES), pick.moves)}<p class="small" id="movesum"><span class="muted">Chargement…</span></p>
      <div class="tiles opptiles" id="movetiles">${[['up', 'Hausses', '…', 'up'], ['down', 'Baisses', '…', 'down'], ['top', 'Top 5 sets', `sur ${items.filter((i) => i.current).length}`, ''], ['themes', `Top ${Math.min(10, themes.length)} thèmes`, `sur ${themes.length}`, '']]
    .map(([k, label, val, cls]) => `<button class="tile" type="button" data-tile="${k}" aria-pressed="false" aria-controls="movebody"><div class="label">${label}</div><div class="val ${cls}">${val}</div></button>`).join('')}</div>
      <div id="movebody"></div>
      <details class="howto small muted"><summary>ⓘ D'où viennent les valeurs ?</summary><p>Sets scellés : estimation de marché Brickfact en euros, à l'unité, relevée chaque matin. Sets ouverts : valeur que tu saisis à la main, car Brickfact ne cote que le scellé. Ce sont des estimations, pas des prix de vente garantis ; frais de vente et port ne sont pas déduits.</p></details>
      <p class="lastrun small" id="lastrun">Dernier relevé des prix : …</p>`;
    drawSignals(items, total);
    const drawDonut = () => donutChart($('donut'), groupValues(items, SPLITS[pick.split]));
    drawDonut();
    onSeg('splits', (v) => { pick.split = v; drawDonut(); });
    drawChart();
    onSeg('ranges', (v) => { pick.range = v; drawChart(); });
    drawMoves(items);
    onSeg('moves', (v) => { pick.moves = v; drawMoves(items); });
    $('gifttile').addEventListener('click', () => Object.assign(filters, { q: '', theme: '', state: 'Cadeaux', sort: 'Valeur' }));
    $('vartile').addEventListener('click', () => { const open = $('alerts').hidden; $('alerts').hidden = !open; $('vartile').setAttribute('aria-expanded', open); });
    $('trendtile').addEventListener('click', () => {
      pick.moves = '30 jours';
      $('moves').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.textContent === pick.moves));
      pick.tile = $('trendtile').querySelector('.val').classList.contains('down') ? 'down' : 'up';
      drawMoves(items);
      $('moves-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    // Une tuile touchée ouvre sa liste, une seconde fois la referme ; le choix est gardé tant que l'application reste ouverte
    $('movetiles').addEventListener('click', (e) => { const t = e.target.closest('[data-tile]'); if (t) { pick.tile = pick.tile === t.dataset.tile ? null : t.dataset.tile; showMoveList(); } });
    $('movebody').addEventListener('click', (e) => { const a = e.target.closest('[data-theme]'); if (a) Object.assign(filters, { q: '', theme: a.dataset.theme, state: 'En collection' }); });
    showLastRun(items);
  };
}

// Recherche (loupe de l'en-tête) : collection, ventes et souhaits ; un numéro inconnu peut être ajouté directement
let searchQ = '';
const matches = (text, q) => { const t = fold(text); return fold(q).split(/\s+/).filter(Boolean).every((w) => t.includes(w)); };
async function viewSearch() {
  const [all, wishes] = await Promise.all([loadItems(), loadWishes().then((w) => w ?? []).catch(() => [])]);
  return () => {
    app.innerHTML = `<h2>Rechercher</h2><input id="gq" type="search" placeholder="Nom, thème ou numéro (ex. Batcave, 75192)" aria-label="Rechercher" autocomplete="off" value="${esc(searchQ)}"><div id="gres"></div>`;
    const input = $('gq');
    const draw = () => {
      searchQ = input.value;
      const q = searchQ.trim();
      if (!q) { $('gres').innerHTML = '<p class="muted small">Cherche dans ta collection, tes ventes et tes souhaits. Un numéro que tu n\'as pas peut être ajouté directement.</p>'; return; }
      const found = all.filter((i) => matches(`${i.set_number} ${i.name} ${i.theme}`, q)).sort((a, b) => isSold(a) - isSold(b) || (valueOf(b) ?? 0) - (valueOf(a) ?? 0));
      const wished = wishes.filter((w) => matches(`${w.set_number} ${w.name}`, q));
      const isNew = /^\d{3,9}$/.test(q) && ![...all, ...wishes].some((x) => x.set_number === q);
      $('gres').innerHTML = `${found.length ? `<h2>Ma collection <span class="muted small">${found.length}</span></h2>${itemList(found.slice(0, 30))}${found.length > 30 ? '<p class="muted small">Les 30 premiers : précise ta recherche.</p>' : ''}` : ''}
        ${wished.length ? `<h2>Mes souhaits <span class="muted small">${wished.length}</span></h2><ul class="list">${wished.map((w) => `<li><a href="#/souhaits">${thumb(w)}<span><span class="name">${esc(wishName(w))}</span><br><span class="sub">${esc(w.set_number)}</span></span><span class="price">${shopOf(w) == null ? '<span class="muted">sans prix</span>' : eur(shopOf(w))}</span></a></li>`).join('')}</ul>` : ''}
        ${found.length || wished.length ? '' : '<p class="muted">Rien dans ta collection ni dans tes souhaits.</p>'}
        ${isNew ? `<div class="actions"><a class="btn" href="#/souhaits" data-new>Ajouter ${esc(q)} à mes souhaits</a><a class="btn" href="#/ajouter" data-new>Ajouter ${esc(q)} à ma collection</a></div>` : ''}`;
    };
    $('gres').addEventListener('click', (e) => { if (e.target.closest('[data-new]')) { draft = searchQ.trim(); searchQ = ''; } });
    input.addEventListener('input', draw);
    draw();
    input.focus();
  };
}
let draft = null;
const takeDraft = () => { const d = draft; draft = null; return d; };

// Tuiles « Variations » et « Marché 30 j » : mêmes règles que « Ce qui bouge »
async function drawSignals(items, total) {
  const set = (id, val, cls, sub) => { const t = $(id); if (!t) return; t.querySelector('.val').textContent = val; t.querySelector('.val').className = `val ${cls}`; if (sub != null) t.querySelector('.sub').textContent = sub; };
  let hist;
  try { hist = await loadHistory(); } catch { set('vartile', '—', '', 'indisponible'); set('trendtile', '—', '', 'indisponible'); return; }
  const hits = movesAt(items, hist, localDate(), ALERT.days).filter(isAlert).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
  set('vartile', hits.length, hits.length ? 'warn' : '');
  if ($('alerts')) {
    const by = new Map(hits.map((m) => [m.i.id, m]));
    $('alerts').innerHTML = hits.length
      ? `<div class="card alert"><strong>${plural(hits.length, 'variation')} de plus de ${ALERT.pct} % en ${ALERT.days} jours</strong>${itemList(hits.map((m) => m.i), (i) => { const m = by.get(i.id); return `<span class="${tone(m.delta)}">${pct(m.pct)}</span><br><span class="sub">${signed(m.delta)}</span>`; })}</div>`
      : `<div class="card"><p class="muted small">Aucune cote n'a bougé de plus de ${ALERT.pct} % (et d'au moins ${ALERT.minEur} €) en ${ALERT.days} jours.</p></div>`;
  }
  const moves = movesAt(items, hist, localDate(), 30), net = round2(moves.reduce((s, m) => s + m.delta, 0));
  if (moves.length) set('trendtile', signed(net, eur0), tone(net), total - net > 0 ? pct((net / (total - net)) * 100) : ''); else set('trendtile', '—', '', 'pas d\'historique');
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

let moveLists = {};
function showMoveList() {
  if (!$('movebody')) return;
  for (const t of $('movetiles').children) t.setAttribute('aria-pressed', t.dataset.tile === pick.tile);
  $('movebody').innerHTML = pick.tile ? moveLists[pick.tile] ?? '<p class="muted small">Chargement…</p>' : '';
}
async function drawMoves(items) {
  const range = pick.moves, since = shiftDate(localDate(), -MOVES[range]);
  let sum, up = [], down = [], failed = false;
  try {
    const moves = movesAt(items, await loadHistory(), localDate(), MOVES[range]).sort((a, b) => b.delta - a.delta);
    up = moves.filter((m) => m.delta > 0); down = moves.filter((m) => m.delta < 0).reverse();
    const net = round2(moves.reduce((s, m) => s + m.delta, 0));
    sum = moves.length ? `Depuis le ${frDate(since)} : <strong class="${tone(net)}">${signed(net)}</strong> sur ${plural(moves.length, 'set')} dont la cote a changé.` : `<span class="muted">Aucune cote n'a changé depuis le ${frDate(since)}, ou l'historique est encore trop court.</span>`;
  } catch (e) { failed = true; sum = `<span class="muted">Variations indisponibles : ${esc(e.message)}</span>`; }
  if (!$('movebody') || range !== pick.moves) return;
  $('movesum').innerHTML = sum;
  for (const [k, list, none] of [['up', up, 'Aucune hausse'], ['down', down, 'Aucune baisse']]) {
    const by = new Map(list.map((m) => [m.i.id, m]));
    $('movetiles').querySelector(`[data-tile="${k}"] .val`).textContent = failed ? '—' : plural(list.length, 'set');
    moveLists[k] = list.length ? `${list.length > 5 ? '<p class="muted small">Les 5 plus fortes, en euros.</p>' : ''}${itemList(list.slice(0, 5).map((m) => m.i), (i) => { const m = by.get(i.id); return `<span class="${tone(m.delta)}">${signed(m.delta)}</span><br><span class="sub">${pct(m.pct)}</span>`; })}` : `<p class="muted small">${failed ? 'Indisponible.' : `${none} sur cette période.`}</p>`;
  }
  showMoveList();
}

// Dernier relevé, d'après les prix en boutique (relevés après les cotes, d'où que le relevé soit lancé) et GitHub Actions ; le dépôt se déduit de l'adresse GitHub Pages
async function showLastRun(items) {
  const owner = location.hostname.match(/^([\w-]+)\.github\.io$/)?.[1], repo = location.pathname.split('/')[1];
  let run = null;
  if (owner && repo) try {
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/prix.yml/runs?per_page=1&status=completed`);
    run = (await res.json()).workflow_runs?.[0];
  } catch { /* information facultative */ }
  const seen = Math.max(0, ...items.map((i) => Date.parse(i.shop_at) || 0));
  if (seen && !(run?.conclusion === 'success' && Date.parse(run.updated_at) > seen)) run = { updated_at: seen, conclusion: 'success', later: run && Date.parse(run.updated_at) > seen };
  const el = $('lastrun');
  if (!el) return;
  if (!run) { el.textContent = 'Dernier relevé des prix : information indisponible.'; return; }
  const at = new Date(run.updated_at), day = localDate(at), ok = run.conclusion === 'success', retry = run.later;
  const when = day === localDate() ? 'aujourd\'hui' : day === shiftDate(localDate(), -1) ? 'hier' : `le ${frDate(day)}`;
  el.classList.toggle('late', !ok || Date.now() - at > 36 * 3600e3);
  el.innerHTML = `Dernier relevé des prix : ${when} à ${at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}, <strong>${ok ? 'réussi' : 'échoué'}</strong>${ok ? '' : '<br>Les valeurs affichées sont celles du dernier relevé réussi. Un nouvel essai est automatique dans la journée.'}${retry ? '<br>Un essai plus récent a échoué : les valeurs affichées restent celles de ce relevé.' : ''}`;
}

// ---------------------------------------------------------------------------
// Souhaits, opportunités, à compléter
// ---------------------------------------------------------------------------
const NEED_SCHEMA = '<div class="notice">Cette page a besoin d\'une mise à jour de la base : relance <code>supabase/schema.sql</code> dans Supabase (SQL Editor), puis recharge.</div>';
const shopLink = (x) => (/^https:\/\/brickfact\.com\//.test(x.shop_url ?? '') ? `<a href="${esc(x.shop_url)}" target="_blank" rel="noopener">Comparer ›</a>` : '');

async function viewWishes() {
  const [items, wishes] = await Promise.all([loadItems(), loadWishes()]);
  const number = takeDraft();
  if (!wishes) return () => { app.innerHTML = `<h2>Souhaits</h2>${NEED_SCHEMA}`; };
  const owned = new Map();
  for (const i of items) if (!isSold(i)) owned.set(i.set_number, (owned.get(i.set_number) ?? 0) + i.quantity);
  const list = [...wishes].sort((a, b) => wishHit(b) - wishHit(a)), known = list.filter((w) => shopOf(w) != null);
  const card = (w) => `<li class="ttile${wishHit(w) ? ' hit' : ''}"><div class="timg">${thumb(w)}${wishHit(w) ? '<span class="badge hitb">à ta cible</span>' : ''}</div>
    <div class="tname">${esc(wishName(w))}</div>
    <div class="tsub">${esc([w.set_number, w.retirement, owned.has(w.set_number) && `tu en as ${owned.get(w.set_number)}`].filter(Boolean).join(' · '))}</div>
    <div class="tprice"><strong>${shopOf(w) == null ? 'Sans prix' : eur(shopOf(w))}</strong> <span class="tsub">${shopOf(w) == null ? (w.shop_at ? 'aucune offre trouvée' : w.details_at || Date.now() - Date.parse(w.created_at) < 36 * 3600e3 ? 'au prochain relevé' : 'numéro inconnu de Brickfact ?') : esc(w.shop_name ?? '')}</span></div>
    <div class="tsub">Cible ${w.target_price == null ? '—' : eur(w.target_price)}${w.value == null ? '' : ` · cote ${eur(w.value)}`}</div>${w.notes ? `<div class="tsub">${esc(w.notes)}</div>` : ''}
    <div class="small wactions">${shopLink(w)}<button class="link" type="button" data-target="${w.id}">Cible</button><button class="link" type="button" data-remove="${w.id}">Retirer</button></div></li>`;
  return () => {
    app.innerHTML = `<h2>Souhaits</h2>
      ${list.length ? `<p class="muted small">${plural(list.length, 'souhait')}${known.length ? ` · tout acheter : ${eur(known.reduce((s, w) => s + shopOf(w), 0))}${known.length < list.length ? `, ${list.length - known.length} sans prix` : ''}` : ''}</p><ul class="tgrid">${list.map(card).join('')}</ul>` : '<p class="muted">Aucun souhait pour l\'instant.</p>'}
      <form id="wform" class="card stack" style="margin-top:16px"><h2>Ajouter un souhait</h2>
        <div class="row2"><div><label for="w-number">Numéro du set</label><input id="w-number" inputmode="numeric" pattern="[0-9]{3,9}" title="3 à 9 chiffres" required value="${esc(number ?? '')}"></div><div><label for="w-target">Prix cible (€), facultatif</label><input id="w-target" inputmode="decimal"></div></div>
        <div><label for="w-notes">Notes, facultatif</label><input id="w-notes" maxlength="500"></div>
        <button class="primary">Ajouter</button></form>
      <p class="muted small">Nom, image et prix arrivent au prochain relevé. Prix : meilleure offre livrée parmi les boutiques suivies par Brickfact ; le stock n'est pas vérifié.</p>`;
    $('wform').addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.target.querySelector('button'), async () => {
        const set_number = $('w-number').value.trim();
        if (wishes.some((w) => w.set_number === set_number)) throw new Error('ce set est déjà dans tes souhaits');
        // Set déjà possédé : sa fiche est connue, inutile d'attendre le relevé
        const { name, pieces, release_year, retirement, rrp, image_url } = items.find((i) => i.set_number === set_number) ?? {};
        check(await sb.from('wishlist').insert({ set_number, target_price: amount('w-target', 'prix cible', true), notes: $('w-notes').value.trim() || null, name, pieces, release_year, retirement, rrp, image_url }));
        invalidate(); toast('Ajouté à tes souhaits.'); go('#/souhaits');
      });
    });
    app.querySelector('.tgrid')?.addEventListener('click', (e) => {
      const b = e.target.closest('button'), w = b && wishes.find((x) => x.id === (b.dataset.target ?? b.dataset.remove));
      if (!w) return;
      if (b.dataset.remove) {
        if (confirm(`Retirer « ${wishName(w)} » de tes souhaits ?`)) busy(b, async () => { check(await sb.from('wishlist').delete().eq('id', w.id)); invalidate(); route(); });
        return;
      }
      const v = prompt('Prix cible (€), vide pour aucun :', w.target_price == null ? '' : String(w.target_price).replace('.', ','));
      if (v == null) return;
      busy(b, async () => {
        const n = v.trim() ? num(v) : null;
        if (v.trim() && !(n >= 0 && n < 1e8)) throw new Error('prix cible illisible');
        check(await sb.from('wishlist').update({ target_price: n == null ? null : round2(n) }).eq('id', w.id));
        invalidate(); route();
      });
    });
  };
}

const retireLabel = (x) => `fin ${x.retire_on.slice(5, 7)}/${x.retire_on.slice(0, 4)}${x.retire_estimate === false ? '' : ' (estimation)'}`;
// Bientôt retirés et encore en vente : le moins cher par rapport au prix conseillé d'abord
function findRetiring(items, wishes, deals) {
  const rows = new Map();
  const add = (x, theme) => { if (retiresSoon(x, localDate()) && shopOf(x) != null && !rows.has(x.set_number)) rows.set(x.set_number, { x, theme, units: items.filter((i) => i.set_number === x.set_number).reduce((s, i) => s + i.quantity, 0), ratio: x.rrp > 0 ? shopOf(x) / x.rrp : null }); };
  for (const i of items) add(i, i.theme || 'Sans thème');
  for (const w of wishes) add(w, 'Mes souhaits');
  for (const d of deals) add(d, d.theme);
  return [...rows.values()].sort((a, b) => (a.ratio ?? Infinity) - (b.ratio ?? Infinity) || a.x.name.localeCompare(b.x.name, 'fr'));
}
function findOpportunities(items, wishes, deals) {
  const byDrop = (a, b) => b.o.drop - a.o.drop, owned = new Map();
  for (const i of items) { const r = owned.get(i.set_number); if (r) r.units += i.quantity; else owned.set(i.set_number, { x: i, units: i.quantity, o: opportunity(i, i.opened ? null : i.current?.value) }); }
  const wished = wishes.map((w) => ({ x: w, units: owned.get(w.set_number)?.units ?? 0, o: opportunity(w, w.value) })).filter((r) => r.o).sort(byDrop);
  const seen = new Set(wished.map((r) => r.x.set_number));
  // Dans les thèmes, un set possédé ou souhaité a déjà sa rubrique
  const elsewhere = new Set([...wishes.map((w) => w.set_number), ...owned.keys()]);
  return { wished, owned: [...owned.values()].filter((r) => r.o && !seen.has(r.x.set_number)).sort(byDrop),
    themes: deals.filter((d) => !elsewhere.has(d.set_number)).map((d) => ({ x: d, units: 0, o: opportunity(d, null) })).filter((r) => r.o).sort(byDrop) };
}
const oppPick = { open: null, themes: 'Tous', retraits: 'Tous' };
async function viewOpportunities() {
  const [all, wishes, deals] = await Promise.all([loadItems(), loadWishes(), loadDeals()]);
  const items = all.filter((i) => !isSold(i)), { wished, owned, themes } = findOpportunities(items, wishes ?? [], deals ?? []);
  const retiring = findRetiring(items, wishes ?? [], deals ?? []);
  const inWishes = new Set((wishes ?? []).map((w) => w.set_number));
  const wishBtn = (x) => (!x.seen_at ? '' : inWishes.has(x.set_number) ? '♥ Ajouté' : `<button class="link" type="button" data-wish="${esc(x.set_number)}">♡ Souhait</button>`);
  const shell = (x, units, badge, price) => `<li class="ttile"><div class="timg">${thumb(x)}${badge}</div>
    <div class="tname">${esc(wishName(x))}</div><div class="tsub">${esc([x.set_number, x.retirement, units && `tu en as ${units}`].filter(Boolean).join(' · '))}</div>
    ${price}<div class="small wactions">${shopLink(x)}${wishBtn(x)}</div></li>`;
  const card = ({ x, units, o }) => shell(x, units, `<span class="badge opp${o.drop >= OPP.strong ? ' strong' : ''}">−${Math.round(o.drop * 100)} %</span>`,
    `<div class="tprice"><strong>${eur(o.price)}</strong> <s>${eur(o.usual)}</s></div><div class="tsub">${esc(x.shop_name ?? '')}${x.rrp ? ` · conseillé ${eur(x.rrp)}` : ''}</div>`);
  const retireCard = ({ x, units, ratio }) => { const gap = ratio == null ? null : Math.round((ratio - 1) * 100); return shell(x, units, `<span class="badge opp">${esc(retireLabel(x).replace(' (estimation)', ''))}</span>`,
    `<div class="tprice"><strong>${eur(shopOf(x))}</strong></div><div class="tsub">${esc(x.shop_name ?? '')}${ratio == null ? '' : ` · conseillé ${eur(x.rrp)}${gap ? ` <span class="${gap < 0 ? 'up' : 'down'}">(${pct(gap)})</span>` : ''}`}</div>`); };
  const grid = (cards) => `<ul class="tgrid">${cards.join('')}</ul>`;
  // Filtre par thème d'une rubrique ; un thème disparu ramène à « Tous »
  const byTheme = (key, rows, themeOf, draw) => {
    const names = ['Tous', ...new Set(rows.map(themeOf))];
    if (!names.includes(oppPick[key])) oppPick[key] = 'Tous';
    return `${seg('oppfilter', names, oppPick[key])}${draw(rows.filter((r) => oppPick[key] === 'Tous' || themeOf(r) === oppPick[key]))}`;
  };
  return () => {
    if (!wishes) { app.innerHTML = `<h2>Opportunités d'achat</h2>${NEED_SCHEMA}`; return; }
    const none = [...items, ...wishes].some((x) => shopOf(x) != null) ? null : 'Prix en boutique pas encore relevés : ils arrivent au prochain relevé.';
    const best = (rows) => (rows.length ? `jusqu'à −${Math.round(rows[0].o.drop * 100)} %` : 'aucune décote');
    const under = retiring.filter((r) => r.ratio != null && r.ratio <= 1).length, noDates = !deals || (deals.length > 0 && !('retire_on' in deals[0]));
    const text = (t) => `<p class="muted">${t}</p>`;
    const sections = {
      souhaits: ['Mes souhaits', wished.length, best(wished), () => (wished.length ? grid(wished.map(card)) : text(none ?? (wishes.length ? 'Aucun souhait en décote aujourd\'hui.' : 'Ta liste de souhaits est vide : ajoute-y les sets à surveiller.')))],
      possede: ['Ma collection', owned.length, best(owned), () => (owned.length ? grid(owned.map(card)) : text(none ?? 'Aucun de tes sets en décote aujourd\'hui.'))],
      themes: ['Thèmes surveillés', themes.length, best(themes), () => (!deals ? NEED_SCHEMA : themes.length ? byTheme('themes', themes, (r) => r.x.theme, (rows) => grid(rows.map(card))) : text('Aucune décote relevée. Le relevé du matin surveille Star Wars, Harry Potter, Batman et Marvel, et Pokémon.'))],
      retraits: [`Retirés sous ${RETIRE_MONTHS} mois`, noDates ? '—' : retiring.length, noDates ? 'base à mettre à jour' : `${under} au prix conseillé ou moins`, () => (noDates ? NEED_SCHEMA : !retiring.length ? text('Aucun retrait proche relevé. La liste arrive avec le relevé du matin.')
        : `<p class="muted small">Sets de tes quatre thèmes, de ta collection et de tes souhaits, encore en vente. Dates de Brickfact, le plus souvent estimées. Un retrait ne garantit pas une hausse de la cote, surtout pour un set acheté au-dessus du prix conseillé.</p>${byTheme('retraits', retiring, (r) => r.theme, (rows) => {
          const ok = rows.filter((r) => r.ratio == null || r.ratio <= 1), high = rows.filter((r) => r.ratio > 1);
          return `${ok.length ? grid(ok.map(retireCard)) : text('Aucun au prix conseillé ou moins.')}${high.length ? `<details class="datasec"><summary>Au-dessus du prix conseillé (${high.length})</summary>${grid(high.map(retireCard))}</details>` : ''}`;
        })}`)],
    };
    app.innerHTML = `<h2>Opportunités d'achat</h2>
      <div class="tiles opptiles">${Object.entries(sections).map(([k, [label, n, sub]]) => `<button class="tile" type="button" data-opp="${k}"><div class="label">${label}</div><div class="val">${n}</div><div class="sub">${sub}</div></button>`).join('')}</div>
      <div id="oppbody"></div>
      <details class="howto small muted"><summary>ⓘ Comment sont choisies les décotes ?</summary><p>Prix livré du jour, au moins ${OPP.min * 100} % sous sa médiane des 90 derniers jours (barrée), sans dépasser le prix conseillé ni la cote. Ce sont des signaux à vérifier : le stock n'est pas contrôlé, et seules les boutiques suivies par Brickfact comptent. Attention : la médiane ne tient pas compte d'Amazon, donc un prix Amazon peut être bas en permanence.</p></details>`;
    const draw = () => {
      app.querySelectorAll('[data-opp]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.opp === oppPick.open));
      $('oppbody').innerHTML = oppPick.open ? `<h2>${sections[oppPick.open][0]}</h2>${sections[oppPick.open][3]()}` : '<p class="muted small">Touche une tuile pour voir ses sets.</p>';
    };
    draw();
    app.querySelector('.opptiles').addEventListener('click', (e) => { const b = e.target.closest('[data-opp]'); if (b) { oppPick.open = oppPick.open === b.dataset.opp ? null : b.dataset.opp; draw(); } });
    $('oppbody').addEventListener('click', (e) => {
      const f = e.target.closest('#oppfilter button');
      if (f) { oppPick[oppPick.open] = f.textContent; draw(); return; }
      const b = e.target.closest('[data-wish]'), d = b && deals.find((x) => x.set_number === b.dataset.wish);
      if (!d) return;
      const { theme, seen_at, ...row } = d;
      busy(b, async () => { check(await sb.from('wishlist').insert(row)); inWishes.add(d.set_number); invalidate(); toast('Ajouté à tes souhaits.'); b.replaceWith('♥ Ajouté'); });
    });
  };
}

const MISSING = { valeur: 'Sans valeur', ancienne: 'Valeur ancienne', achat: 'Sans prix d\'achat', date: 'Sans date d\'achat', image: 'Sans image', theme: 'Sans thème' };
const STALE_DAYS = 90;
function missingOf(i) {
  const m = [];
  if (!i.current) m.push(['valeur', i.opened ? 'valeur à saisir' : i.details_at ? 'pas de cote Brickfact' : 'cote au prochain relevé']);
  // Seul un set ouvert reste sur une valeur manuelle : celle d'un scellé est remplacée par la cote
  else if (i.current.source === 'manuel' && i.current.date < shiftDate(localDate(), -STALE_DAYS)) m.push(['ancienne', `valeur du ${frDate(i.current.date)}`]);
  if (i.purchase_price == null) m.push(['achat', 'sans prix d\'achat']);
  if (!i.purchase_date) m.push(['date', 'sans date d\'achat']);
  if (!i.image_url) m.push(['image', i.details_at ? 'sans image' : 'image au prochain relevé']);
  if (!i.theme) m.push(['theme', 'sans thème']);
  return m;
}
async function viewTodo() {
  const rows = (await loadItems()).filter((i) => !isSold(i)).map((i) => ({ i, m: missingOf(i) })).filter((r) => r.m.length);
  let kind = '';
  return () => {
    if (!rows.length) { app.innerHTML = '<h2>À compléter</h2><p class="muted">Rien à compléter : tout est renseigné.</p>'; return; }
    const count = (k) => rows.filter((r) => r.m.some(([c]) => c === k)).length;
    const draw = () => {
      const list = rows.filter((r) => !kind || r.m.some(([c]) => c === kind)), notes = new Map(list.map((r) => [r.i.id, r.m.map(([, t]) => t).join('<br>')]));
      app.innerHTML = `<h2>À compléter</h2><div class="seg" id="kinds">${[['', 'Tout', rows.length], ...Object.entries(MISSING).map(([k, l]) => [k, l, count(k)]).filter(([, , n]) => n)].map(([k, l, n]) => `<button type="button" data-k="${k}" aria-pressed="${k === kind}">${l} (${n})</button>`).join('')}</div>${itemList(list.map((r) => r.i), (i) => `<span class="sub">${notes.get(i.id)}</span>`)}`;
      $('kinds').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { kind = b.dataset.k; draw(); } });
    };
    draw();
  };
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
const SORTS = {
  'Valeur': (a, b) => (valueOf(b) ?? -1) - (valueOf(a) ?? -1),
  'Plus-value (€)': (a, b) => (gainOf(b)?.eur ?? -Infinity) - (gainOf(a)?.eur ?? -Infinity),
  'Plus-value (%)': (a, b) => (gainOf(b)?.pct ?? -Infinity) - (gainOf(a)?.pct ?? -Infinity),
  'Moins-value (€)': (a, b) => (gainOf(a)?.eur ?? Infinity) - (gainOf(b)?.eur ?? Infinity),
  'Moins-value (%)': (a, b) => (gainOf(a)?.pct ?? Infinity) - (gainOf(b)?.pct ?? Infinity),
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
      const gains = list.map((i) => gainOf(i)?.eur ?? 0), add = (f) => round2(gains.filter(f).reduce((s, n) => s + n, 0)), up = add((n) => n > 0), down = add((n) => n < 0);
      $('count').innerHTML = `${plural(list.length, 'set')} · ${eur(list.reduce((s, i) => s + ((isSold(i) ? proceedsOf(i) : valueOf(i)) ?? 0), 0))}${up || down ? `<br>${[up && `Plus-values <span class="up">${signed(up, eur0)}</span>`, down && `Moins-values <span class="down">${signed(down, eur0)}</span>`].filter(Boolean).join(' · ')}` : ''}`;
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
    const facts = [['Thème', i.theme], ['Pièces', i.pieces?.toLocaleString('fr-FR')], ['Sortie', i.release_year], ['Disponibilité', i.retirement], ['Retrait prévu', i.retire_on && i.retirement !== 'Retiré de la vente' ? retireLabel(i) : null], ['Prix conseillé', i.rrp == null ? null : eur(i.rrp)],
      ['Prix en boutique', shopOf(i) == null ? null : `${eur(shopOf(i))} livré${i.shop_name ? `, ${i.shop_name}` : ''}`],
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
  const canOpen = !all.length || 'opened' in all[0], number = i ? null : takeDraft();
  return () => {
    const field = (name, label, attrs = '', value = i?.[name]) => `<div><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" value="${esc(value ?? '')}" ${attrs}></div>`;
    app.innerHTML = `<form id="form" class="card stack"><h2>${i ? 'Modifier le set' : 'Ajouter un set'}</h2>
      ${field('set_number', 'Numéro du set', 'inputmode="numeric" pattern="[0-9]{3,9}" title="3 à 9 chiffres" required', i?.set_number ?? number)}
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
          if (other) { check(await sb.from('price_history').delete().eq('item_id', i.id)); Object.assign(row, { pieces: null, release_year: null, retirement: null, rrp: null, image_url: null, details_at: null }, 'shop_at' in i ? { shop_price: null, shop_usual: null, shop_name: null, shop_url: null, shop_at: null } : {}, 'retire_on' in i ? { retire_on: null, retire_estimate: null } : {}); }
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
    log(`${{ items: 'Sets', wishlist: 'Souhaits' }[table] ?? 'Cotes'} : ${Math.min(k + 200, rows.length)}/${rows.length}`);
  }
}

// Rubriques repliées ; celles qu'on ouvre le restent tant que l'application n'est pas rechargée
const dataOpen = new Set();
const sec = (key, title, body) => `<details class="datasec" data-sec="${key}"${dataOpen.has(key) ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
async function viewData() {
  if (!(await loadItems()).length) dataOpen.add('import');
  return () => {
    app.innerHTML = `
      ${sec('import', 'Importer une liste', `<div class="card stack"><p class="small">Fichier CSV (séparateur « ; » ou « , ») avec une ligne d'en-tête. Colonnes reconnues :</p><p class="small muted">${CSV_COLUMNS.join(' ; ')}</p>
        <p class="small muted">« numero » et « nom » sont obligatoires. « etat » : Scellé ou Ouvert. « paye_unite_eur » : 0 pour un cadeau, vide si inconnu. Un achat déjà présent (même set, même date, même prix) est ignoré.</p>
        <input type="file" id="csv" accept=".csv,text/csv,text/plain" aria-label="Fichier CSV"><div id="preview"></div></div>`)}
      ${sec('manquants', 'Prix d\'achat manquants', `<div class="card stack"><p class="small">1. Télécharge la liste des sets sans prix d'achat, et ouvre-la dans Excel (ou imprime-la).<br>
        2. Remplis la colonne « prix_achat_unitaire » (0 pour un cadeau), et si tu les as « date_achat » (JJ/MM/AAAA) et « frais ». Ne touche pas à la colonne « id ».<br>
        3. Enregistre en CSV, puis renvoie le fichier ici : seuls les prix remplis sont enregistrés.</p>
        <button class="secondary" id="xmissing">Liste des sets sans prix d'achat (Excel, CSV)</button>
        <div><label for="ppfile">Renvoyer la liste complétée</label><input type="file" id="ppfile" accept=".csv,text/csv,text/plain"></div><div id="pplog" class="small"></div></div>`)}
      ${sec('export', 'Exporter', `<div class="stack"><button class="secondary" id="xassur">Inventaire pour l'assurance (PDF)</button><button class="secondary" id="xcsv">Catalogue avec valeurs actuelles (CSV)</button><button class="secondary" id="xjson">Sauvegarde complète avec l'historique (JSON)</button><button class="secondary" id="xtpl">Modèle d'import vide (CSV)</button>
        <p class="muted small">Ces fichiers contiennent tes prix d'achat : ne les mets pas dans le dépôt GitHub.</p></div>`)}
      ${sec('restaurer', 'Restaurer une sauvegarde', `<form id="restore" class="card stack"><p class="small muted">Fichier de sauvegarde automatique (.zip téléchargé depuis GitHub, ou .pkbk), ou sauvegarde JSON exportée ci-dessus. Ce qui manque est recréé ; ce qui existe déjà n'est pas modifié.</p>
        <input type="file" id="bfile" accept=".json,.pkbk,.zip" aria-label="Sauvegarde" required><div><label for="bpw">Mot de passe (sauvegarde automatique)</label><input id="bpw" type="password" autocomplete="off"></div><button class="secondary">Restaurer</button><pre class="log muted" id="blog"></pre></form>`)}
      <div class="center" style="margin-top:28px"><p class="muted small">Connecté : ${user.email ? esc(user.email) : 'hors ligne'}</p><p class="small"><a href="#/motdepasse">Changer mon mot de passe</a></p>
      <p class="muted small">Version de l'appli : ${APP_VERSION}</p></div>`;
    app.querySelectorAll('.datasec').forEach((d) => d.addEventListener('toggle', () => (d.open ? dataOpen.add(d.dataset.sec) : dataOpen.delete(d.dataset.sec))));
    $('xassur').addEventListener('click', () => go('#/assurance'));
    $('xtpl').addEventListener('click', () => download('modele-import-lego.csv', templateCSV(), 'text/csv;charset=utf-8'));
    $('xmissing').addEventListener('click', async () => {
      const list = (await loadItems()).filter((i) => !isSold(i) && i.purchase_price == null).sort((a, b) => (b.current?.value ?? 0) - (a.current?.value ?? 0));
      if (!list.length) return toast('Tous tes sets ont un prix d\'achat.');
      download(`prix-achat-a-completer-${localDate()}.csv`, missingCSV(list), 'text/csv;charset=utf-8');
      toast(`${plural(list.length, 'set')} sans prix d'achat.`);
    });
    $('ppfile').addEventListener('change', async (e) => {
      const file = e.target.files[0], log = $('pplog');
      if (!file) return;
      const { updates, errors } = readPurchases(parseCSV(decodeText(await file.arrayBuffer())), await loadItems());
      e.target.value = '';
      const wrong = () => (errors.length ? `<div class="notice">${errors.slice(0, 20).map(esc).join('<br>')}</div>` : '');
      if (!updates.length) { log.innerHTML = `<p>Aucun prix à enregistrer dans ce fichier.</p>${wrong()}`; return; }
      if (!confirm(`Enregistrer le prix d'achat de ${plural(updates.length, 'set')} ?${errors.length ? `\n${plural(errors.length, 'ligne')} en erreur, ignorée${errors.length > 1 ? 's' : ''}.` : ''}`)) return;
      busy(e.target, async () => {
        let ok = 0;
        for (const { item, patch } of updates) {
          log.textContent = `Enregistrement ${ok + 1}/${updates.length}…`;
          try { check(await sb.from('items').update(patch).eq('id', item.id)); ok++; } catch (err) { errors.push(`${item.name} : ${err.message}`); }
        }
        invalidate();
        log.innerHTML = `<p class="up">Prix d'achat enregistré pour ${plural(ok, 'set')}.</p>${wrong()}`;
      });
    });
    $('csv').addEventListener('change', async () => {
      const file = $('csv').files[0];
      if (!file) return;
      const errors = [], rows = [], seen = new Set((await loadItems()).map(sameKey));
      let dup = 0;
      for (const r of parseCSV(decodeText(await file.arrayBuffer()))) {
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
    $('xcsv').addEventListener('click', async () => download(`collection-lego-${localDate()}.csv`, toCSV(await loadItems()), 'text/csv;charset=utf-8'));
    $('xjson').addEventListener('click', (e) => busy(e.target, async () => {
      const history = await selectAll(() => sb.from('price_history').select('*').order('id')), wishes = (await loadWishes()) ?? [];
      download(`collection-lego-${localDate()}.json`, JSON.stringify({ app: 'collection-lego', exported_at: new Date().toISOString(), items: (await loadItems()).map(({ current, ...i }) => i), history, wishes }), 'application/json');
    }));
    $('restore').addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.target.querySelector('button'), async () => {
        const log = (m) => { if ($('blog')) $('blog').textContent = m; };
        const b = await readBackup($('bfile').files[0], $('bpw').value);
        // user_id retiré : tout revient au compte connecté
        await insertAll('items', b.items.map(({ user_id, current, ...r }) => r), { onConflict: 'id', ignoreDuplicates: true }, log);
        await insertAll('price_history', b.history.map(({ id, user_id, ...r }) => r), { onConflict: 'item_id,date,source', ignoreDuplicates: true }, log);
        if (b.wishes?.length) await insertAll('wishlist', b.wishes.map(({ id, user_id, ...r }) => r), { onConflict: 'user_id,set_number', ignoreDuplicates: true }, log);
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
  // Lien « mot de passe oublié » : la session est ouverte, il reste à choisir le nouveau mot de passe
  if (event === 'PASSWORD_RECOVERY') setTimeout(() => go('#/motdepasse'), 0);
  user = session?.user ?? null;
  // Sans réseau, la session peut ne pas se rafraîchir : lecture de la dernière copie
  if (!user && event !== 'SIGNED_OUT' && !navigator.onLine) { const s = readSnapshot(); if (s?.user) user = { id: s.user }; }
  if (before === user?.id && event !== 'INITIAL_SESSION') return;
  invalidate();
  for (const id of ['nav', 'logout', 'discret', 'searchbtn']) $(id).hidden = !user;
  // Hors du rappel : appeler Supabase depuis onAuthStateChange peut bloquer la session
  setTimeout(route, 0);
});
if (linkError) toast('Ce lien a expiré ou a déjà servi : demande-en un nouveau.', 10000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
