// Accès à la base avec la clé secrète, pour les scripts lancés par GitHub Actions uniquement.
import { fetchRetry } from './net.js';

export function supabase() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, ''), key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définis (secrets du dépôt).');
    process.exit(1);
  }
  // Les nouvelles clés (sb_secret_…) passent seulement dans apikey ; l'ancienne service_role (JWT) aussi en Authorization
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
  // Pas de corps de réponse dans l'erreur : il peut citer une ligne de la collection, et le journal est public
  const fail = (what, status) => Object.assign(new Error(`Supabase, ${what} : ${status}`), { supabase: true, status });
  return {
    async selectAll(path) {
      const rows = [];
      for (let from = 0; ; from += 1000) {
        const res = await fetchRetry(`${url}/rest/v1/${path}`, { headers: { ...headers, Range: `${from}-${from + 999}` } });
        if (!res.ok) throw fail(`lecture de ${path.split('?')[0]}`, res.status);
        const batch = await res.json();
        rows.push(...batch);
        if (batch.length < 1000) return rows;
      }
    },
    async write(method, path, body, prefer = '') {
      const res = await fetchRetry(`${url}/rest/v1/${path}`, { method, headers: { ...headers, Prefer: [prefer, 'return=minimal'].filter(Boolean).join(',') }, body: JSON.stringify(body) });
      if (!res.ok) throw fail(`écriture dans ${path.split('?')[0]}`, res.status);
    },
  };
}
