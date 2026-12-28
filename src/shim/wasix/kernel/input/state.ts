// What a device is and what it reads now: the description checked, and each report applied as the input core of Linux
// applies it, so that a value that did not change is not told.

import type { AxisDescription, DeviceDescription } from './protocol.js'
import { REPORT_MOST } from './protocol.js'

export const EV_SYN = 0
export const EV_KEY = 1
export const EV_REL = 2
export const EV_ABS = 3
export const EV_FF = 0x15
export const KEY_MAX = 0x2ff
export const ABS_MAX = 0x3f
export const REL_MAX = 0x0f
export const FF_MAX = 0x7f
export const PROP_MAX = 0x1f
const NAME_MOST = 255

export interface Axis extends Required<AxisDescription> {}

export interface DeviceState {
  readonly name: string
  readonly id: readonly [bustype: number, vendor: number, product: number, version: number]
  readonly keys: ReadonlySet<number>
  readonly axes: ReadonlyMap<number, Axis>
  readonly relative: ReadonlySet<number>
  readonly forceFeedback: ReadonlySet<number>
  readonly properties: ReadonlySet<number>
  /** The keys held down. */
  readonly down: Set<number>
  /** Each axis's value, by code. */
  readonly values: Map<number, number>
}

const word = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 0xffff
const signed = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= -0x80000000 && (value as number) <= 0x7fffffff

function codes (value: unknown, most: number): Set<number> | undefined {
  if (value === undefined) return new Set()
  if (!Array.isArray(value) || value.length > most + 1) return undefined
  return value.every((code) => Number.isInteger(code) && code >= 0 && code <= most) ? new Set(value as number[]) : undefined
}

function axisOf (value: unknown): Axis | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const { code, min, max, fuzz = 0, flat = 0, resolution = 0, value: at = 0 } = value as Record<string, unknown>
  if (!Number.isInteger(code) || (code as number) < 0 || (code as number) > ABS_MAX) return undefined
  if (![min, max, fuzz, flat, resolution, at].every(signed) || (min as number) > (max as number)) return undefined
  return { code, min, max, fuzz, flat, resolution, value: at } as Axis
}

/** The description as a device, or undefined where it makes no sense. */
export function deviceOf (value: unknown): DeviceState | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const { name, bustype, vendor, product, version, keys, axes, relative, forceFeedback, properties } = value as Record<string, unknown>
  if (typeof name !== 'string' || name.length > NAME_MOST || name.includes('\0')) return undefined
  if (![bustype, vendor, product, version].every(word)) return undefined
  const sets = [codes(keys, KEY_MAX), codes(relative, REL_MAX), codes(forceFeedback, FF_MAX), codes(properties, PROP_MAX)]
  if (sets.includes(undefined)) return undefined
  if (axes !== undefined && (!Array.isArray(axes) || axes.length > ABS_MAX + 1)) return undefined
  const list = (axes as unknown[] ?? []).map(axisOf)
  if (list.includes(undefined)) return undefined
  const byCode = new Map((list as Axis[]).map((axis) => [axis.code, axis]))
  return {
    name,
    id: [bustype, vendor, product, version] as [number, number, number, number],
    keys: sets[0] as Set<number>,
    relative: sets[1] as Set<number>,
    forceFeedback: sets[2] as Set<number>,
    properties: sets[3] as Set<number>,
    axes: byCode,
    down: new Set(),
    values: new Map([...byCode.values()].map((axis) => [axis.code, axis.value]))
  }
}

export type Change = readonly [type: number, code: number, value: number]

/** Applies a report and answers what changed, in its order; undefined where the report makes no sense. */
export function apply (device: DeviceState, events: unknown): Change[] | undefined {
  if (!(events instanceof Int32Array) || events.length % 3 !== 0 || events.length > 3 * REPORT_MOST) return undefined
  const changed: Change[] = []
  for (let at = 0; at < events.length; at += 3) {
    const type = events[at] as number
    const code = events[at + 1] as number
    let value = events[at + 2] as number
    if (type === EV_KEY) {
      if (!device.keys.has(code)) return undefined
      value = value === 0 ? 0 : 1
      if (device.down.has(code) === (value === 1)) continue
      if (value === 1) device.down.add(code)
      else device.down.delete(code)
    } else if (type === EV_ABS) {
      const axis = device.axes.get(code)
      if (axis === undefined) return undefined
      value = Math.min(axis.max, Math.max(axis.min, value))
      if (device.values.get(code) === value) continue
      device.values.set(code, value)
    } else if (type === EV_REL) {
      if (!device.relative.has(code)) return undefined
      if (value === 0) continue
    } else return undefined
    changed.push([type, code, value])
  }
  return changed
}
