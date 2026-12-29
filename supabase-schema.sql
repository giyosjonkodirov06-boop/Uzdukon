-- UzDokon SaaS — Ko'p Magazinli (Multi-Tenant) Supabase Schema
-- Supabase Dashboard -> SQL Editor -> New query -> joylab RUN bosing!

create table if not exists public.saas_shops (
  id text primary key,
  code text unique not null,
  name text not null,
  owner_name text not null,
  owner_login text not null,
  owner_password text not null,
  phone text not null default '',
  active boolean not null default true,
  expires_at text not null default '',
  low_stock_limit int not null default 5,
  created_at timestamptz not null default now()
);

create table if not exists public.saas_staff (
  id text primary key,
  shop_id text not null references public.saas_shops(id) on delete cascade,
  name text not null,
  role text not null check (role in ('admin', 'seller')),
  password text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.saas_products (
  id text primary key,
  shop_id text not null references public.saas_shops(id) on delete cascade,
  emoji text not null default '📦',
  category text not null default 'Umumiy',
  name text not null,
  unit text not null default 'dona',
  price numeric not null default 0,
  stock numeric not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.saas_income (
  id text primary key,
  shop_id text not null references public.saas_shops(id) on delete cascade,
  receipt_no text not null default '',
  product_id text,
  product_name text not null,
  unit text not null default 'dona',
  qty numeric not null default 0,
  price numeric not null default 0,
  total numeric not null default 0,
  paid_amount numeric not null default 0,
  debt_amount numeric not null default 0,
  method text not null default 'cash',
  date text not null,
  sold_at text not null default '',
  customer text not null default '',
  phone text not null default '',
  note text not null default '',
  seller_id text,
  seller_name text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.saas_expenses (
  id text primary key,
  shop_id text not null references public.saas_shops(id) on delete cascade,
  name text not null,
  qty numeric not null default 0,
  unit text not null default 'dona',
  price numeric not null default 0,
  total numeric not null default 0,
  method text not null default 'cash',
  date text not null,
  supplier text not null default '',
  note text not null default '',
  user_name text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.saas_debts (
  id text primary key,
  shop_id text not null references public.saas_shops(id) on delete cascade,
  receipt_no text not null default '',
  customer text not null,
  phone text not null default '',
  items_summary text not null default '',
  total numeric not null default 0,
  paid numeric not null default 0,
  remaining numeric not null default 0,
  date text not null,
  sold_at text not null default '',
  seller_id text,
  seller_name text not null default '',
  note text not null default '',
  payments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.saas_super_config (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Standart Super-Admin (login: superadmin, parol: super12345)
insert into public.saas_super_config (key, value)
values ('super_admin', '{"login":"superadmin","password":"super12345"}'::jsonb)
on conflict (key) do nothing;

-- RLS va ruxsatlar
alter table public.saas_shops enable row level security;
alter table public.saas_staff enable row level security;
alter table public.saas_products enable row level security;
alter table public.saas_income enable row level security;
alter table public.saas_expenses enable row level security;
alter table public.saas_debts enable row level security;
alter table public.saas_super_config enable row level security;

drop policy if exists "saas_shops_all" on public.saas_shops;
create policy "saas_shops_all" on public.saas_shops for all using (true) with check (true);
drop policy if exists "saas_staff_all" on public.saas_staff;
create policy "saas_staff_all" on public.saas_staff for all using (true) with check (true);
drop policy if exists "saas_products_all" on public.saas_products;
create policy "saas_products_all" on public.saas_products for all using (true) with check (true);
drop policy if exists "saas_income_all" on public.saas_income;
create policy "saas_income_all" on public.saas_income for all using (true) with check (true);
drop policy if exists "saas_expenses_all" on public.saas_expenses;
create policy "saas_expenses_all" on public.saas_expenses for all using (true) with check (true);
drop policy if exists "saas_debts_all" on public.saas_debts;
create policy "saas_debts_all" on public.saas_debts for all using (true) with check (true);
drop policy if exists "saas_super_config_all" on public.saas_super_config;
create policy "saas_super_config_all" on public.saas_super_config for all using (true) with check (true);

grant usage on schema public to anon, authenticated;
grant all on table public.saas_shops to anon, authenticated;
grant all on table public.saas_staff to anon, authenticated;
grant all on table public.saas_products to anon, authenticated;
grant all on table public.saas_income to anon, authenticated;
grant all on table public.saas_expenses to anon, authenticated;
grant all on table public.saas_debts to anon, authenticated;
grant all on table public.saas_super_config to anon, authenticated;

notify pgrst, 'reload schema';
