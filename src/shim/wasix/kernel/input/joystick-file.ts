// The same device as Linux's joystick interface (`/dev/input/jsN`, <linux/joystick.h>): its absolute axes and buttons
// renumbered from 0, each axis scaled to -32767..32767 with a dead zone as `joydev` computes it.

import { E, fail } from '../errno.js'
import type { Call } from '../types.js'
import { type Axis, type Change, type DeviceState, EV_ABS, EV_KEY } from './state.js'
import { DeviceReader, give, ioctlOf, type Opener, QUEUE_MOST, text } from './opened.js'

/** `struct js_event`: time, value, type, number. */
export const JS_SIZE = 8
const JS_VERSION = 0x020100
const BUTTON = 1
const AXIS = 2
const INIT = 0x80
const BTN_MISC = 0x100
const BTN_JOYSTICK = 0x120
const AXES = 64
const BUTTONS = 512

/** The axis codes and the button codes in joydev's order: from BTN_JOYSTICK up, then what is below it. */
export function joystickMap (device: DeviceState): { axes: number[], buttons: number[] } {
  const keys = [...device.keys].filter((code) => code >= BTN_MISC).sort((a, b) => a - b)
  return {
    axes: [...device.axes.keys()].sort((a, b) => a - b),
    buttons: [...keys.filter((code) => code >= BTN_JOYSTICK), ...keys.filter((code) => code < BTN_JOYSTICK)]
  }
}

export function scaled (axis: Axis, value: number): number {
  const low = Math.trunc((axis.max + axis.min) / 2) - axis.flat
  const high = Math.trunc((axis.max + axis.min) / 2) + axis.flat
  const span = Math.trunc((axis.max - axis.min) / 2) - 2 * axis.flat
  const coefficient = span === 0 ? 0 : Math.trunc((1 << 29) / span)
  const out = value > high ? Math.floor((coefficient * (value - high)) / 16384) : value < low ? Math.floor((coefficient * (value - low)) / 16384) : 0
  return Math.min(32767, Math.max(-32767, out))
}

export class JoystickFile extends DeviceReader {
  protected readonly record = JS_SIZE
  readonly #axes: number[]
  readonly #buttons: number[]

  constructor (device: DeviceState, opener: Opener, flags: number) {
    super(device, opener, flags)
    const map = joystickMap(device)
    this.#axes = map.axes
    this.#buttons = map.buttons
    this.push(this.#now())
  }

  /** What the device reads now, marked so. */
  #now (): Uint8Array[] {
    return [
      ...this.#buttons.map((code, number) => this.#event(BUTTON | INIT, number, this.device.down.has(code) ? 1 : 0)),
      ...this.#axes.map((code, number) => this.#event(AXIS | INIT, number, this.#axis(code, this.device.values.get(code) ?? 0)))
    ]
  }

  // A program that fell behind is told everything anew, as Linux does: what was dropped may be a button let go.
  protected override overflowed (): void {
    if (this.queue.length > QUEUE_MOST) this.queue = this.#now()
  }

  #axis (code: number, value: number): number {
    return scaled(this.device.axes.get(code) as Axis, value)
  }

  #event (type: number, number: number, value: number): Uint8Array {
    const bytes = new Uint8Array(JS_SIZE)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, Math.floor(performance.now()) >>> 0, true)
    view.setInt16(4, value, true)
    view.setUint8(6, type)
    view.setUint8(7, number)
    return bytes
  }

  report (changes: readonly Change[]): void {
    this.push(changes.flatMap(([type, code, value]) => {
      if (type === EV_KEY) {
        const number = this.#buttons.indexOf(code)
        return number < 0 ? [] : [this.#event(BUTTON, number, value)]
      }
      if (type !== EV_ABS) return []
      const number = this.#axes.indexOf(code)
      return number < 0 ? [] : [this.#event(AXIS, number, this.#axis(code, value))]
    }))
  }

  async write (): Promise<number> {
    throw fail(E.INVAL)
  }

  ioctl (call: Call, request: number, argument: number): number | undefined {
    const { type, nr, size } = ioctlOf(request)
    if (type !== 'j') return undefined
    if (this.gone) return -E.NODEV
    switch (nr) {
      case 0x01: call.memory.u32(argument, JS_VERSION); return 0
      case 0x11: give(call, argument, size, Uint8Array.of(this.#axes.length)); return 0
      case 0x12: give(call, argument, size, Uint8Array.of(Math.min(this.#buttons.length, 255))); return 0
      case 0x13: return give(call, argument, size, text(this.device.name))
      case 0x32: {
        const map = new Uint8Array(AXES)
        map.set(this.#axes.slice(0, AXES))
        give(call, argument, size, map)
        return 0
      }
      case 0x34: {
        const map = new Uint16Array(BUTTONS)
        map.set(this.#buttons.slice(0, BUTTONS))
        give(call, argument, size, new Uint8Array(map.buffer))
        return 0
      }
      // The corrections are taken as they are computed here, and none set by a program is applied.
      case 0x21: return 0
      default: return -E.INVAL
    }
  }
}
