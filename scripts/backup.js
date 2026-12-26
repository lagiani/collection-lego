// Sauvegarde quotidienne de la collection. Le dépôt est public : le fichier est chiffré avec BACKUP_PASSWORD
// (secret GitHub), puis publié comme « artifact » du relevé, gardé 90 jours.
// Format .pkbk, le même que la collection Pokémon : "PKBK1" | sel (16 o) | IV (12 o) | AES-256-GCM + tag (16 o).
// Contenu : JSON compressé en gzip. Clé : PBKDF2-SHA256, 600 000 itérations.
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { supabase } from './supabase.js';

const keyOf = (password, salt) => crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256');
export function encrypt(text, password) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyOf(password, salt), iv);
  return Buffer.concat([Buffer.from('PKBK1'), salt, iv, c.update(zlib.gzipSync(text)), c.final(), c.getAuthTag()]);
}
export function decrypt(buf, password) {
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(password, buf.subarray(5, 21)), buf.subarray(21, 33));
  d.setAuthTag(buf.subarray(-16));
  return zlib.gunzipSync(Buffer.concat([d.update(buf.subarray(33, -16)), d.final()])).toString();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const password = process.env.BACKUP_PASSWORD;
  if (!password) { console.log('BACKUP_PASSWORD non défini : pas de sauvegarde.'); process.exit(0); }
  if (password.length < 12) { console.error('BACKUP_PASSWORD trop court : 12 caractères au moins.'); process.exit(1); }
  const db = supabase();
  const [items, history, wishes] = await Promise.all([db.selectAll('items?select=*&order=id'), db.selectAll('price_history?select=*&order=id'),
    db.selectAll('wishlist?select=*&order=id').catch((e) => { if (e.status === 404) return []; throw e; })]);
  const text = JSON.stringify({ app: 'collection-lego', exported_at: new Date().toISOString(), items, history, wishes });
  fs.mkdirSync('sauvegarde', { recursive: true });
  const file = `sauvegarde/collection-lego-${new Date().toISOString().slice(0, 10)}.pkbk`;
  fs.writeFileSync(file, encrypt(text, password));
  if (decrypt(fs.readFileSync(file), password) !== text) throw new Error('contrôle : le fichier relu diffère de l\'export');
  console.log(`Sauvegarde chiffrée et relue : ${items.length} lignes, ${history.length} cotes.`);
}
