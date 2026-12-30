-- UzDokon SaaS — Xavfsizlikni kuchaytirish (1-kamchilik)
-- Supabase Dashboard -> SQL Editor -> + New query -> joylab RUN bosing!
-- Xavfsiz: mavjud do'konlar, savdolar, ombor va nasiyalarni O'CHIRMAYDI!

create extension if not exists pgcrypto;

-- 1. Mavjud ochiq parollarni bcrypt bilan shifrlash (agar hali shifrlanmagan bo'lsa)
update public.saas_shops
set owner_password = crypt(owner_password, gen_salt('bf'))
where owner_password is not null
  and owner_password not like '$2%';

update public.saas_staff
set password = crypt(password, gen_salt('bf'))
where password is not null
  and password not like '$2%';

-- Super-Admin parolini shifrlash (standart: superadmin / super12345)
insert into public.saas_super_config (key, value)
values ('super_admin', jsonb_build_object('login', 'superadmin', 'password', crypt('super12345', gen_salt('bf'))))
on conflict (key) do update
set value = case
  when coalesce(public.saas_super_config.value->>'password', '') like '$2%'
    then public.saas_super_config.value
  else jsonb_build_object(
    'login', coalesce(public.saas_super_config.value->>'login', 'superadmin'),
    'password', crypt(coalesce(public.saas_super_config.value->>'password', 'super12345'), gen_salt('bf'))
  )
end;

-- 2. Xavfsiz server-tomon LOGIN (parollar brauzerga hech qachon yuborilmaydi!)
create or replace function public.saas_login(p_login text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_pass text := coalesce(p_password, '');
  v_sup jsonb;
  v_shop public.saas_shops%rowtype;
  v_staff public.saas_staff%rowtype;
  v_today text := to_char(now() at time zone 'Asia/Tashkent', 'YYYY-MM-DD');
begin
  if v_pass = '' then
    return jsonb_build_object('ok', false, 'error', 'Parolni kiriting!');
  end if;

  -- A) Super-Admin tekshiruvi
  select value into v_sup from public.saas_super_config where key = 'super_admin' limit 1;
  if v_sup is not null and v_login <> '' and v_login = lower(btrim(coalesce(v_sup->>'login', ''))) then
    if (v_sup->>'password' like '$2%' and v_sup->>'password' = crypt(v_pass, v_sup->>'password'))
       or (v_sup->>'password' not like '$2%' and v_sup->>'password' = v_pass) then
      return jsonb_build_object(
        'ok', true,
        'mode', 'super',
        'user', jsonb_build_object('name', 'Super-Admin', 'role', 'super')
      );
    end if;
  end if;

  -- B) Magazin egasi (Admin) tekshiruvi
  if v_login <> '' then
    select * into v_shop
    from public.saas_shops
    where lower(btrim(owner_login)) = v_login
      and (
        (owner_password like '$2%' and owner_password = crypt(v_pass, owner_password))
        or (owner_password not like '$2%' and owner_password = v_pass)
      )
    limit 1;

    if found then
      if not v_shop.active then
        return jsonb_build_object('ok', false, 'error', 'Bu magazin vaqtincha bloklangan!');
      end if;
      if coalesce(v_shop.expires_at, '') <> '' and v_shop.expires_at < v_today then
        return jsonb_build_object('ok', false, 'error', 'Obuna muddati tugagan! Super-Adminga murojaat qiling.');
      end if;
      return jsonb_build_object(
        'ok', true,
        'mode', 'shop',
        'shop', (to_jsonb(v_shop) - 'owner_password'),
        'user', jsonb_build_object('id', 'owner_' || v_shop.id, 'name', v_shop.owner_name, 'role', 'admin')
      );
    end if;
  end if;

  -- C) Sotuvchi tekshiruvi
  select * into v_staff
  from public.saas_staff
  where active = true
    and (v_login = '' or lower(btrim(name)) = v_login)
    and (
      (password like '$2%' and password = crypt(v_pass, password))
      or (password not like '$2%' and password = v_pass)
    )
  limit 1;

  if found then
    select * into v_shop from public.saas_shops where id = v_staff.shop_id limit 1;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'Magazin topilmadi!');
    end if;
    if not v_shop.active then
      return jsonb_build_object('ok', false, 'error', 'Bu magazin vaqtincha bloklangan!');
    end if;
    if coalesce(v_shop.expires_at, '') <> '' and v_shop.expires_at < v_today then
      return jsonb_build_object('ok', false, 'error', 'Obuna muddati tugagan! Super-Adminga murojaat qiling.');
    end if;
    return jsonb_build_object(
      'ok', true,
      'mode', 'shop',
      'shop', (to_jsonb(v_shop) - 'owner_password'),
      'user', jsonb_build_object('id', v_staff.id, 'name', v_staff.name, 'role', v_staff.role)
    );
  end if;

  return jsonb_build_object('ok', false, 'error', 'Login yoki parol noto‘g‘ri!');
end;
$$;

-- 3. Yangi do'kon ro'yxatdan o'tishi (takrorlanmas login + shifrlangan parol)
create or replace function public.saas_register_shop(
  p_id text,
  p_code text,
  p_name text,
  p_owner_name text,
  p_owner_login text,
  p_owner_password text,
  p_phone text,
  p_expires_at text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_login text := btrim(coalesce(p_owner_login, ''));
  v_shop public.saas_shops%rowtype;
begin
  if v_login = '' or length(coalesce(p_owner_password, '')) < 8 then
    return jsonb_build_object('ok', false, 'error', 'Login va kamida 8 belgili parol kiriting!');
  end if;
  if exists (select 1 from public.saas_shops where lower(btrim(owner_login)) = lower(v_login) or lower(code) = lower(btrim(p_code))) then
    return jsonb_build_object('ok', false, 'error', 'Bu login band! Boshqa login tanlang.');
  end if;

  insert into public.saas_shops (id, code, name, owner_name, owner_login, owner_password, phone, active, expires_at, low_stock_limit)
  values (p_id, btrim(p_code), btrim(p_name), btrim(p_owner_name), v_login, crypt(p_owner_password, gen_salt('bf')), coalesce(p_phone, ''), true, coalesce(p_expires_at, ''), 5)
  returning * into v_shop;

  return jsonb_build_object('ok', true, 'shop', (to_jsonb(v_shop) - 'owner_password'));
end;
$$;

-- 4. Login bandligini xavfsiz tekshirish
create or replace function public.saas_check_login_available(p_login text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.saas_shops
    where lower(btrim(owner_login)) = lower(btrim(coalesce(p_login, '')))
       or lower(code) = lower(btrim(coalesce(p_code, '')))
  ) then
    return jsonb_build_object('available', false);
  end if;
  return jsonb_build_object('available', true);
end;
$$;

-- 5. Admin login/parolini shifrlab yangilash
create or replace function public.saas_update_owner_creds(
  p_shop_id text,
  p_owner_name text,
  p_owner_login text,
  p_new_password text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_shop public.saas_shops%rowtype;
begin
  if exists (
    select 1 from public.saas_shops
    where id <> p_shop_id and lower(btrim(owner_login)) = lower(btrim(coalesce(p_owner_login, '')))
  ) then
    return jsonb_build_object('ok', false, 'error', 'Bu login boshqa magazinda band!');
  end if;

  if coalesce(p_new_password, '') <> '' then
    if length(p_new_password) < 8 then
      return jsonb_build_object('ok', false, 'error', 'Parol kamida 8 ta belgi bo‘lsin!');
    end if;
    update public.saas_shops
    set owner_name = btrim(p_owner_name),
        owner_login = btrim(p_owner_login),
        owner_password = crypt(p_new_password, gen_salt('bf'))
    where id = p_shop_id
    returning * into v_shop;
  else
    update public.saas_shops
    set owner_name = btrim(p_owner_name),
        owner_login = btrim(p_owner_login)
    where id = p_shop_id
    returning * into v_shop;
  end if;

  return jsonb_build_object('ok', true, 'shop', (to_jsonb(v_shop) - 'owner_password'));
end;
$$;

-- 6. Xodim qo'shish/tahrirlash (shifrlangan parol)
create or replace function public.saas_save_staff(
  p_id text,
  p_shop_id text,
  p_name text,
  p_role text,
  p_password text,
  p_active boolean,
  p_is_new boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_is_new then
    if length(coalesce(p_password, '')) < 8 then
      return jsonb_build_object('ok', false, 'error', 'Parol kamida 8 ta belgi bo‘lsin!');
    end if;
    insert into public.saas_staff (id, shop_id, name, role, password, active)
    values (p_id, p_shop_id, btrim(p_name), coalesce(p_role, 'seller'), crypt(p_password, gen_salt('bf')), coalesce(p_active, true));
  else
    if coalesce(p_password, '') <> '' then
      if length(p_password) < 8 then
        return jsonb_build_object('ok', false, 'error', 'Parol kamida 8 ta belgi bo‘lsin!');
      end if;
      update public.saas_staff
      set name = btrim(p_name), active = coalesce(p_active, true), password = crypt(p_password, gen_salt('bf'))
      where id = p_id and shop_id = p_shop_id;
    else
      update public.saas_staff
      set name = btrim(p_name), active = coalesce(p_active, true)
      where id = p_id and shop_id = p_shop_id;
    end if;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- 7. Parol ustunlarini to'g'ridan-to'g'ri o'qishni yopish (RLS)
drop policy if exists "saas_super_config_all" on public.saas_super_config;
create policy "saas_super_config_deny" on public.saas_super_config for all using (false) with check (false);

-- RPC funksiyalariga ruxsat berish
grant execute on function public.saas_login(text, text) to anon, authenticated;
grant execute on function public.saas_register_shop(text, text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.saas_check_login_available(text, text) to anon, authenticated;
grant execute on function public.saas_update_owner_creds(text, text, text, text) to anon, authenticated;
grant execute on function public.saas_save_staff(text, text, text, text, text, boolean, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
