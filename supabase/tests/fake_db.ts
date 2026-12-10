// As much of the database, in memory, as Siri's and the widget's requests use
// (functions/_shared/keys.ts): rows found or changed by their columns, in tables that can
// be made not to answer.
type Row = Record<string, unknown>;
type Answer = { data: unknown; error: Error | null };

export async function keyHash(key: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class FakeDb {
  failing = new Set<string>(); // tables and functions that don't answer
  constructor(public rows: Record<string, Row[]>, private sub: string) {}

  private answer(what: string, data: unknown): Answer {
    return this.failing.has(what) ? { data: null, error: new Error('no answer') } : { data, error: null };
  }

  // deno-lint-ignore no-explicit-any
  get client(): any {
    return {
      from: (table: string) => new Query((find, change) => {
        const found = (this.rows[table] || []).filter(find);
        if (change && !this.failing.has(table)) for (const row of found) Object.assign(row, change);
        return this.answer(table, found);
      }),
      rpc: (name: string) => Promise.resolve(this.answer(name, this.sub)),
    };
  }
}

class Query implements PromiseLike<Answer> {
  private tests: ((row: Row) => boolean)[] = [];
  private change: Row | null = null;
  constructor(private run: (find: (row: Row) => boolean, change: Row | null) => Answer) {}
  select() { return this; }
  update(change: Row) { this.change = change; return this; }
  eq(column: string, value: unknown) { this.tests.push((row) => row[column] === value); return this; }
  in(column: string, values: unknown[]) { this.tests.push((row) => values.includes(row[column])); return this; }
  private get(): Answer { return this.run((row) => this.tests.every((test) => test(row)), this.change); }
  maybeSingle(): Promise<Answer> {
    const { data, error } = this.get();
    return Promise.resolve({ data: error ? null : (data as Row[])[0] || null, error });
  }
  // deno-lint-ignore no-explicit-any
  then(done: any, failed?: any): any { return Promise.resolve(this.get()).then(done, failed); }
}
