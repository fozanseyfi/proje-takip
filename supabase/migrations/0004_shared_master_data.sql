-- ════════════════════════════════════════════════════════════════════
-- Proje Takip — birlikte çalışılan projelerde ortak ana veri (master data)
--
-- Personel ve makine havuzu kayıtları bir kullanıcıya aittir (records.project_id = null).
-- Ortak projelerde herkesin aynı havuzla çalışabilmesi için:
--   OKUMA : aynı projede üye olunan herkesin personel / makine kayıtları görünür
--   YAZMA : görüntüleyici olmayan bir rolle aynı projede bulunulan kişilerin
--           personel / makine kayıtları eklenebilir, düzenlenebilir, silinebilir
-- Kendi eklediği kayıt yine kendisine aittir; projedeki diğer herkese de görünür.
--
-- 0003_shared_pools.sql'in yerine geçer (onu çalıştırmadıysanız gerek yok).
-- Çalıştırma: Supabase → SQL Editor → tamamını yapıştır → Run. Tekrar çalıştırılabilir.
-- ════════════════════════════════════════════════════════════════════

-- Ortak bir projede birlikte üye miyiz?
create or replace function public.shares_project_with(other uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members a
    join public.project_members b on a.project_id = b.project_id
    where a.user_id = auth.uid() and b.user_id = other
  );
$$;

-- Ortak bir projede, görüntüleyici olmayan bir rolle birlikte miyiz?
create or replace function public.can_edit_shared_with(other uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members a
    join public.project_members b on a.project_id = b.project_id
    where a.user_id = auth.uid() and a.role <> 'viewer' and b.user_id = other
  );
$$;

-- records — okuma
drop policy if exists records_select on public.records;
create policy records_select on public.records for select using (
  (project_id is not null and public.is_project_member(project_id))
  or (project_id is null and owner_id = auth.uid())
  or (project_id is null and kind in ('personnelMaster', 'machinesMaster') and public.shares_project_with(owner_id))
);

-- records — ekleme (kendi adına; proje kayıtları için düzenleme yetkisi)
drop policy if exists records_insert on public.records;
create policy records_insert on public.records for insert with check (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
);

-- records — güncelleme
drop policy if exists records_update on public.records;
create policy records_update on public.records for update using (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
  or (project_id is null and kind in ('personnelMaster', 'machinesMaster') and public.can_edit_shared_with(owner_id))
) with check (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
  or (project_id is null and kind in ('personnelMaster', 'machinesMaster') and public.can_edit_shared_with(owner_id))
);

-- records — silme
drop policy if exists records_delete on public.records;
create policy records_delete on public.records for delete using (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
  or (project_id is null and kind in ('personnelMaster', 'machinesMaster') and public.can_edit_shared_with(owner_id))
);
