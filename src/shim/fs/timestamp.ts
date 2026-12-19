// Node's own reading of a time given to utimes and its family (lib/internal/fs/utils.js `toUnixTimestamp`): seconds as a
// number, a numeric string or a Date, answered in seconds. fs exports it as `_toUnixTimestamp`.

import { invalidArgType } from '../arg-errors.js'
import { pathText, type PathLike } from './errors.js'

/** Whether the value carries a Date's internal slot: `getTime` throws on anything else, a Proxy of a Date and a fake `Date.prototype` object included. */
function isDate (value: unknown): value is Date {
  try {
    Date.prototype.getTime.call(value)
    return true
  } catch {
    return false
  }
}

/**
 * `time` in seconds since the epoch. A negative number is "now", as Node reads it; a Date keeps its milliseconds as a
 * fraction; a string is taken as the number it spells. `name` is the argument the error names.
 */
export function toUnixTimestamp (time: unknown, name = 'time'): number {
  // The string check is Node's own: `+time == time` accepts what the number spells, '0x10' and ' 12 ' included.
  // eslint-disable-next-line eqeqeq
  if (typeof time === 'string' && +time == time as unknown) return +time
  if (Number.isFinite(time)) {
    if ((time as number) < 0) return Date.now() / 1000
    return time as number
  }
  if (isDate(time)) return Date.prototype.getTime.call(time) / 1000
  throw invalidArgType(name, 'an instance of Date or an Time in seconds', time)
}

/** The two times `utimes` and `lutimes` read, in seconds, once the path has passed Node's check: the path is looked at first, then each time. */
export function checkedTimes (path: PathLike, atime: unknown, mtime: unknown): { atime: number, mtime: number } {
  pathText(path)
  return { atime: toUnixTimestamp(atime), mtime: toUnixTimestamp(mtime) }
}
