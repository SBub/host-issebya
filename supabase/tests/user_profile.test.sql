-- public.user_profile and set_analytics_consent (issue #270): a login sets, changes and reads only
-- its own analytics choice; another user, a host of the guest's conversation, an agent run and anon
-- read nothing and write nothing.
begin;
select plan(30);
select tests.seed_two_tenants();

-- Schema ---------------------------------------------------------------------------------------
select columns_are(
  'public', 'user_profile',
  array['user_id', 'analytics_consent', 'analytics_consent_at', 'created_at'],
  'user_profile has exactly these columns (no tenant_id)'
);
select col_is_pk('public', 'user_profile', 'user_id', 'one row per login');
select throws_ok(
  $$insert into public.user_profile (user_id, analytics_consent, analytics_consent_at)
    values ('00000000-0000-0000-0000-0000000000c1', 'maybe', now())$$,
  '23514', null,
  'only granted and denied are stored'
);
select throws_ok(
  $$insert into public.user_profile (user_id, analytics_consent)
    values ('00000000-0000-0000-0000-0000000000c1', 'granted')$$,
  '23514', null,
  'a choice without its time is refused'
);
select throws_ok(
  $$insert into public.user_profile (user_id, analytics_consent_at)
    values ('00000000-0000-0000-0000-0000000000c1', now())$$,
  '23514', null,
  'a time without a choice is refused'
);

-- The login's own choice -----------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select user_id from public.user_profile$$, 'no row before the first choice');
select lives_ok($$select public.set_analytics_consent('granted')$$, 'guest X accepts');
select results_eq(
  $$select user_id, analytics_consent, analytics_consent_at from public.user_profile$$,
  $$values ('00000000-0000-0000-0000-0000000000d1'::uuid, 'granted'::text, now())$$,
  'guest X reads their choice and its time'
);

-- An older time, so the next call must move it.
select tests.clear_authentication();
update public.user_profile set analytics_consent_at = now() - interval '1 day'
  where user_id = '00000000-0000-0000-0000-0000000000d1';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok($$select public.set_analytics_consent('denied')$$, 'guest X changes to denied');
select results_eq(
  $$select analytics_consent, analytics_consent_at from public.user_profile$$,
  $$values ('denied'::text, now())$$,
  'the changed choice replaces the first, with a new time'
);

-- Invalid values -------------------------------------------------------------------------------
select throws_ok(
  $$select public.set_analytics_consent('yes')$$, '22023', null, 'another value is refused'
);
select throws_ok(
  $$select public.set_analytics_consent(null)$$, '22023', null, 'null is refused'
);

-- Direct writes --------------------------------------------------------------------------------
select throws_ok(
  $$insert into public.user_profile (user_id) values ('00000000-0000-0000-0000-0000000000d1')$$,
  '42501', null,
  'no direct insert'
);
select throws_ok(
  $$update public.user_profile set analytics_consent = 'granted'$$,
  '42501', null,
  'no direct update'
);
select throws_ok($$delete from public.user_profile$$, '42501', null, 'no direct delete');

-- Everyone else --------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty($$select user_id from public.user_profile$$, 'guest Y reads nothing');
select lives_ok($$select public.set_analytics_consent('granted')$$, 'guest Y accepts');
select results_eq(
  $$select user_id, analytics_consent from public.user_profile$$,
  $$values ('00000000-0000-0000-0000-0000000000d2'::uuid, 'granted'::text)$$,
  'guest Y sees only their own row'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$select id from public.guest where user_id = '00000000-0000-0000-0000-0000000000d1'$$,
  'owner A can read the guest row of guest X'
);
select is_empty($$select user_id from public.user_profile$$, 'but not the consent of guest X');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is_empty($$select user_id from public.user_profile$$, 'staff A reads nothing');

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is_empty($$select user_id from public.user_profile$$, 'an agent run reads nothing');
select throws_ok(
  $$select public.set_analytics_consent('granted')$$,
  '42501', null,
  'an agent run has no login, so it cannot set a choice'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select user_id from public.user_profile$$, '42501', null, 'anon cannot read the table'
);
select throws_ok(
  $$select public.set_analytics_consent('granted')$$, '42501', null, 'anon cannot call the RPC'
);
select throws_ok(
  $$insert into public.user_profile (user_id) values ('00000000-0000-0000-0000-0000000000c1')$$,
  '42501', null,
  'anon cannot insert'
);

-- True state and cascade, as postgres ----------------------------------------------------------
select tests.clear_authentication();
select is(
  (select analytics_consent from public.user_profile
    where user_id = '00000000-0000-0000-0000-0000000000d1'),
  'denied',
  'the choice of guest X is unchanged by the others'
);
select is(
  (select count(*) from public.user_profile
    where user_id in ('00000000-0000-0000-0000-0000000000d1',
                      '00000000-0000-0000-0000-0000000000d2')),
  2::bigint,
  'one row per login that chose'
);
delete from auth.users where id = '00000000-0000-0000-0000-0000000000d1';
select is_empty(
  $$select user_id from public.user_profile
    where user_id = '00000000-0000-0000-0000-0000000000d1'$$,
  'deleting the login deletes its profile'
);
select isnt_empty(
  $$select user_id from public.user_profile
    where user_id = '00000000-0000-0000-0000-0000000000d2'$$,
  'and no other one'
);

select * from finish();
rollback;
