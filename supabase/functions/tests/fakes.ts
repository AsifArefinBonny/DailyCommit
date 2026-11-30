// Minimal in-memory stand-in for the subset of supabase-js used by _shared modules.
// Supports: from(t).select/insert/update/delete + eq/neq/gte/lte/lt/gt/in/is/order/limit
// + single/maybeSingle + await; rpc(name, args) via handlers.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export class FakeDb {
  tables: Record<string, Row[]> = {};
  rpcHandlers: Record<string, (args: Record<string, unknown>) => unknown> = {};
  private seq = 0;

  constructor(seed: Record<string, Row[]> = {}) {
    for (const [k, v] of Object.entries(seed)) this.tables[k] = v.map((r) => ({ ...r }));
  }

  rows(t: string): Row[] {
    return (this.tables[t] ??= []);
  }

  nextId(): string {
    this.seq++;
    return `00000000-0000-0000-0000-${String(this.seq).padStart(12, "0")}`;
  }

  from(table: string) {
    return new Query(this, table);
  }

  rpc(name: string, args: Record<string, unknown> = {}) {
    const h = this.rpcHandlers[name];
    if (!h) return Promise.resolve({ data: null, error: { message: `no rpc ${name}` } });
    try {
      return Promise.resolve({ data: h(args), error: null });
    } catch (e) {
      return Promise.resolve({ data: null, error: { message: String(e) } });
    }
  }
}

class Query {
  private filters: Filter[] = [];
  private op: "select" | "insert" | "update" | "delete" = "select";
  private payload: Row[] = [];
  private patch: Row = {};
  private orderBy?: { col: string; asc: boolean };
  private max?: number;
  private mode: "many" | "single" | "maybe" = "many";

  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string) {
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ ...r }));
    return this;
  }
  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    const list = Array.isArray(rows) ? rows : [rows];
    const keys = (opts.onConflict ?? "id").split(",");
    const touched = new Set<Row>();
    for (const r of list) {
      const existing = this.db.rows(this.table).find((x) => keys.every((k) => x[k] === r[k]));
      if (existing) {
        if (opts.ignoreDuplicates) continue;
        Object.assign(existing, r);
        touched.add(existing);
      } else {
        const row = { id: this.db.nextId(), ...r };
        this.db.rows(this.table).push(row);
        touched.add(row);
      }
    }
    // a following .select() returns only the rows written, like PostgREST's return=representation
    this.op = "select";
    this.filters = [(r) => touched.has(r)];
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.patch = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(c: string, v: unknown) {
    this.filters.push((r) => r[c] === v);
    return this;
  }
  neq(c: string, v: unknown) {
    this.filters.push((r) => r[c] !== v);
    return this;
  }
  gte(c: string, v: unknown) {
    this.filters.push((r) => String(r[c]) >= String(v));
    return this;
  }
  gt(c: string, v: unknown) {
    this.filters.push((r) => String(r[c]) > String(v));
    return this;
  }
  lte(c: string, v: unknown) {
    this.filters.push((r) => String(r[c]) <= String(v));
    return this;
  }
  lt(c: string, v: unknown) {
    this.filters.push((r) => String(r[c]) < String(v));
    return this;
  }
  in(c: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(r[c]));
    return this;
  }
  is(c: string, v: unknown) {
    this.filters.push((r) => (r[c] ?? null) === v);
    return this;
  }
  order(col: string, o: { ascending?: boolean } = {}) {
    this.orderBy = { col, asc: o.ascending !== false };
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }

  private run(): { data: unknown; error: unknown } {
    const all = this.db.rows(this.table);
    let out: Row[];
    if (this.op === "insert") {
      out = this.payload.map((r) => ({ id: r.id ?? this.db.nextId(), ...r }));
      all.push(...out);
    } else {
      out = all.filter((r) => this.filters.every((f) => f(r)));
      if (this.op === "update") out.forEach((r) => Object.assign(r, this.patch));
      if (this.op === "delete") {
        this.db.tables[this.table] = all.filter((r) => !out.includes(r));
      }
    }
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      out = [...out].sort((a, b) =>
        String(a[col]) < String(b[col]) ? (asc ? -1 : 1) : String(a[col]) > String(b[col]) ? (asc ? 1 : -1) : 0
      );
    }
    if (this.max !== undefined) out = out.slice(0, this.max);
    if (this.mode === "single") {
      return out.length === 1
        ? { data: out[0], error: null }
        : { data: null, error: { message: `expected 1 row, got ${out.length}` } };
    }
    if (this.mode === "maybe") return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }

  then<T>(resolve: (v: { data: unknown; error: unknown }) => T, reject?: (e: unknown) => T) {
    try {
      return Promise.resolve(resolve(this.run()));
    } catch (e) {
      return reject ? Promise.resolve(reject(e)) : Promise.reject(e);
    }
  }
}

// deno-lint-ignore no-explicit-any
export const asDb = (f: FakeDb) => f as any;
