// Time zone files (TZif, version 2) written from the engine's own `Intl`: each change of a zone's offset between 1970
// and 2037, and the rule that holds after, as the footer says it.

import { lettersOf } from './zone-letters.js'

const FIRST = Date.UTC(1970, 0, 1) / 1000
const LAST = Date.UTC(2037, 11, 31) / 1000
/** No zone changes twice within this many seconds. */
const STEP = 6 * 86400

interface Type { readonly offset: number, readonly dst: boolean, readonly name: string }
interface Change { readonly at: number, readonly type: Type }

const formats = new Map<string, Intl.DateTimeFormat>()

function format (zone: string, locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale} ${zone} ${options.timeZoneName ?? ''}`
  let found = formats.get(key)
  if (found === undefined) formats.set(key, found = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }))
  return found
}

/** Seconds east of UTC at `at` (seconds since the epoch). */
function offsetAt (zone: string, at: number): number {
  // `format` costs a third of `formatToParts`, and a file asks thousands of times. In en-US with every field a number it
  // writes month, day, year, hour, minute and second, in that order.
  const [month, day, year, hour, minute, second] = format(zone, 'en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
    .format(at * 1000).match(/\d+/g)!.map(Number) as [number, number, number, number, number, number]
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000 - at
}

const numeric = (offset: number): string => {
  const size = Math.abs(offset)
  const hours = String(Math.floor(size / 3600)).padStart(2, '0')
  const minutes = Math.floor(size % 3600 / 60)
  return `${offset < 0 ? '-' : '+'}${hours}${minutes === 0 ? '' : String(minutes).padStart(2, '0')}`
}

/** The abbreviations the zone database writes in letters; a zone called otherwise is written by its offset. */
const LETTERS = new Set(('ACDT ACST ADT AEDT AEST AKDT AKST AST AWST BST CAT CDT CEST CET ChST CST EAT EDT EEST EET EST HDT HKT HST IDT IST JST KST ' +
  'MDT MSK MST NDT NST NZDT NZST PDT PKT PST SAST SST WAT WEST WET WIB WIT WITA').split(' '))

/** What the zone database calls this time of a zone: its letters of today, else those some language has, else the offset. */
function nameAt (zone: string, at: number, offset: number): string {
  const letters = lettersOf(zone)
  if (letters !== undefined) {
    const today = [Date.UTC(2025, 0, 15), Date.UTC(2025, 6, 15)].map((time) => offsetAt(zone, time / 1000))
    if (offset === Math.min(...today)) return letters[0]
    if (offset === Math.max(...today)) return letters[1]
  }
  for (const locale of ['en-US', 'en-GB', 'en-AU', 'en-IN', 'en-CA', 'en-NZ', 'en-ZA', 'ja-JP', 'en-HK']) {
    const name = format(zone, locale, { timeZoneName: 'short' }).formatToParts(at * 1000).find((each) => each.type === 'timeZoneName')?.value
    if (name !== undefined && LETTERS.has(name)) return name
    if (name === 'GMT' && offset === 0) return 'GMT'
  }
  return numeric(offset)
}

function typeAt (zone: string, at: number): Type {
  const offset = offsetAt(zone, at)
  const year = new Date(at * 1000).getUTCFullYear()
  const least = Math.min(offsetAt(zone, Date.UTC(year, 0, 1) / 1000), offsetAt(zone, Date.UTC(year, 6, 1) / 1000))
  return { offset, dst: offset > least, name: nameAt(zone, at, offset) }
}

/**
 * Something that is another number where the zone's offset is another. The computer's own zone, which is nearly always the one asked for, is read from
 * `Date`: the thousands of times a file asks for take a program's first `localtime` some 30 ms by `Intl`, and 1 to 5 so. It has whole minutes alone.
 */
function probeOf (zone: string): (at: number) => number {
  if (new Intl.DateTimeFormat().resolvedOptions().timeZone !== zone) return (at) => offsetAt(zone, at)
  return (at) => new Date(at * 1000).getTimezoneOffset()
}

function changes (zone: string): { first: Type, later: Change[] } {
  const later: Change[] = []
  const probe = probeOf(zone)
  let before = probe(FIRST)
  for (let at = FIRST; at < LAST; at += STEP) {
    const next = Math.min(at + STEP, LAST)
    const after = probe(next)
    if (after === before) continue
    let low = at
    let high = next
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2)
      if (probe(middle) === before) low = middle
      else high = middle
    }
    later.push({ at: high, type: typeAt(zone, high) })
    before = after
  }
  return { first: typeAt(zone, FIRST), later }
}

const quoted = (name: string): string => /^[A-Za-z]+$/.test(name) ? name : `<${name}>`

/** An offset as a TZ rule writes it: west of UTC is positive. */
function ruleOffset (offset: number): string {
  const size = Math.abs(offset)
  const minutes = Math.floor(size % 3600 / 60)
  return `${offset > 0 ? '-' : ''}${Math.floor(size / 3600)}${minutes === 0 ? '' : `:${String(minutes).padStart(2, '0')}`}`
}

/** `Mm.w.d/time`: the day and local time at which a change of the last year happens. */
function ruleDay (at: number, offsetBefore: number): string {
  const local = new Date((at + offsetBefore) * 1000)
  const day = local.getUTCDate()
  const month = local.getUTCMonth() + 1
  const days = new Date(Date.UTC(local.getUTCFullYear(), month, 0)).getUTCDate()
  const week = day + 7 > days ? 5 : Math.floor((day - 1) / 7) + 1
  const minutes = local.getUTCMinutes()
  const time = local.getUTCHours() === 2 && minutes === 0 ? '' : `/${local.getUTCHours()}${minutes === 0 ? '' : `:${String(minutes).padStart(2, '0')}`}`
  return `M${month}.${week}.${local.getUTCDay()}${time}`
}

function footer (first: Type, later: readonly Change[]): string {
  const [one, two] = later.slice(-2)
  const final = later.at(-1)?.type ?? first
  if (one !== undefined && two !== undefined && one.type.dst !== two.type.dst && two.at > LAST - 2 * 366 * 86400) {
    const summer = one.type.dst ? one : two
    const winter = one.type.dst ? two : one
    const extra = summer.type.offset - winter.type.offset === 3600 ? '' : ruleOffset(summer.type.offset)
    return `${quoted(winter.type.name)}${ruleOffset(winter.type.offset)}${quoted(summer.type.name)}${extra},${ruleDay(summer.at, winter.type.offset)},${ruleDay(winter.at, summer.type.offset)}`
  }
  return `${quoted(final.name)}${ruleOffset(final.offset)}`
}

function block (times: readonly number[], indices: readonly number[], types: readonly Type[]): number[] {
  const out: number[] = []
  const word = (value: number): void => { out.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255) }
  const names: number[] = []
  const starts = new Map<string, number>()
  for (const { name } of types) {
    if (starts.has(name)) continue
    starts.set(name, names.length)
    names.push(...new TextEncoder().encode(name), 0)
  }
  out.push(...new TextEncoder().encode('TZif2'), ...Array<number>(15).fill(0))
  for (const count of [0, 0, 0, times.length, types.length, names.length]) word(count)
  for (const at of times) { word(Math.floor(at / 4294967296)); word(at % 4294967296) }
  out.push(...indices)
  for (const type of types) { word(type.offset); out.push(type.dst ? 1 : 0, starts.get(type.name)!) }
  return out.concat(names)
}

function build (zone: string): Uint8Array {
  const { first, later } = changes(zone)
  const types: Type[] = [first]
  const indexOf = (type: Type): number => {
    const found = types.findIndex((each) => each.offset === type.offset && each.dst === type.dst && each.name === type.name)
    return found === -1 ? types.push(type) - 1 : found
  }
  const indices = later.map((change) => indexOf(change.type))
  // A reader of version 1 alone is given an empty first block.
  const old = block([], [], [first])
  const body = block(later.map((change) => change.at), indices, types)
  return new Uint8Array([...old, ...body, ...new TextEncoder().encode(`\n${footer(first, later)}\n`)])
}

/** Names the engine accepts but does not list. */
const ALSO = ['UTC', 'GMT', 'Etc/UTC', 'Etc/GMT', 'Asia/Kolkata', 'Asia/Kathmandu', 'Asia/Ho_Chi_Minh', 'Asia/Yangon', 'Europe/Kyiv', 'America/Nuuk', 'America/Argentina/Buenos_Aires', 'US/Eastern', 'US/Central', 'US/Mountain', 'US/Pacific']

let listed: readonly string[] | undefined

export function zoneNames (): readonly string[] {
  listed ??= [...new Set([...Intl.supportedValuesOf('timeZone'), ...ALSO])].sort()
  return listed
}

const built = new Map<string, Uint8Array>()

/** Whether there is a zone of this name, without writing its file. */
export function isZone (name: string): boolean {
  if (built.has(name)) return true
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name)) return false
  try {
    const known = new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone
    // Names are told apart by case in a file system.
    return known === name || known.toLowerCase() !== name.toLowerCase()
  } catch {
    return false
  }
}

/** The file of the zone `name`, or undefined where there is no such zone. */
export function zoneFile (name: string): Uint8Array | undefined {
  let found = built.get(name)
  if (found !== undefined) return found
  if (!isZone(name)) return undefined
  built.set(name, found = build(name))
  return found
}

/**
 * The file of a zone there is, written when it is first read. The kernel answers what else is asked of it in between, so
 * that reading every zone holds no program up for longer than one of them takes.
 */
export async function zoneData (name: string): Promise<Uint8Array> {
  if (!built.has(name)) await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  return zoneFile(name)!
}

interface Region { getTimeZones?: () => string[] | undefined, readonly timeZones?: string[] }

let tables: { countries: string, zones: string } | undefined

/** `iso3166.tab` and `zone1970.tab`: the countries of each zone. Where a zone's city lies is not known, so it says 0. */
export function zoneTable (which: 'countries' | 'zones'): string {
  if (tables === undefined) {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
    const countries: string[] = []
    const zones = new Map<string, string[]>()
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    for (const a of letters) {
      for (const b of letters) {
        const code = `${a}${b}`
        const region = new Intl.Locale(`und-${code}`) as unknown as Region
        const own = region.getTimeZones?.() ?? region.timeZones ?? []
        const name = names.of(code)
        if (name === undefined || own.length === 0) continue
        countries.push(`${code}\t${name}`)
        for (const zone of own) zones.set(zone, [...zones.get(zone) ?? [], code])
      }
    }
    tables = {
      countries: `${countries.join('\n')}\n`,
      zones: [...zones].sort(([a], [b]) => a.localeCompare(b)).map(([zone, codes]) => `${codes.join(',')}\t+0000+00000\t${zone}`).join('\n') + '\n'
    }
  }
  return tables[which]
}
