// Le relevé du matin est-il déjà fait, d'où qu'il ait été lancé ? Affiche « oui » ou « non ».
// Les prix en boutique sont relevés après les cotes : leur date prouve que les cotes sont passées.
import { supabase } from './supabase.js';

const since = process.argv[2] ?? `${new Date().toISOString().slice(0, 10)}T04:00:00Z`;
const rows = await supabase().selectAll(`items?select=id&sold_date=is.null&shop_at=gte.${since}&order=id`);
console.log(rows.length ? 'oui' : 'non');
