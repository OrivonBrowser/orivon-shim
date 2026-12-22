// The work of one thread in lock-stress.test.ts, the same on this module and on
// Node's: a writer that moves rows and a total together, a reader that must
// never see one without the other.

interface Database {
  exec (sql: string): void
  prepare (sql: string): { get (): unknown, run (...args: number[]): unknown }
}

export interface Tally { done: number, busy: number, torn: number, errors: string[] }

const BATCH = 20

export const SCHEMA = 'create table t (id integer primary key, body text); create index t_body on t (body); create table counter (total integer); insert into counter values (0)'

/** One statement, so one snapshot: the rows and the total it was read beside. */
const SNAPSHOT = "select (select count(*) from t) as n, (select total from counter) as total, (select count(*) from t where body like 'y%') as y"

function transaction (db: Database, round: number): void {
  db.exec('begin immediate')
  try {
    if (round % 7 === 6) db.exec(`update counter set total = total - (select count(*) from t where id % 5 = ${String(round % 5)}); delete from t where id % 5 = ${String(round % 5)}`)
    else {
      const insert = db.prepare('insert into t (body) values (?)')
      for (let i = 0; i < BATCH; i++) insert.run(i)
      db.exec(`update t set body = 'y' || hex(zeroblob(200)) where body not like 'y%'; update counter set total = total + ${String(BATCH)}`)
    }
    db.exec('commit')
  } catch (error) {
    try { db.exec('rollback') } catch { /* SQLite rolled it back itself */ }
    throw error
  }
}

export async function loop (db: Database, role: 'read' | 'write', ms: number, report: (tally: Tally) => void): Promise<void> {
  const until = Date.now() + ms
  // The writer's pages spill during a transaction, so it takes EXCLUSIVE before its commit too.
  if (role === 'write') db.exec('pragma cache_size = 4')
  for (let round = 0; Date.now() < until; round++) {
    const tally: Tally = { done: 0, busy: 0, torn: 0, errors: [] }
    try {
      if (role === 'write') transaction(db, round)
      else {
        const row = db.prepare(SNAPSHOT).get() as { n: number, total: number, y: number }
        if (row.n !== row.total || row.y !== row.total) tally.torn = 1
      }
      tally.done = 1
    } catch (error) {
      const { errcode, message } = error as { errcode?: number, message: string }
      if (((errcode ?? 0) & 0xff) === 5) tally.busy = 1
      else tally.errors.push(`${role}: ${message} (${String(errcode)})`)
    }
    report(tally)
    // A program returns to its event loop between statements.
    await new Promise((resolve) => setTimeout(resolve, role === 'write' ? 5 : 0))
  }
}
