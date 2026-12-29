// What a database's lock folder has to hold for the record locks that programs have on it. SQLite's own places: 512 bytes of the
// database from 1 GiB on, and nine of the write-ahead log's index, `<database>-shm`.

import { Lock, type Range } from '../locks.js'

const PENDING = 0x40000000n
const RESERVED = PENDING + 1n
const SHARED = PENDING + 2n
const DATABASE_END = PENDING + 512n

/** The index's bytes: the writer's, the checkpointer's, the recovery's, five read marks, and the one each connection holds while it has the index. */
const WRITE = 120n
const CHECKPOINT = 121n
const RECOVER = 122n
const READ = 123n
const READ_END = 128n
const OPEN = 128n
const INDEX_END = 129n

export const INDEX = '-shm'

type Bytes = Pick<Range, 'start' | 'end'>

export const ofDatabase = ({ start, end }: Bytes): boolean => start >= PENDING && end <= DATABASE_END
export const ofIndex = ({ start, end }: Bytes): boolean => start >= WRITE && end <= INDEX_END

const meets = (range: Bytes, from: bigint, to = from + 1n): boolean => range.start < to && from < range.end
const has = (ranges: readonly Range[], type: Range['type'], from: bigint, to?: bigint): boolean => ranges.some((range) => range.type === type && meets(range, from, to))

export interface Need {
  /** A connection has the log's index open: the realm's mark then stands for read transactions, and no more for connections. */
  readonly logged: boolean
  /** The realm's mark. */
  readonly reads: boolean
  /** The writers' mutex. */
  readonly writes: boolean
  /** RESERVED is said: a write, and not the playing back of a journal. */
  readonly reserved: boolean
  /** New readers of other realms are kept out. */
  readonly pending: boolean
  /** No other realm reads. */
  readonly alone: boolean
}

/** Whether `wanted` begins a read of the log. */
export const beginsRead = (wanted: { readonly type: number } & Bytes): boolean => wanted.type === Lock.READ && meets(wanted, READ, READ_END)

/** Whether `wanted` is of the making of an index, and whether it is of RESERVED. */
export const recovers = (wanted: Bytes): boolean => meets(wanted, RECOVER)
export const saysReserved = (wanted: Bytes): boolean => meets(wanted, RESERVED)

/** `writing` says that the family holds the writers' mutex already. */
export function needOf (database: readonly Range[], index: readonly Range[], writing: boolean): Need {
  const logged = has(index, Lock.READ, OPEN) || has(index, Lock.WRITE, OPEN)
  const exclusive = has(database, Lock.WRITE, SHARED, DATABASE_END)
  const reserved = has(database, Lock.WRITE, RESERVED)
  const pending = has(database, Lock.WRITE, PENDING)
  const remakes = has(index, Lock.WRITE, RECOVER)
  // The writer's lock without a read of the same owner is taken to make the index again, which is the family's own. A writer lets
  // its read go and takes another where it starts the log anew, and stays one.
  const writesLog = writing ? has(index, Lock.WRITE, WRITE) : index.some((range) => range.type === Lock.WRITE && meets(range, WRITE) &&
    index.some((other) => other.owner === range.owner && other.type === Lock.READ && meets(other, READ, READ_END)))
  const copies = has(index, Lock.WRITE, CHECKPOINT) && !remakes
  const overDatabase = has(index, Lock.WRITE, READ)
  // One of the others alone is a reader that moves a mark.
  const restarts = [1n, 2n, 3n, 4n].every((mark) => has(index, Lock.WRITE, READ + mark))
  const readsLog = has(index, Lock.READ, READ, READ_END)
  const locked = database.some((range) => meets(range, PENDING, DATABASE_END))
  const alone = exclusive || overDatabase || restarts
  return {
    logged,
    reads: (logged ? readsLog || exclusive : locked) || remakes || has(index, Lock.WRITE, WRITE) || copies,
    writes: reserved || pending || exclusive || writesLog || copies || overDatabase || restarts,
    reserved: reserved || writesLog || copies,
    pending: pending || alone,
    alone
  }
}
