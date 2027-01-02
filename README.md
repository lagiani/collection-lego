# Ma collection LEGO

Application web, installable sur téléphone, pour suivre la valeur d'une collection de sets LEGO neufs et scellés, avec quelques sets ouverts. Bâtie sur le modèle de [collection-pokemon](https://github.com/lagiani/collection-pokemon) : GitHub Pages, Supabase, relevé quotidien par GitHub Actions.

- **Recherche** : loupe de l'en-tête, sur toutes les pages.
- **Accueil** : valeur totale, plus-value, courbe, hausses et baisses, répartition.
- **Catalogue** : recherche, filtres, tri ; fiche avec historique de la cote.
- **Souhaits** avec prix cible, **opportunités** (prix en boutique livré au moins 15 % sous sa médiane de 90 jours, sans dépasser le prix conseillé ni la cote), **variations** de plus de 15 % en 7 jours, **marché 30 jours**, fiches **à compléter**.
- **Retraits proches** : sets annoncés retirés sous 3 mois et encore en vente, dans les thèmes surveillés, la collection et les souhaits.
- **Ventes** totales ou partielles, valeurs manuelles, mode discret, consultation hors ligne.
- **Données** : prix d'achat manquants à compléter dans Excel, inventaire PDF pour l'assurance, import et export CSV, sauvegarde JSON, restauration.

## Données privées
La collection et les prix d'achat sont **uniquement dans Supabase**. Ne mets jamais le CSV ni une sauvegarde JSON dans ce dépôt (`.gitignore` les bloque). Le journal du relevé, visible par tous, ne contient que des nombres de sets.

## Installation

### 1. Supabase
1. Crée un **nouveau projet**, séparé de celui de la collection Pokémon : les tables portent les mêmes noms.
2. **SQL Editor > New query** : colle tout `supabase/schema.sql`, puis **Run**.
3. Dans les réglages des clés d'API, note l'**URL du projet** et la clé **publishable** (ou anon) : elles vont dans `config.js`.
4. Note la clé **secret** (ou service_role) : elle va seulement dans les secrets GitHub, jamais dans le code ni dans une conversation.

### 2. GitHub
1. **Settings > Pages** : « Deploy from a branch », branche `main`, dossier `/ (root)`.
2. **Settings > Secrets and variables > Actions** : crée `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, et `BACKUP_PASSWORD` (12 caractères au moins, conservé ailleurs : sans lui, la sauvegarde est illisible).

### 3. Compte
1. Supabase, **Authentication > URL Configuration** : mets l'adresse GitHub Pages dans « Site URL ».
2. Ouvre l'application, « Créer mon compte », valide l'e-mail, connecte-toi.
3. **Authentication > Sign In / Providers** : désactive « Allow new users to sign up ».

### 4. Collection
1. Onglet **Données** : importe le CSV.
2. GitHub, **Actions > Relevé quotidien des prix > Run workflow** : cotes des 30 derniers jours, images et fiches. Ensuite, il tourne seul chaque matin.

## Les cotes
- Source : serveur MCP public de Brickfact (`mcp.brickfact.com`), outil `get_price_history` : estimation en euros pour des sets scellés. Ce n'est ni une offre, ni un prix de vente garanti.
- Ne pas lire les pages du site Brickfact à la place. Le service est limité en débit et sa gratuité n'est pas garantie.
- Une ligne n'est enregistrée que si la cote change. Chaque relevé relit 30 jours, donc rattrape une panne plus courte.
- **Set ouvert** (case dans « Modifier », ou état `Ouvert` dans le CSV) : la cote Brickfact est ignorée, seule la valeur saisie à la main compte.
- Une valeur manuelle l'emporte sur la cote du même jour ; la prochaine cote qui change reprend la main.
- Prix en boutique (`assess_deal`) : relevés pour les sets possédés et souhaités, et pour les sets les plus remisés des thèmes surveillés (`THEMES` dans `scripts/update-prices.js`), jamais pour tout le catalogue Brickfact. Un échec sur ces prix ne fait pas échouer le relevé.
- Si Brickfact répond « trop de requêtes », le relevé attend jusqu'à 15 minutes ; s'il échoue quand même, `rattrapage.yml` le relance plus tard dans la journée. Une tâche planifiée dans Claude prend aussi le relais le matin. Chacun vérifie d'abord avec `scripts/a-jour.js` que les prix du jour manquent.
- Le relevé échoue, et GitHub prévient, si moins de 80 % des sets sont cotés.
- Changer de source : remplacer `scripts/brickfact.js`.

## Format du CSV
`numero;nom;theme;quantite;etat;paye_unite_eur;date_achat;valeur_unite_eur;valeur_source;valeur_date`, et en option `frais_achat;date_vente;prix_vente_unite;frais_vente;notes`. Prix payé à 0 = cadeau, vide = inconnu.

## Mise à jour de la base
`supabase/schema.sql` peut être relancé en entier sans perdre de données : le faire quand une mise à jour le demande.

## Développement
`npm test` lance les tests, sans dépendance à installer. À chaque mise à jour, augmenter `APP_VERSION` (`app.js`) et `CACHE` (`sw.js`). `vendor/supabase.js` est la bibliothèque @supabase/supabase-js 2.121.0 (licence MIT).

LEGO® est une marque du groupe LEGO, qui ne sponsorise pas et n'approuve pas cette application.
