// The two times of a certificate's validity, read as OpenSSL's `ASN1_TIME_to_tm` reads them and printed as
// `ASN1_TIME_print` prints them (`Jan  1 00:00:00 2026 GMT`, or `Bad time value`). A UTCTime is `YYMMDDHHMM[SS]` and a
// GeneralizedTime `YYYYMMDDHHMM[SS[.f]]`, each followed by `Z` or by a `+hhmm` / `-hhmm` offset from UTC, which is applied.

import { Buffer } from 'buffer'
import { CertificateFault, type Element } from './crypto-x509-der.js'

const UTC_TIME = 0x17
const GENERALIZED_TIME = 0x18
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A time element is one of the two types, and at least as long as the shortest form of that type: shorter text is no certificate. */
export function checkTime (element: Element | undefined): Element {
  if (element === undefined) throw new CertificateFault('field missing')
  if ((element.tag !== UTC_TIME || element.content.length < 13) && (element.tag !== GENERALIZED_TIME || element.content.length < 15)) throw new CertificateFault('wrong tag')
  return element
}

interface Moment { ms: number, fraction: string }

const daysIn = (year: number, month: number): number => month === 2 ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31

function moment (element: Element): Moment | undefined {
  const text = Buffer.from(element.content).toString('latin1')
  const generalized = element.tag === GENERALIZED_TIME
  const match = (generalized
    ? /^(?<y>\d{4})(?<mo>\d\d)(?<d>\d\d)(?<h>\d\d)(?<mi>\d\d)(?<s>\d\d)?(?<fraction>\.\d+)?(?:Z|(?<sign>[+-])(?<oh>\d\d)(?<om>\d\d))$/
    : /^(?<y>\d\d)(?<mo>\d\d)(?<d>\d\d)(?<h>\d\d)(?<mi>\d\d)(?<s>\d\d)?(?:Z|(?<sign>[+-])(?<oh>\d\d)(?<om>\d\d))$/).exec(text)
  if (match?.groups === undefined) return undefined
  const { y = '', mo = '', d = '', h = '', mi = '', s = '00', fraction = '', sign, oh = '', om = '' } = match.groups
  const year = generalized ? Number(y) : Number(y) < 50 ? 2000 + Number(y) : 1900 + Number(y)
  const month = Number(mo)
  const day = Number(d)
  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return undefined
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(Number(h), Number(mi), Number(s), 0)
  let ms = date.getTime()
  if (sign !== undefined) {
    if (Number(oh) > 12 || Number(om) > 59) return undefined
    ms -= (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om)) * 60_000
  }
  return { ms, fraction }
}

/** `ASN1_TIME_print`. */
export function formatTime (element: Element): string {
  const at = moment(element)
  if (at === undefined) return 'Bad time value'
  const date = new Date(at.ms)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${MONTHS[date.getUTCMonth()]!} ${String(date.getUTCDate()).padStart(2, ' ')} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}${at.fraction} ${date.getUTCFullYear()} GMT`
}

/** The time as a `Date`; an `Invalid Date` where OpenSSL cannot read it. */
export function timeDate (element: Element): Date {
  const at = moment(element)
  return new Date(at === undefined ? NaN : at.ms)
}
