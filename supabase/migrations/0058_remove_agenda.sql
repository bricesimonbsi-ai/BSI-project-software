-- Suppression complète du module Agenda (0048/0051) : page, partage et données associées ne sont
-- plus utilisés dans l'application. Retire les policies additives posées sur people/profiles pour
-- cet accès partagé, les tables elles-mêmes, et la fonction d'accès dédiée — puis redéfinit
-- handle_new_user (0001) sans le rattachement des invitations d'agenda en attente, devenu sans
-- objet une fois agenda_collaborators supprimée.

drop policy if exists "people_select_via_agenda_access" on public.people;
drop policy if exists "profiles_select_agenda_owner" on public.profiles;

drop table if exists public.agenda_event_participants;
drop table if exists public.agenda_events;
drop table if exists public.agenda_collaborators;

drop function if exists public.has_agenda_access(uuid, uuid, boolean);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  admin_exists boolean;
begin
  select exists(select 1 from public.profiles where is_admin) into admin_exists;

  insert into public.profiles (id, email, display_name, is_admin)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)),
    not admin_exists
  );

  update public.project_collaborators
  set user_id = new.id
  where user_id is null and lower(email) = lower(new.email);

  return new;
exception when undefined_table then
  return new;
end;
$$;
