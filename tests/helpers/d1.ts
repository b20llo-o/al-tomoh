import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/*
 * A minimal D1Database implementation over Node's built-in SQLite, loaded
 * with the real migrations — so tests exercise the exact SQL the Worker runs.
 */

type Value = string | number | null;

class Statement {
  constructor(
    private db: DatabaseSync,
    private sql: string,
    private params: Value[] = []
  ) {}
  bind(...params: Value[]) {
    return new Statement(this.db, this.sql, params);
  }
  private prepared() {
    return this.db.prepare(this.sql);
  }
  async all<T>() {
    return { results: this.prepared().all(...this.params) as T[], success: true, meta: {} };
  }
  async first<T>() {
    return (this.prepared().get(...this.params) as T | undefined) ?? null;
  }
  async run() {
    const r = this.prepared().run(...this.params);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  runSync() {
    return this.prepared().run(...this.params);
  }
}

export function createTestD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  const dir = join(process.cwd(), "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(dir, file), "utf8"));
  }
  const d1 = {
    prepare: (sql: string) => new Statement(db, sql),
    async batch(statements: Statement[]) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return { d1: d1 as unknown as D1Database, raw: db };
}
