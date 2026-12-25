// Courbe d'une seule série (valeur en euros dans le temps), avec repère et
// info-bulle au survol ou au toucher. Pas de légende : le titre nomme la série.

const W = 640, H = 300, M = { t: 14, r: 14, b: 38, l: 96 };
const fmtEur = (n) => document.documentElement.classList.contains('discret') ? '•••• €' : n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: n >= 1000 ? 0 : 2 });
const fmtDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const fmtDateLong = (d) => new Date(d + 'T00:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

function niceTicks(min, max, count = 4) {
  if (min === max) { min = min * 0.9; max = max * 1.1 || 1; }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

// points : [{ d: 'AAAA-MM-JJ', v: nombre }] triés par date
// Options : fmt (valeurs), tip (texte de l'info-bulle), single (message s'il n'y a qu'une date),
// domain (axe vertical fixe, ex. [0, 100]), step (courbe en marches : la valeur change à la date du point).
// trend : ligne verte si la valeur monte sur la période, rouge si elle baisse (sinon bleue)
let chartSeq = 0;
export function lineChart(container, points, { label = 'Valeur', fmt = fmtEur, tip = null, single = null, domain = null, step = false, trend = true } = {}) {
  container.innerHTML = '';
  if (!points.length) {
    container.innerHTML = '<p class="muted small">Pas encore d\'historique : il se construit au fil des relevés.</p>';
    return;
  }
  if (new Set(points.map((p) => p.d)).size < 2) {
    container.innerHTML = `<p class="muted small">${single ? single(points[points.length - 1]) : `Une seule valeur pour l'instant (${fmt(points[points.length - 1].v)}) : la courbe apparaîtra dès qu'une deuxième valeur sera enregistrée.`}</p>`;
    return;
  }

  const t0 = Date.parse(points[0].d), t1 = Date.parse(points[points.length - 1].d) || t0 + 1;
  const span = t1 - t0 || 1;
  const vals = points.map((p) => p.v);
  const ticks = domain ? niceTicks(domain[0], domain[1]) : niceTicks(Math.min(...vals), Math.max(...vals));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const x = (d) => M.l + ((Date.parse(d) - t0) / span) * (W - M.l - M.r);
  const y = (v) => H - M.b - ((v - y0) / (y1 - y0 || 1)) * (H - M.t - M.b);

  const path = points.map((p, i) => (i && step ? `L${x(p.d).toFixed(1)},${y(points[i - 1].v).toFixed(1)}` : '') + `${i ? 'L' : 'M'}${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = `${path}L${x(points[points.length - 1].d).toFixed(1)},${H - M.b}L${x(points[0].d).toFixed(1)},${H - M.b}Z`;
  const mid = new Date((t0 + t1) / 2).toISOString().slice(0, 10);
  const xTicks = span >= 4 * 864e5 ? [points[0].d, mid, points[points.length - 1].d] : [points[0].d, null, points[points.length - 1].d];

  const last = points[points.length - 1], first = points[0];
  const dir = !trend ? '' : last.v > first.v ? 'rise' : last.v < first.v ? 'fall' : '';
  const gid = `cg${++chartSeq}`;
  const lx = x(last.d), ly = y(last.v);
  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="${dir}" role="img" aria-label="${label} : de ${fmt(first.v)} à ${fmt(last.v)}">
      <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="currentColor" stop-opacity=".32"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/>
      </linearGradient></defs>
      <g class="grid">${ticks.map((t) => `<line x1="${M.l}" x2="${W - M.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
      <path class="area" fill="url(#${gid})" d="${area}"/>
      <path class="series" d="${path}"/>
      <circle class="halo" cx="${lx}" cy="${ly}" r="10"/>
      <circle class="now" cx="${lx}" cy="${ly}" r="5"/>
      <line class="cross" y1="${M.t}" y2="${H - M.b}" visibility="hidden"/>
      <circle class="dot" r="5" visibility="hidden"/>
      <rect x="${M.l}" y="0" width="${W - M.l - M.r}" height="${H}" fill="transparent" class="hit"/>
    </svg>
    <div class="axis" aria-hidden="true">
      ${ticks.map((t) => `<span class="ay" style="right:${(100 * (W - M.l + 6) / W).toFixed(2)}%;top:${(100 * y(t) / H).toFixed(2)}%">${fmt(t)}</span>`).join('')}
      ${xTicks.map((d, i) => d ? `<span class="ax ax${i}" style="left:${(100 * x(d) / W).toFixed(2)}%;top:${(100 * (H - M.b + 6) / H).toFixed(2)}%">${fmtDate(d)}</span>` : '').join('')}
      <span class="nowlbl ${dir}" style="right:${(100 * (W - lx) / W).toFixed(2)}%;top:${(100 * ly / H).toFixed(2)}%">${fmt(last.v)}</span>
    </div>
    <div class="tip" hidden></div>`;

  const svg = container.querySelector('svg');
  const cross = svg.querySelector('.cross'), dot = svg.querySelector('.dot');
  const tipFn = tip;
  const tipEl = container.querySelector('.tip');
  const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tipEl.hidden = true; };
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const sx = ((clientX - r.left) / r.width) * W;
    let best = points[0];
    for (const p of points) if (Math.abs(x(p.d) - sx) < Math.abs(x(best.d) - sx)) best = p;
    const px = x(best.d), py = y(best.v);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    tipEl.hidden = false;
    tipEl.textContent = tipFn ? tipFn(best) : `${fmtDateLong(best.d)} · ${fmt(best.v)}`;
    const left = Math.min(Math.max((px / W) * r.width, 70), r.width - 70);
    tipEl.style.left = `${left}px`;
  };
  svg.addEventListener('pointermove', (e) => show(e.clientX));
  svg.addEventListener('pointerdown', (e) => show(e.clientX));
  svg.addEventListener('pointerleave', hide);
}

// Anneau de répartition (« camembert ») : une part par catégorie, couleurs dans
// l'ordre fixe de la palette, légende toujours présente avec valeur et pourcentage
// (elle sert aussi de tableau). Survol ou toucher : la part est mise en avant et
// son détail s'affiche au centre.
// slices : [{ label, value, color? }] ; la dernière peut être « Autres » (gris).
const escH = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function donutChart(container, slices, { centerLabel = 'Total' } = {}) {
  const data = slices.filter((s) => s.value > 0);
  const total = data.reduce((s, d) => s + d.value, 0);
  if (!total) {
    container.innerHTML = '<p class="muted small">Aucune valeur à répartir pour l\'instant.</p>';
    return;
  }
  const S = 220, C = S / 2, R = 100, r = 64;
  const pct = (v) => (v / total * 100).toLocaleString('fr-FR', { maximumFractionDigits: v / total < 0.1 ? 1 : 0 }) + ' %';
  const pt = (a, rad) => [C + rad * Math.sin(a), C - rad * Math.cos(a)];
  let a0 = 0;
  const arcs = data.map((d, i) => {
    const a1 = a0 + (d.value / total) * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    let path;
    if (data.length === 1) {
      path = `M${C},${C - R}A${R},${R} 0 1 1 ${C - 0.01},${C - R}Z M${C},${C - r}A${r},${r} 0 1 0 ${C + 0.01},${C - r}Z`;
    } else {
      const [x0, y0] = pt(a0, R), [x1, y1] = pt(a1, R), [x2, y2] = pt(a1, r), [x3, y3] = pt(a0, r);
      path = `M${x0},${y0}A${R},${R} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${r},${r} 0 ${large} 0 ${x3},${y3}Z`;
    }
    a0 = a1;
    return { ...d, path, color: d.color ?? `var(--cat-${i + 1})` };
  });

  container.innerHTML = `
    <div class="donut">
      <div class="ring">
        <svg viewBox="0 0 ${S} ${S}" role="img" aria-label="Répartition : ${escH(arcs.map((d) => `${d.label} ${pct(d.value)}`).join(', '))}">
          ${arcs.map((d, i) => `<path d="${d.path}" fill="${d.color}" data-i="${i}" fill-rule="evenodd" class="seg"/>`).join('')}
        </svg>
        <div class="center" aria-hidden="true"><span class="c-label">${centerLabel}</span><span class="c-value">${fmtEur(total)}</span></div>
      </div>
      <ul class="legend">${arcs.map((d, i) => `
        <li data-i="${i}"><span class="sw" style="background:${d.color}"></span><span class="lab">${escH(d.label)}</span>
          <span class="v">${fmtEur(d.value)}</span><span class="p">${pct(d.value)}</span></li>`).join('')}
      </ul>
    </div>`;

  const svg = container.querySelector('svg');
  const lab = container.querySelector('.c-label'), val = container.querySelector('.c-value');
  const focus = (i) => {
    container.querySelectorAll('[data-i]').forEach((el) => el.classList.toggle('dim', i != null && Number(el.dataset.i) !== i));
    if (i == null) { lab.textContent = centerLabel; val.textContent = fmtEur(total); return; }
    const d = arcs[i];
    lab.textContent = d.label.length > 22 ? d.label.slice(0, 21) + '…' : d.label;
    val.textContent = `${fmtEur(d.value)} · ${pct(d.value)}`;
  };
  container.querySelectorAll('[data-i]').forEach((el) => {
    el.addEventListener('pointerenter', () => focus(Number(el.dataset.i)));
    el.addEventListener('pointerdown', () => focus(Number(el.dataset.i)));
    el.addEventListener('pointerleave', () => focus(null));
  });
}
