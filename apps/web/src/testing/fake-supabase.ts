import type { SupabaseClient } from "@supabase/supabase-js";

// A scripted stand-in for the Supabase client in unit tests. Every query is recorded, and a
// handler decides its result from the table, the operation, the payload and the filters.

export type FakeCall = {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  columns?: string;
  // The options of select(), when given (count, head).
  selectOptions?: { count?: string; head?: boolean };
  filters: [string, unknown][];
};

// rpc() calls are recorded as table "rpc:<name>", op "select", with the args as the payload.
// storage.from(<bucket>).remove(paths) is recorded as table "storage:<bucket>", op "delete", with
// the paths as the payload.
export type FakeResult = {
  data: unknown;
  error: { code?: string; message: string } | null;
  count?: number | null;
};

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
      select: (columns?: string, options?: { count?: string; head?: boolean }) => {
        call.columns = columns;
        if (options) {
          call.selectOptions = options;
        }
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
      // Range filters are recorded as "<column> gt" / "<column> lt" (and neq as "<column> neq").
      gt: (column: string, value: unknown) => {
        call.filters.push([`${column} gt`, value]);
        return chain;
      },
      lt: (column: string, value: unknown) => {
        call.filters.push([`${column} lt`, value]);
        return chain;
      },
      neq: (column: string, value: unknown) => {
        call.filters.push([`${column} neq`, value]);
        return chain;
      },
      in: (column: string, values: unknown[]) => {
        call.filters.push([column, values]);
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
    rpc: async (name: string, args?: unknown) => {
      const call: FakeCall = { table: `rpc:${name}`, op: "select", payload: args, filters: [] };
      calls.push(call);
      return handler(call);
    },
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          const call: FakeCall = {
            table: `storage:${bucket}`,
            op: "delete",
            payload: paths,
            filters: [],
          };
          calls.push(call);
          return handler(call);
        },
      }),
    },
    auth: { getUser: async () => ({ data: { user } }) },
  } as unknown as SupabaseClient;
  return { client, calls };
}

export function ok(data: unknown): FakeResult {
  return { data, error: null };
}
