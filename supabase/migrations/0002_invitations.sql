-- ════════════════════════════════════════════════════════════════════
-- Proje Takip — davet sistemi (v2)
--
-- Davetler "records" tablosunda kind='invitations' olarak durur (proje üyeleri
-- görür). Davet edilen kişi henüz üye olmadığı için RLS yüzünden göremez; bu
-- yüzden iki güvenli (security definer) fonksiyon:
--   get_invitation(token)    — davet bilgisini (proje adı, e-posta, rol) döner
--   accept_invitation(token) — giriş yapmış kişinin e-postası davetle eşleşiyorsa
--                              projeye üye yapar, daveti "kabul edildi" işaretler
-- Ayrıca proje yöneticileri (owner + project_manager) üyeleri yönetebilir.
--
-- Çalıştırma: Supabase → SQL Editor → tamamını yapıştır → Run. Tekrar çalıştırılabilir.
-- ════════════════════════════════════════════════════════════════════

create index if not exists records_invitation_token_idx
  on public.records ((data ->> 'token'))
  where kind = 'invitations';

create or replace function public.get_invitation(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', r.id,
    'projectId', r.project_id,
    'projectName', p.data ->> 'name',
    'email', r.data ->> 'email',
    'role', r.data ->> 'role',
    'expiresAt', r.data ->> 'expiresAt',
    'acceptedAt', r.data ->> 'acceptedAt',
    'inviterName', coalesce(pr.full_name, pr.email)
  )
  from public.records r
  join public.projects p on p.id = r.project_id
  left join public.profiles pr on pr.id = r.owner_id
  where r.kind = 'invitations' and r.data ->> 'token' = p_token
  limit 1;
$$;

create or replace function public.accept_invitation(p_token text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.records%rowtype;
  my_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  inv_role text;
begin
  if auth.uid() is null then
    raise exception 'Giriş yapılmamış';
  end if;

  select * into inv from public.records
  where kind = 'invitations' and data ->> 'token' = p_token
  limit 1;

  if not found then
    raise exception 'Davet bulunamadı';
  end if;
  if (inv.data ->> 'expiresAt') is not null and (inv.data ->> 'expiresAt')::timestamptz < now()
     and (inv.data ->> 'acceptedAt') is null then
    raise exception 'Davetin süresi dolmuş';
  end if;
  if lower(inv.data ->> 'email') <> my_email then
    raise exception 'Bu davet % adresine gönderilmiş', inv.data ->> 'email';
  end if;

  inv_role := coalesce(inv.data ->> 'role', 'viewer');
  if inv_role not in ('project_manager', 'field_engineer', 'viewer') then
    inv_role := 'viewer';
  end if;

  insert into public.project_members (project_id, user_id, role)
  values (inv.project_id, auth.uid(), inv_role)
  on conflict (project_id, user_id) do update
    set role = case when public.project_members.role = 'owner' then 'owner' else excluded.role end;

  update public.records
  set data = data || jsonb_build_object('acceptedAt', to_jsonb(now()), 'acceptedBy', auth.uid())
  where kind = 'invitations' and id = inv.id;

  return inv.project_id;
end;
$$;

grant execute on function public.get_invitation(text) to anon, authenticated;
grant execute on function public.accept_invitation(text) to authenticated;

-- Proje yöneticisi (owner veya project_manager) mi?
create or replace function public.can_manage_project(pid text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.project_members m
    where m.project_id = pid and m.user_id = auth.uid() and m.role in ('owner', 'project_manager')
  );
$$;

-- Üye yönetimi: owner + project_manager (sahibin rolü değiştirilemez / çıkarılamaz)
drop policy if exists members_write on public.project_members;
drop policy if exists members_update on public.project_members;
create policy members_update on public.project_members for update
  using (public.can_manage_project(project_id) and role <> 'owner')
  with check (public.can_manage_project(project_id) and role <> 'owner');
drop policy if exists members_delete on public.project_members;
create policy members_delete on public.project_members for delete
  using (
    (public.can_manage_project(project_id) and role <> 'owner')
    or (user_id = auth.uid() and role <> 'owner')  -- kişi projeden kendisi ayrılabilir
  );
drop policy if exists members_insert on public.project_members;
create policy members_insert on public.project_members for insert
  with check (public.is_project_owner(project_id));
