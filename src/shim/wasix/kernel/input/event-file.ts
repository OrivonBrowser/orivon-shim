// An evdev device, open: `struct input_event` records to read, the `EVIOC*` requests, and the force feedback effects a
// program uploads and plays. The records and the structures are those of the sysroot's <linux/input.h>.

import { E, fail } from '../errno.js'
import type { Call } from '../types.js'
import { ABS_MAX, type Change, type DeviceState, EV_ABS, EV_FF, EV_KEY, EV_REL, EV_SYN, FF_MAX, KEY_MAX, PROP_MAX, REL_MAX } from './state.js'
import { bitmap, DeviceReader, give, ioctlOf, type Opener, QUEUE_MOST, text } from './opened.js'
import type { FromDevice } from './protocol.js'

/** `struct input_event`: seconds and microseconds as longs, type, code, value. */
export const EVENT_SIZE = 16
const EVDEV_VERSION = 0x010001
const SYN_REPORT = 0
const SYN_DROPPED = 3
const CLOCK_MONOTONIC = 1
const EV_SW = 5
const EV_LED = 0x11
const FF_RUMBLE = 0x50
const FF_GAIN = 0x60
/** The most effects one open file holds, as `EVIOCGEFFECTS` answers. */
const EFFECTS = 16

export interface EventOpener extends Opener {
  tell (message: FromDevice): void
  steadyMs (): number
}

export class EventFile extends DeviceReader {
  protected readonly record = EVENT_SIZE
  #monotonic = false
  readonly #effects = new Set<number>()

  constructor (device: DeviceState, private readonly events: EventOpener, flags: number) {
    super(device, events, flags)
  }

  #event (type: number, code: number, value: number): Uint8Array {
    // The wall clock unless the program asks for the steady one.
    const ms = this.#monotonic ? this.events.steadyMs() : Date.now()
    const bytes = new Uint8Array(EVENT_SIZE)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, Math.floor(ms / 1000), true)
    view.setUint32(4, Math.floor((ms % 1000) * 1000), true)
    view.setUint16(8, type, true)
    view.setUint16(10, code, true)
    view.setInt32(12, value, true)
    return bytes
  }

  report (changes: readonly Change[]): void {
    if (changes.length === 0) return
    this.push([...changes.map(([type, code, value]) => this.#event(type, code, value)), this.#event(EV_SYN, SYN_REPORT, 0)])
  }

  // A program that fell behind is told to read the state again, as Linux does.
  protected override overflowed (): void {
    if (this.queue.length <= QUEUE_MOST) return
    this.queue = [this.#event(EV_SYN, SYN_DROPPED, 0), this.#event(EV_SYN, SYN_REPORT, 0)]
  }

  async write (_call: Call, data: Uint8Array): Promise<number> {
    if (this.gone) throw fail(E.NODEV)
    if (data.length < EVENT_SIZE) throw fail(E.INVAL)
    const view = new DataView(data.buffer, data.byteOffset, data.length)
    for (let at = 0; at + EVENT_SIZE <= data.length; at += EVENT_SIZE) {
      if (view.getUint16(at + 8, true) !== EV_FF) continue
      const code = view.getUint16(at + 10, true)
      const value = view.getInt32(at + 12, true)
      if (code === FF_GAIN) this.events.tell({ type: 'gain', gain: Math.min(Math.max(value, 0), 0xffff) })
      else if (this.#effects.has(code)) this.events.tell({ type: 'play', effect: code, count: Math.max(value, 0) })
    }
    return data.length - data.length % EVENT_SIZE
  }

  #upload (call: Call, argument: number, size: number): number {
    if (size < 20 || !this.device.forceFeedback.has(FF_RUMBLE)) return -E.INVAL
    const bytes = call.memory.bytes(argument, size)
    const view = new DataView(bytes.buffer, bytes.byteOffset, size)
    if (view.getUint16(0, true) !== FF_RUMBLE) return -E.INVAL
    let id = view.getInt16(2, true)
    if (id === -1) {
      for (id = 0; this.#effects.has(id); id++);
      if (id >= EFFECTS) return -E.NOSPC
      view.setInt16(2, id, true)
    } else if (!this.#effects.has(id)) return -E.INVAL
    this.#effects.add(id)
    this.events.tell({
      type: 'rumble', effect: id, length: view.getUint16(10, true), delay: view.getUint16(12, true),
      strong: view.getUint16(16, true), weak: view.getUint16(18, true)
    })
    return 0
  }

  #bits (ev: number): Uint8Array {
    const { keys, axes, relative, forceFeedback } = this.device
    switch (ev) {
      case EV_SYN: return bitmap([EV_SYN, ...keys.size > 0 ? [EV_KEY] : [], ...relative.size > 0 ? [EV_REL] : [], ...axes.size > 0 ? [EV_ABS] : [], ...forceFeedback.size > 0 ? [EV_FF] : []], 0x1f)
      case EV_KEY: return bitmap(keys, KEY_MAX)
      case EV_REL: return bitmap(relative, REL_MAX)
      case EV_ABS: return bitmap(axes.keys(), ABS_MAX)
      case EV_FF: return bitmap(forceFeedback, FF_MAX)
      case EV_SW: case EV_LED: case 4: case 0x12: return new Uint8Array(4)
      default: return new Uint8Array(0)
    }
  }

  ioctl (call: Call, request: number, argument: number): number | undefined {
    const { type, nr, size } = ioctlOf(request)
    if (type !== 'E') return undefined
    if (this.gone) return -E.NODEV
    if (nr >= 0x20 && nr < 0x40) {
      const bits = this.#bits(nr - 0x20)
      return bits.length === 0 ? -E.INVAL : give(call, argument, size, bits)
    }
    if (nr >= 0x40 && nr < 0x80) return this.#absinfo(call, argument, size, nr - 0x40)
    switch (nr) {
      case 0x01: call.memory.u32(argument, EVDEV_VERSION); return 0
      case 0x02: give(call, argument, size, new Uint8Array(new Uint16Array(this.device.id).buffer)); return 0
      case 0x06: return give(call, argument, size, text(this.device.name))
      // No place on a bus and no number of its own: Linux answers that it has none.
      case 0x07: case 0x08: return -E.NOENT
      case 0x09: return give(call, argument, size, bitmap(this.device.properties, PROP_MAX))
      case 0x18: return give(call, argument, size, bitmap(this.device.down, KEY_MAX))
      case 0x19: case 0x1a: case 0x1b: return give(call, argument, size, new Uint8Array(4))
      case 0x80: return this.#upload(call, argument, size)
      case 0x81:
        if (!this.#effects.delete(argument)) return -E.INVAL
        // Linux stops an effect it takes out.
        this.events.tell({ type: 'play', effect: argument, count: 0 })
        return 0
      case 0x84: call.memory.u32(argument, this.device.forceFeedback.size > 0 ? EFFECTS : 0); return 0
      // Grabbing and revoking: there is one reader of a device that matters, the program that opened it.
      case 0x90: case 0x91: return 0
      case 0xa0: {
        const clock = call.memory.readU32(argument)
        this.#monotonic = clock === CLOCK_MONOTONIC
        this.queue = []
        return 0
      }
      default: return -E.INVAL
    }
  }

  #absinfo (call: Call, argument: number, size: number, code: number): number {
    const axis = this.device.axes.get(code)
    if (axis === undefined) return -E.INVAL
    const info = new Int32Array([this.device.values.get(code) ?? 0, axis.min, axis.max, axis.fuzz, axis.flat, axis.resolution])
    give(call, argument, size, new Uint8Array(info.buffer))
    return 0
  }

  override release (): void {
    for (const effect of this.#effects) this.events.tell({ type: 'play', effect, count: 0 })
    this.#effects.clear()
    super.release()
  }
}
