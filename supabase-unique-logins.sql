-- UzDokon SaaS — Barcha do'konlar bo'yicha TAKRORLANMAS login (2-kamchilik)
-- Supabase Dashboard -> SQL Editor -> + New query -> joylab RUN bosing!
-- GitHub'ga yuklash SHART EMAS — faqat Supabase'da Run qilasiz.

-- Yordamchi: login hamma joyda (Super-Admin, Adminlar, Sotuvchilar) bandligini tekshirish
create or replace function public.saas_is_login_taken(
  p_login text,
  p_exclude_shop_id text default null,
  p_exclude_staff_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
begin
  if v_login = '' then
    return true;
  end if;

  -- Super-Admin logini bilan bir xil bo'lmasin
  if exists (
    select 1 from public.saas_super_config
    where key = 'super_admin'
      and lower(btrim(coalesce(value->>'login', 'superadmin'))) = v_login
  ) or v_login = 'superadmin' then
    return true;
  end if;

  -- Do'kon egalari (Adminlar) orasida tekshirish
  if exists (
    select 1 from public.saas_shops
    where lower(btrim(owner_login)) = v_login
      and (p_exclude_shop_id is null or id <> p_exclude_shop_id)
  ) then
    return true;
  end if;

  -- Barcha do'konlardagi sotuvchilar orasida tekshirish
  if exists (
    select 1 from public.saas_staff
    where lower(btrim(name)) = v_login
      and (p_exclude_staff_id is null or id <> p_exclude_staff_id)
  ) then
    return true;
  end if;

  return false;
end;
$$;

-- 1. Login bandligini tekshirish (ro'yxatdan o'tishda)
create or replace function public.saas_check_login_available(p_login text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.saas_is_login_taken(p_login, null, null) then
    return jsonb_build_object('available', false);
  end if;
  if exists (select 1 from public.saas_shops where lower(code) = lower(btrim(coalesce(p_code, '')))) then
    return jsonb_build_object('available', false);
  end if;
  return jsonb_build_object('available', true);
end;
$$;

-- 2. Yangi do'kon ro'yxatdan o'tishi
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
  if public.saas_is_login_taken(v_login, null, null)
     or exists (select 1 from public.saas_shops where lower(code) = lower(btrim(coalesce(p_code, '')))) then
    return jsonb_build_object('ok', false, 'error', 'Bu login band! Boshqa login tanlang.');
  end if;

  insert into public.saas_shops (id, code, name, owner_name, owner_login, owner_password, phone, active, expires_at, low_stock_limit)
  values (p_id, btrim(p_code), btrim(p_name), btrim(p_owner_name), v_login, crypt(p_owner_password, gen_salt('bf')), coalesce(p_phone, ''), true, coalesce(p_expires_at, ''), 5)
  returning * into v_shop;

  return jsonb_build_object('ok', true, 'shop', (to_jsonb(v_shop) - 'owner_password'));
end;
$$;

-- 3. Admin login/parolini yangilash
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
  if public.saas_is_login_taken(p_owner_login, p_shop_id, null) then
    return jsonb_build_object('ok', false, 'error', 'Bu login band! Boshqa login tanlang.');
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

-- 4. Sotuvchi qo'shish/tahrirlash (barcha do'konlar bo'yicha takrorlanmas!)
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
declare
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' then
    return jsonb_build_object('ok', false, 'error', 'Sotuvchi loginini kiriting!');
  end if;

  if public.saas_is_login_taken(v_name, null, case when p_is_new then null else p_id end) then
    return jsonb_build_object('ok', false, 'error', 'Bu login band! Boshqa login kiriting (masalan: ali_01).');
  end if;

  if p_is_new then
    if length(coalesce(p_password, '')) < 8 then
      return jsonb_build_object('ok', false, 'error', 'Parol kamida 8 ta belgi bo‘lsin!');
    end if;
    insert into public.saas_staff (id, shop_id, name, role, password, active)
    values (p_id, p_shop_id, v_name, coalesce(p_role, 'seller'), crypt(p_password, gen_salt('bf')), coalesce(p_active, true));
  else
    if coalesce(p_password, '') <> '' then
      if length(p_password) < 8 then
        return jsonb_build_object('ok', false, 'error', 'Parol kamida 8 ta belgi bo‘lsin!');
      end if;
      update public.saas_staff
      set name = v_name, active = coalesce(p_active, true), password = crypt(p_password, gen_salt('bf'))
      where id = p_id and shop_id = p_shop_id;
    else
      update public.saas_staff
      set name = v_name, active = coalesce(p_active, true)
      where id = p_id and shop_id = p_shop_id;
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

grant execute on function public.saas_is_login_taken(text, text, text) to anon, authenticated;
grant execute on function public.saas_check_login_available(text, text) to anon, authenticated;
grant execute on function public.saas_register_shop(text, text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.saas_update_owner_creds(text, text, text, text) to anon, authenticated;
grant execute on function public.saas_save_staff(text, text, text, text, text, boolean, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
