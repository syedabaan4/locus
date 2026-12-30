/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** expo-sqlite's calls on node's own SQLite, in memory. */
class SQLiteDatabase {
  private db = new DatabaseSync(":memory:");

  execSync(sql: string) {
    this.db.exec(sql);
  }
  runSync(sql: string, params: SQLInputValue[] = []) {
    const r = this.db.prepare(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  }
  getFirstSync(sql: string, params: SQLInputValue[] = []) {
    return this.db.prepare(sql).get(...params) ?? null;
  }
  getAllSync(sql: string, params: SQLInputValue[] = []) {
    return this.db.prepare(sql).all(...params);
  }
  withTransactionSync(run: () => void) {
    this.db.exec("BEGIN");
    try {
      run();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

let current: SQLiteDatabase | null = null;

/** Closing the app keeps it, as the file would be. */
export const openDatabaseSync = () => (current ??= new SQLiteDatabase());
export const wipeDatabase = () => {
  current = null;
};
