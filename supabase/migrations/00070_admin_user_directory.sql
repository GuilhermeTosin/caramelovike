-- Server-only administrative directory. Auth identities include accounts without profiles.
create or replace function public.admin_user_directory(
  p_search text default '', p_offset integer default 0, p_limit integer default 10
) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  with matching as (
    select u.id, u.email, u.phone as auth_phone, u.created_at, u.updated_at,
      u.last_sign_in_at, u.email_confirmed_at, u.raw_user_meta_data,
      p.name, p.bio, p.phone, p.location, p.avatar, p.role
    from auth.users u left join public.profiles p on p.id = u.id
    where coalesce(trim(p_search), '') = ''
       or position(translate(lower(trim(p_search)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') in
          translate(lower(concat_ws(' ', u.email, p.name,
            p.bio, p.phone, p.location, u.raw_user_meta_data->>'name')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) > 0
       or exists (select 1 from public.businesses b where b.owner_id = u.id
          and position(translate(lower(trim(p_search)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') in
            translate(lower(concat_ws(' ', b.name, b.city, b.state, b.country, b.country_code, b.state_code)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) > 0)
       or exists (select 1 from public.events e where e.owner_id = u.id
          and position(translate(lower(trim(p_search)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') in
            translate(lower(concat_ws(' ', e.title, e.description, e.location, e.status)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) > 0)
  ), page as (
    select * from matching order by created_at desc, id desc
    offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 50)
  )
  select jsonb_build_object(
    'total', (select count(*) from matching),
    'users', coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'email', coalesce(p.email, ''),
      'name', coalesce(p.name, p.raw_user_meta_data->>'name', ''),
      'bio', coalesce(p.bio, ''), 'phone', coalesce(p.phone, p.auth_phone, ''),
      'location', coalesce(p.location, ''), 'avatar', coalesce(p.avatar, ''),
      'role', case when p.role in ('admin', 'editor') then p.role else 'user' end, 'createdAt', coalesce(p.created_at::text, ''),
      'auth', jsonb_build_object('createdAt', coalesce(p.created_at::text, ''), 'updatedAt', coalesce(p.updated_at::text, ''),
        'lastSignInAt', coalesce(p.last_sign_in_at::text, ''), 'emailConfirmedAt', coalesce(p.email_confirmed_at::text, '')),
      'businessCount', (select count(*) from public.businesses b where b.owner_id = p.id),
      'eventCount', (select count(*) from public.events e where e.owner_id = p.id)
    ) order by p.created_at desc, p.id desc) from page p), '[]'::jsonb)
  );
$$;
revoke all on function public.admin_user_directory(text, integer, integer) from public, anon, authenticated;
grant execute on function public.admin_user_directory(text, integer, integer) to service_role;
