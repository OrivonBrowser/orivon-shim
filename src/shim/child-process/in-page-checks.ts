// What the options of `inPage` are made of (in-page-option.ts, in-page-files.ts), each checked at the call as Node checks its
// own: a path a program may have a file at, an address of the site, a hash.

import { invalidOption } from '../arg-errors.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'

/** An address of the site, or several whose bytes, one after another, are the file: a site's file holds 64 MiB at most. */
export type SiteAddress = string | readonly string[]

const HEX = /^[0-9a-f]{64}$/
/** The one folder outside the app's where a program may bring files of its own. */
const BROUGHT_ROOT = '/usr/'

export const originOf = (): string | undefined => (globalThis as { location?: { origin?: string } }).location?.origin

const plain = (rest: string): boolean => !rest.includes('\0') && rest.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')

const isBroughtPath = (path: unknown): path is string => typeof path === 'string' && path.startsWith(BROUGHT_ROOT) && plain(path.slice(BROUGHT_ROOT.length))

/** A path written in plain segments, in the app's folder or among what the program brings of its own. */
export const isPlace = (path: unknown): path is string =>
  isBroughtPath(path) || (typeof path === 'string' && path.startsWith(`${VIRTUAL_ROOT}/`) && plain(path.slice(VIRTUAL_ROOT.length + 1)))

export function pathOf (name: string, path: unknown): string {
  if (!isPlace(path)) throw invalidOption(`${name}.path`, `a file's path below ${VIRTUAL_ROOT} or ${BROUGHT_ROOT}`, path)
  return path
}

export function broughtPathOf (name: string, path: unknown): string {
  if (!isBroughtPath(path)) throw invalidOption(name, `a file's path below ${BROUGHT_ROOT}`, path)
  return path
}

function isOfSite (url: unknown): url is string {
  const origin = originOf()
  if (typeof url !== 'string') return false
  try {
    return origin === undefined || new URL(url, origin).origin === origin
  } catch {
    return false
  }
}

export function urlOf (name: string, url: unknown): string {
  if (!isOfSite(url)) throw invalidOption(name, 'a path of the site, from its root', url)
  return url
}

/** A list is copied: what was checked is what is asked for. */
export function addressOf (name: string, url: unknown): SiteAddress {
  if (isOfSite(url)) return url
  if (!Array.isArray(url) || url.length === 0 || !url.every(isOfSite)) throw invalidOption(name, 'a path of the site, from its root, or a list of them', url)
  return [...url as string[]]
}

export function hashOf (name: string, sha256: unknown): string {
  if (typeof sha256 !== 'string' || !HEX.test(sha256)) throw invalidOption(name, 'a SHA-256 in hex, lower case', sha256)
  return sha256
}

export function objectOf (name: string, value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidOption(name, 'of type object', value)
  return value as Record<string, unknown>
}

export function listOf (name: string, value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw invalidOption(name, 'an instance of Array', value)
  return value
}

export function numberOf (name: string, value: unknown, least = 0, most = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < least || (value as number) > most) throw invalidOption(name, `a whole number, ${String(least)} or more`, value)
  return value as number
}
