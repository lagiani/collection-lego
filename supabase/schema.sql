-- Collection LEGO : schéma de la base Supabase (relançable sans risque).
-- À exécuter dans un projet Supabase SÉPARÉ de celui de la collection Pokémon : les tables portent les mêmes noms.
-- Supabase > SQL Editor > New query : coller tout, puis Run.

-- 1. Tables. Un set est neuf et scellé, sauf si « opened » est vrai.
create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  set_number text not null check (set_number ~ '^[0-9]{3,9}$'),
  name text not null,
  theme text,
  quantity integer not null default 1 check (quantity > 0),
  purchase_price numeric(10,2) check (purchase_price >= 0),  -- unitaire ; 0 = cadeau, vide = inconnu
  purchase_fees numeric(10,2) check (purchase_fees >= 0),    -- pour toute la ligne (port, commission)
  purchase_date date,
  sold_date date,
  sold_price numeric(10,2) check (sold_price >= 0),          -- unitaire
  sold_fees numeric(10,2) check (sold_fees >= 0),
  notes text,
  -- Fiche du set, complétée par le relevé
  pieces integer,
  release_year integer,
  retirement text,
  rrp numeric(10,2),
  image_url text,
  details_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Set ouvert : la cote Brickfact (sets scellés) ne s'applique pas, seule une valeur manuelle compte
alter table public.items add column if not exists opened boolean not null default false;
-- Prix en boutique du jour (livré), prix habituel (médiane de 90 jours), complétés par le relevé
alter table public.items add column if not exists shop_price numeric(10,2);
alter table public.items add column if not exists shop_usual numeric(10,2);
alter table public.items add column if not exists shop_name text;
alter table public.items add column if not exists shop_url text;
alter table public.items add column if not exists shop_at timestamptz;
create index if not exists items_user_idx on public.items (user_id);

create or replace function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items for each row execute function public.touch_updated_at();

create table if not exists public.price_history (
  id bigint generated always as identity primary key,
  item_id uuid not null references public.items (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date date not null default current_date,
  value numeric(10,2) not null check (value >= 0),
  source text not null check (source in ('brickfact', 'manuel')),
  unique (item_id, date, source)
);
create index if not exists price_history_user_date_idx on public.price_history (user_id, date);

-- Souhaits : le numéro et le prix cible sont saisis, le reste est complété par le relevé
create table if not exists public.wishlist (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  set_number text not null check (set_number ~ '^[0-9]{3,9}$'),
  name text,
  target_price numeric(10,2) check (target_price >= 0),
  notes text,
  pieces integer,
  release_year integer,
  retirement text,
  rrp numeric(10,2),
  image_url text,
  details_at timestamptz,
  value numeric(10,2),
  shop_price numeric(10,2),
  shop_usual numeric(10,2),
  shop_name text,
  shop_url text,
  shop_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, set_number)
);

-- Décotes du jour dans les thèmes surveillés (scripts/update-prices.js). Aucune donnée personnelle.
-- seen_at est le même pour toutes les lignes d'un relevé : l'application n'affiche que le dernier.
create table if not exists public.deals (
  set_number text primary key,
  theme text not null,
  name text not null,
  pieces integer,
  release_year integer,
  retirement text,
  rrp numeric(10,2),
  image_url text,
  shop_price numeric(10,2),
  shop_usual numeric(10,2),
  shop_name text,
  shop_url text,
  shop_at timestamptz,
  seen_at timestamptz not null
);

-- Retrait de la vente annoncé : dernier jour du mois donné par Brickfact, souvent une estimation
alter table public.items add column if not exists retire_on date;
alter table public.items add column if not exists retire_estimate boolean;
alter table public.wishlist add column if not exists retire_on date;
alter table public.wishlist add column if not exists retire_estimate boolean;
alter table public.deals add column if not exists retire_on date;
alter table public.deals add column if not exists retire_estimate boolean;

-- 2. Valeur actuelle : ligne la plus récente ; le même jour, la valeur manuelle l'emporte
create or replace view public.item_values with (security_invoker = true) as
  select distinct on (ph.item_id) ph.item_id, ph.value, ph.date, ph.source
  from public.price_history ph join public.items i on i.id = ph.item_id
  where ph.source = 'manuel' or not i.opened
  order by ph.item_id, ph.date desc, (ph.source = 'manuel') desc;

-- 3. Valeur totale dans le temps : un set compte de sa date d'achat à sa date de vente
create or replace function public.collection_history(p_from date, p_step integer default 1)
returns table (d date, total numeric) language sql stable security invoker set search_path = '' as $$
  select g::date, coalesce(sum(i.quantity * p.value), 0)
  from (
    select generate_series(current_date::timestamp, p_from::timestamp, make_interval(days => -greatest(p_step, 1))) as g
  ) days
  left join public.items i
    on (i.purchase_date is null or i.purchase_date <= g::date) and (i.sold_date is null or i.sold_date > g::date)
  left join lateral (
    select ph.value from public.price_history ph
    where ph.item_id = i.id and ph.date <= g::date and (ph.source = 'manuel' or not i.opened)
    order by ph.date desc, (ph.source = 'manuel') desc limit 1
  ) p on true
  group by g order by g;
$$;

-- 4. Sécurité : chacun ne voit et ne modifie que ses propres données
alter table public.items enable row level security;
alter table public.price_history enable row level security;
drop policy if exists "items_proprietaire" on public.items;
create policy "items_proprietaire" on public.items for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "prix_proprietaire" on public.price_history;
create policy "prix_proprietaire" on public.price_history for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.items i where i.id = item_id and i.user_id = (select auth.uid())));

alter table public.wishlist enable row level security;
drop policy if exists "souhaits_proprietaire" on public.wishlist;
create policy "souhaits_proprietaire" on public.wishlist for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.deals enable row level security;
drop policy if exists "decotes_lecture" on public.deals;
create policy "decotes_lecture" on public.deals for select to authenticated using (true);

-- 5. Droits des rôles de l'API : rien pour les visiteurs non connectés
grant usage on schema public to authenticated, service_role;
revoke all on public.deals from anon, authenticated;
grant select on public.deals to authenticated;
grant select, insert, update, delete on public.deals to service_role;
revoke all on public.items, public.wishlist, public.price_history, public.item_values from anon;
revoke execute on function public.collection_history(date, integer) from public, anon;
grant select, insert, update, delete on public.items, public.wishlist, public.price_history to authenticated, service_role;
grant select on public.item_values to authenticated, service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
grant execute on function public.collection_history(date, integer) to authenticated, service_role;
