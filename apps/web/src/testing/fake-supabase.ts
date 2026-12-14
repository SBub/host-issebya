import type { SupabaseClient } from "@supabase/supabase-js";

// A scripted stand-in for the Supabase client in unit tests. Every query is recorded, and a
// handler decides its result from the table, the operation, the payload and the filters.

export type FakeCall = {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  columns?: string;
  filters: [string, unknown][];
};

export type FakeResult = { data: unknown; error: { code?: string; message: string } | null };

export type FakeHandler = (call: FakeCall) => FakeResult;

export function fakeSupabase(
  handler: FakeHandler,
  user: { id: string } | null = { id: "user" },
): { client: SupabaseClient; calls: FakeCall[] } {
  const calls: FakeCall[] = [];

  function query(table: string) {
    const call: FakeCall = { table, op: "select", filters: [] };
    let recorded = false;
    const run = (): FakeResult => {
      if (!recorded) {
        calls.push(call);
        recorded = true;
      }
      return handler(call);
    };
    const chain = {
      select: (columns?: string) => {
        call.columns = columns;
        return chain;
      },
      insert: (payload: unknown) => {
        call.op = "insert";
        call.payload = payload;
        return chain;
      },
      update: (payload: unknown) => {
        call.op = "update";
        call.payload = payload;
        return chain;
      },
      delete: () => {
        call.op = "delete";
        return chain;
      },
      eq: (column: string, value: unknown) => {
        call.filters.push([column, value]);
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => run(),
      single: async () => run(),
      then: (resolve: (value: FakeResult) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    };
    return chain;
  }

  const client = {
    from: (table: string) => query(table),
    auth: { getUser: async () => ({ data: { user } }) },
  } as unknown as SupabaseClient;
  return { client, calls };
}

export function ok(data: unknown): FakeResult {
  return { data, error: null };
}
