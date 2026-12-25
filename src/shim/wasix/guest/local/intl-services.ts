// What a program may ask of Intl, by number (intl.ts): the services it may open an object of, and the operations that
// answer a text. A number is never reused: a program built long ago asks by the ones it was built with.

export interface Service {
  open (locales: string[], options: object): object
  supported (locales: string[], options: object): string[]
}

/** An operation that answers a text: on an object of one of the services `of` names, or on none (`handle` is then a number of its own). */
export type Text =
  | { readonly of?: undefined, readonly answer: (given: string, handle: number) => string }
  | { readonly of: readonly number[], readonly answer: (given: string, object: never) => string }

/** What TypeScript's library does not know of Intl yet. */
interface Newer {
  readonly DurationFormat: new (locales: string[], options: object) => object
  supportedLocalesOf (locales: string[], options: object): string[]
}
const DurationFormat = (Intl as unknown as Newer).DurationFormat as unknown as (new (locales: string[], options: object) => object) & Pick<Newer, 'supportedLocalesOf'>

export const Kind = {
  COLLATOR: 1, NUMBER_FORMAT: 2, DATE_TIME_FORMAT: 3, PLURAL_RULES: 4, RELATIVE_TIME_FORMAT: 5, LIST_FORMAT: 6,
  DISPLAY_NAMES: 7, SEGMENTER: 8, DURATION_FORMAT: 9,
  /** Not opened by its number: SEGMENT makes one of a Segmenter and a text. */
  SEGMENTS: 10
} as const

export const SERVICES: Readonly<Record<number, Service>> = {
  [Kind.COLLATOR]: { open: (l, o) => new Intl.Collator(l, o), supported: (l, o) => Intl.Collator.supportedLocalesOf(l, o) },
  [Kind.NUMBER_FORMAT]: { open: (l, o) => new Intl.NumberFormat(l, o), supported: (l, o) => Intl.NumberFormat.supportedLocalesOf(l, o) },
  [Kind.DATE_TIME_FORMAT]: { open: (l, o) => new Intl.DateTimeFormat(l, o), supported: (l, o) => Intl.DateTimeFormat.supportedLocalesOf(l, o) },
  [Kind.PLURAL_RULES]: { open: (l, o) => new Intl.PluralRules(l, o), supported: (l, o) => Intl.PluralRules.supportedLocalesOf(l, o) },
  [Kind.RELATIVE_TIME_FORMAT]: { open: (l, o) => new Intl.RelativeTimeFormat(l, o), supported: (l, o) => Intl.RelativeTimeFormat.supportedLocalesOf(l, o) },
  [Kind.LIST_FORMAT]: { open: (l, o) => new Intl.ListFormat(l, o), supported: (l, o) => Intl.ListFormat.supportedLocalesOf(l, o) },
  [Kind.DISPLAY_NAMES]: { open: (l, o) => new Intl.DisplayNames(l, o as Intl.DisplayNamesOptions), supported: (l, o) => Intl.DisplayNames.supportedLocalesOf(l, o) },
  [Kind.SEGMENTER]: { open: (l, o) => new Intl.Segmenter(l, o), supported: (l, o) => Intl.Segmenter.supportedLocalesOf(l, o) },
  [Kind.DURATION_FORMAT]: { open: (l, o) => new DurationFormat(l, o), supported: (l, o) => DurationFormat.supportedLocalesOf(l, o) }
}

/**
 * The arguments of a method, as a program writes them: a JSON list of texts and numbers, `null` for undefined,
 * `{"n":"NaN"}` for a number JSON has no word for, `{"b":"12"}` for a BigInt, `{"l":{"0":"a"}}` for a list of texts and
 * `{"o":{...}}` for an object.
 */
type Argument = string | number | null | { readonly n: string } | { readonly b: string } | { readonly l: Record<string, string> } | { readonly o: object }

function argument (given: Argument): unknown {
  if (given === null) return undefined
  if (typeof given !== 'object') return given
  if ('n' in given) return Number(given.n)
  if ('b' in given) return BigInt(given.b)
  return 'l' in given ? Object.values(given.l) : given.o
}

const FORMATS = [Kind.NUMBER_FORMAT, Kind.DATE_TIME_FORMAT, Kind.RELATIVE_TIME_FORMAT, Kind.LIST_FORMAT, Kind.DURATION_FORMAT]
const RANGES = [Kind.NUMBER_FORMAT, Kind.DATE_TIME_FORMAT]

type Method = (...args: unknown[]) => unknown

/** An operation that calls one method of an object with a program's arguments. */
function method<T> (of: readonly number[], call: (object: T, args: unknown[]) => unknown, write: (value: unknown) => string): Text {
  return { of, answer: (given: string, object: never) => write(call(object, (JSON.parse(given) as Argument[]).map(argument))) }
}
/** Undefined, which only `DisplayNames.of` answers, is the empty text. */
const plain = (value: unknown): string => value === undefined ? '' : value as string
const listed = (value: unknown): string => JSON.stringify(value) ?? ''

/** The languages whose capitals and small letters are not everybody's, by the number a program names them with. */
const CASED = ['az', 'el', 'lt', 'tr'] as const

/** The most pieces of a text one FROM answers. */
const MOST_PIECES = 128
/** Where the last walk over a text stands, so that the next FROM goes on and does not search its place. */
const walks = new WeakMap<Intl.Segments, { at: number, readonly pieces: Iterator<Intl.SegmentData> }>()

function piecesFrom (segments: Intl.Segments, from: number): string {
  if (from === 0) walks.set(segments, { at: 0, pieces: segments[Symbol.iterator]() })
  const walk = walks.get(segments)
  // Two walks over one text at a time are rare: the one that lost its place looks each piece up.
  const goesOn = walk?.at === from
  const pieces: Array<string | boolean | null> = []
  for (let at = from; pieces.length < MOST_PIECES * 2;) {
    const found = goesOn ? walk.pieces.next().value as Intl.SegmentData | undefined : segments.containing(at)
    if (found === undefined) break
    pieces.push(found.segment, found.isWordLike ?? null)
    at = found.index + found.segment.length
    if (goesOn) walk.at = at
  }
  return JSON.stringify(pieces)
}

/** What a Locale tells of itself. `variants` is newer than some engines. */
function described (locale: Intl.Locale): string {
  const { language, script, region, baseName, calendar, caseFirst, collation, hourCycle, numeric, numberingSystem } = locale
  const { variants, firstDayOfWeek } = locale as { variants?: string, firstDayOfWeek?: string }
  return JSON.stringify({
    tag: locale.toString(), language, script, region, variants, baseName, calendar, caseFirst, collation, firstDayOfWeek, hourCycle, numeric, numberingSystem
  })
}

/** A Locale's list of what its place uses. Older engines have these as getters without `get`. */
interface Info {
  getCalendars (): unknown
  getCollations (): unknown
  getHourCycles (): unknown
  getNumberingSystems (): unknown
  getTimeZones (): unknown
  getTextInfo (): unknown
  getWeekInfo (): unknown
}
const info = (ask: (locale: Info) => unknown): Text => ({ answer: (tag) => listed(ask(new Intl.Locale(tag) as unknown as Info)) })

/** The numbers of `TEXTS`, counted from `Op.FIRST_TEXT`. */
export const TextOp = {
  CANONICAL: 0, RESOLVED: 1, FORMAT: 2, PARTS: 3, RANGE: 4, RANGE_PARTS: 5, SELECT: 6, SELECT_RANGE: 7, OF: 8, PIECE_AT: 9, PIECES_FROM: 10,
  LOCALE: 11, MAXIMIZED: 12, MINIMIZED: 13, CALENDARS: 14, COLLATIONS: 15, HOUR_CYCLES: 16, NUMBERING_SYSTEMS: 17, TIME_ZONES: 18, TEXT_INFO: 19, WEEK_INFO: 20,
  VALUES: 21, DEFAULT_LOCALE: 22, UPPER: 23, LOWER: 24, ZONE_NAME: 25
} as const

export const TEXTS: Readonly<Record<number, Text>> = {
  /** A language tag as Intl writes it. */
  [TextOp.CANONICAL]: { answer: (tag) => Intl.getCanonicalLocales(tag)[0] as string },
  /** What an object settled on, in the order Intl lists it. */
  [TextOp.RESOLVED]: {
    of: [Kind.COLLATOR, Kind.PLURAL_RULES, Kind.DISPLAY_NAMES, Kind.SEGMENTER, ...FORMATS],
    answer: (_: string, object: { resolvedOptions: () => object }) => JSON.stringify(object.resolvedOptions())
  },
  [TextOp.FORMAT]: method<{ format: Method }>(FORMATS, (object, args) => object.format(...args), plain),
  [TextOp.PARTS]: method<{ formatToParts: Method }>(FORMATS, (object, args) => object.formatToParts(...args), listed),
  [TextOp.RANGE]: method<{ formatRange: Method }>(RANGES, (object, args) => object.formatRange(...args), plain),
  [TextOp.RANGE_PARTS]: method<{ formatRangeToParts: Method }>(RANGES, (object, args) => object.formatRangeToParts(...args), listed),
  [TextOp.SELECT]: method<{ select: Method }>([Kind.PLURAL_RULES], (object, args) => object.select(...args), plain),
  [TextOp.SELECT_RANGE]: method<{ selectRange: Method }>([Kind.PLURAL_RULES], (object, args) => object.selectRange(...args), plain),
  [TextOp.OF]: method<{ of: Method }>([Kind.DISPLAY_NAMES], (object, args) => object.of(...args), plain),
  /** The piece of a text that holds a place in it: `[piece, where it starts, is it a word]`, or nothing outside the text. */
  [TextOp.PIECE_AT]: {
    of: [Kind.SEGMENTS],
    answer: (at: string, segments: Intl.Segments) => {
      const found = segments.containing(Number(at))
      return found === undefined ? '' : JSON.stringify([found.segment, found.index, found.isWordLike ?? null])
    }
  },
  /** The next pieces from the start of one: `[piece, is it a word, piece, ...]`, none at the end. */
  [TextOp.PIECES_FROM]: { of: [Kind.SEGMENTS], answer: (from: string, segments: Intl.Segments) => piecesFrom(segments, Number(from)) },
  [TextOp.LOCALE]: {
    answer: (given) => {
      const { tag, options } = JSON.parse(given) as { tag: string, options?: Intl.LocaleOptions }
      return described(new Intl.Locale(tag, options))
    }
  },
  [TextOp.MAXIMIZED]: { answer: (tag) => new Intl.Locale(tag).maximize().toString() },
  [TextOp.MINIMIZED]: { answer: (tag) => new Intl.Locale(tag).minimize().toString() },
  [TextOp.CALENDARS]: info((locale) => locale.getCalendars()),
  [TextOp.COLLATIONS]: info((locale) => locale.getCollations()),
  [TextOp.HOUR_CYCLES]: info((locale) => locale.getHourCycles()),
  [TextOp.NUMBERING_SYSTEMS]: info((locale) => locale.getNumberingSystems()),
  [TextOp.TIME_ZONES]: info((locale) => locale.getTimeZones()),
  [TextOp.TEXT_INFO]: info((locale) => locale.getTextInfo()),
  [TextOp.WEEK_INFO]: info((locale) => locale.getWeekInfo()),
  [TextOp.VALUES]: { answer: (key) => JSON.stringify(Intl.supportedValuesOf(key as 'calendar')) },
  [TextOp.DEFAULT_LOCALE]: { answer: () => new Intl.Collator().resolvedOptions().locale },
  /** `handle` is the number of a language in CASED; every other language changes case as the engine of the program does. */
  [TextOp.UPPER]: { answer: (text, language) => text.toLocaleUpperCase(CASED[language] ?? 'und') },
  [TextOp.LOWER]: { answer: (text, language) => text.toLocaleLowerCase(CASED[language] ?? 'und') },
  /** The words between the brackets of `Date.prototype.toString()`, at a time in milliseconds. */
  [TextOp.ZONE_NAME]: { answer: (at) => /\((.*)\)$/.exec(new Date(Number(at)).toString())?.[1] ?? '' }
}

/** Local time less UTC in seconds, at a UTC time in seconds. Before time zones the difference has seconds of its own. */
export function offsetAt (seconds: number): number {
  const date = new Date(seconds * 1000)
  // Newer engines tell the seconds as a part of a minute, older ones drop them.
  const minutes = Math.trunc(-date.getTimezoneOffset())
  if (Number.isNaN(minutes)) return 0
  const rest = (date.getSeconds() - date.getUTCSeconds() + 60) % 60
  return minutes * 60 + (rest === 0 || date.getTimezoneOffset() < 0 ? rest : rest - 60)
}

/** The same for a local time in seconds, as the language reads one that a change of the clock skipped or gave twice. */
export function offsetOfLocal (seconds: number): number {
  const wanted = new Date(seconds * 1000)
  const local = new Date(2000, 0)
  local.setFullYear(wanted.getUTCFullYear(), wanted.getUTCMonth(), wanted.getUTCDate())
  local.setHours(wanted.getUTCHours(), wanted.getUTCMinutes(), wanted.getUTCSeconds())
  const offset = seconds - local.getTime() / 1000
  // The time is past the last one a Date can hold: the offset there puts it past the end for the program too.
  return Number.isNaN(offset) ? offsetAt(seconds) : offset
}
