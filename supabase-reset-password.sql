-- UzDokon SaaS — Parolni unutdim / Tiklash (3-kamchilik)
-- Supabase Dashboard -> SQL Editor -> + New query -> joylab RUN bosing!
-- GitHub'ga yuklash SHART EMAS — faqat Supabase'da Run qilasiz.

create or replace function public.saas_reset_password(
  p_login text,
  p_new_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_pass text := coalesce(p_new_password, '');
begin
  if v_login = '' then
    return jsonb_build_object('ok', false, 'error', 'Loginni kiriting!');
  end if;
  if length(v_pass) < 8 then
    return jsonb_build_object('ok', false, 'error', 'Yangi parol kamida 8 ta belgi bo‘lsin!');
  end if;

  -- Xavfsizlik uchun Super-Admin parolini bu yerdan tiklab bo'lmaydi
  if v_login = 'superadmin' or exists (
    select 1 from public.saas_super_config
    where key = 'super_admin'
      and lower(btrim(coalesce(value->>'login', 'superadmin'))) = v_login
  ) then
    return jsonb_build_object('ok', false, 'error', 'Super-Admin parolini faqat Supabase bazasidan tiklash mumkin!');
  end if;

  -- 1) Magazin egasi (Admin)
  update public.saas_shops
  set owner_password = crypt(v_pass, gen_salt('bf'))
  where lower(btrim(owner_login)) = v_login;

  if found then
    return jsonb_build_object('ok', true, 'role', 'admin');
  end if;

  -- 2) Sotuvchi (Xodim)
  update public.saas_staff
  set password = crypt(v_pass, gen_salt('bf'))
  where lower(btrim(name)) = v_login;

  if found then
    return jsonb_build_object('ok', true, 'role', 'seller');
  end if;

  return jsonb_build_object('ok', false, 'error', 'Bunday login topilmadi!');
end;
$$;

grant execute on function public.saas_reset_password(text, text) to anon, authenticated;
notify pgrst, 'reload schema';
