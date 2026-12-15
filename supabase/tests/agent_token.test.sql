-- The agent token (D4, option 1, narrowed per conversation in issue #32): a JWT with role
-- authenticated, top-level tenant_id and conversation_id claims and no sub. It reads and writes
-- only its own tenant's rows, in every table, and a user token can never act as an agent. A token
-- without conversation_id reads only the tenant-wide tables.
begin;
select plan(19);
select tests.seed_two_tenants();

-- Every tenant table, in one sweep ------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000b')$$,
  'agent A sees no row of tenant B in any table'
);
select set_eq(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  array[
    'tenant', 'property', 'property_unit', 'conversation', 'message', 'message_turn', 'kb_document',
    'guest_memory', 'unanswered_question'
  ],
  'agent A sees its own tenant in every table it needs, and never tenant_member'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  'agent B sees no row of tenant A in any table'
);
select set_eq(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000b')$$,
  array[
    'tenant', 'property', 'property_unit', 'conversation', 'message', 'message_turn', 'kb_document',
    'guest_memory', 'unanswered_question'
  ],
  'agent B sees its own tenant in every table it needs, and never tenant_member'
);

-- A tenant-only token (no conversation_id) reads the host's facts, never a thread.
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select set_eq(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  array['tenant', 'property', 'property_unit', 'kb_document'],
  'a tenant-only agent token sees tenant, property, property_unit and kb_document only'
);
select is_empty($$select id from public.guest$$, 'a tenant-only agent token sees no guest');

select tests.authenticate_as_anon();
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  'anon sees no row of tenant A in any table'
);
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000b')$$,
  'anon sees no row of tenant B in any table'
);
select is_empty($$select id from public.guest$$, 'anon sees no guest');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000b')$$,
  'guest X sees no row of tenant B in any table'
);

-- The agent never writes the M0.1 tables -----------------------------------------------------
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select is_empty(
  $$update public.tenant set name = 'Agent rename'
    where id = '00000000-0000-0000-0000-00000000000a' returning id$$,
  'agent A updating its tenant affects no row'
);
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone)
    values ('00000000-0000-0000-0000-00000000000a', 'Agent property', 'Europe/Lisbon')$$,
  '42501', null,
  'agent A cannot insert a property'
);
select is_empty(
  $$update public.property set name = 'Agent edit'
    where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'agent A updating property A affects no row'
);
select throws_ok(
  $$select public.create_tenant('Agent tenant')$$,
  '42501', null,
  'agent A cannot create a tenant (no sub)'
);

-- A user token never acts as an agent --------------------------------------------------------
-- Owner B's token with a forged top-level tenant_id claim for tenant A.
select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '00000000-0000-0000-0000-0000000000b1',
    'role', 'authenticated',
    'tenant_id', '00000000-0000-0000-0000-00000000000a'
  )::text,
  true
);
select set_config('role', 'authenticated', true);
select is_empty(
  $$select id from public.conversation where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'a user token with a tenant_id claim does not see that tenant''s conversations'
);
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  'a user token with a tenant_id claim sees no row of that tenant in any table'
);
select ok(
  (select private.agent_tenant_id()) is null,
  'private.agent_tenant_id() ignores the claim when sub is present'
);

-- A token with neither sub nor tenant_id.
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  'a token with no sub and no tenant_id sees no row of tenant A'
);
select is_empty(
  $$select id from public.guest$$,
  'a token with no sub and no tenant_id sees no guest'
);

select tests.clear_authentication();
select * from finish();
rollback;
