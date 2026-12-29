// The input devices the page serves (`inPage.devices`): each a node in `/dev/input`, which is a folder in memory, so it
// is listed and watched like any other. The node comes with `add` and goes with `remove`, and the page is told while a
// program holds it open.

import { arrived } from '../../../fs/outside.js'
import type { MemoryFs } from '../vfs/memory.js'
import { eventPath, mountInMemory } from '../vfs/places.js'
import type { Vfs } from '../vfs/vfs.js'
import type { OpenFile } from '../types.js'
import { EventFile, type EventOpener } from './event-file.js'
import { JoystickFile } from './joystick-file.js'
import type { DeviceReader } from './opened.js'
import type { FromDevice, PageDevice, ToDevice } from './protocol.js'
import { apply, deviceOf, type DeviceState } from './state.js'

export const INPUT_FOLDER = '/dev/input'
/** Linux's major number of input devices; event devices count from minor 64, joysticks from 0. */
const MAJOR = 13
const EVENT_MINOR = 64

const warn = (text: string): void => { console.warn(`orivon WASIX host: ${text}`) }

class Served implements EventOpener {
  #state: DeviceState | undefined
  readonly #open = new Set<DeviceReader>()

  constructor (readonly device: PageDevice, private readonly memory: MemoryFs, private readonly vfs: Vfs, private readonly started: number) {
    device.port.onmessage = ({ data }: MessageEvent<ToDevice>) => { arrived(); this.#hear(data) }
    if (device.describe !== undefined) this.#add(device.describe)
  }

  /** What a program's steady clock reads now. */
  steadyMs (): number { return performance.timeOrigin + performance.now() - this.started }

  tell (message: FromDevice): void {
    this.device.port.postMessage(message)
  }

  opened (file: DeviceReader): void {
    if (this.#open.add(file).size === 1) this.tell({ type: 'open' })
  }

  closed (file: DeviceReader): void {
    if (this.#open.delete(file) && this.#open.size === 0) this.tell({ type: 'close' })
  }

  #hear (message: ToDevice): void {
    if (message === null || typeof message !== 'object') return
    if (message.type === 'add') this.#add(message.describe)
    else if (message.type === 'remove') this.#remove()
    else if (message.type === 'report' && this.#state !== undefined) {
      const changes = apply(this.#state, message.events)
      if (changes === undefined) warn(`the page sent a report for ${this.device.path} that makes no sense; it is dropped`)
      else for (const file of this.#open) file.report(changes)
    } else if (message.type !== 'report') warn(`the page sent a message for ${this.device.path} that makes no sense; it is dropped`)
  }

  #paths (): Array<{ path: string, minor: number, open: (state: DeviceState, flags: number) => OpenFile }> {
    const { path, joydev } = this.device
    const number = (of: string): number => Number(/\d+$/.exec(of)?.[0] ?? 0)
    return [
      { path, minor: EVENT_MINOR + number(path), open: (state, flags) => new EventFile(state, this, flags) },
      ...(joydev === undefined ? [] : [{ path: joydev, minor: number(joydev), open: (state: DeviceState, flags: number) => new JoystickFile(state, this, flags) }])
    ]
  }

  #add (description: unknown): void {
    const state = deviceOf(description)
    if (state === undefined) {
      warn(`the page described a device at ${this.device.path} that makes no sense; it is not there`)
      return
    }
    this.#remove()
    this.#state = state
    for (const { path, minor, open } of this.#paths()) {
      const key = path.slice(INPUT_FOLDER.length + 1)
      const node = this.memory.create(key)
      node.mode = 0o666
      node.device = { rdev: BigInt((MAJOR << 8) | minor), open: (flags) => open(state, flags) }
      this.vfs.events.created(eventPath({ kind: 'memory', mount: INPUT_FOLDER, key }) as string, false)
    }
  }

  #remove (): void {
    if (this.#state === undefined) return
    this.#state = undefined
    for (const { path } of this.#paths()) {
      const key = path.slice(INPUT_FOLDER.length + 1)
      if (this.memory.find(key) === undefined) continue
      this.memory.unlink(key)
      this.vfs.events.removed(eventPath({ kind: 'memory', mount: INPUT_FOLDER, key }) as string, false)
    }
    for (const file of this.#open) file.unplug()
  }
}

export function servePageDevices (vfs: Vfs, devices: readonly PageDevice[], started: number): void {
  mountInMemory(INPUT_FOLDER)
  const memory = vfs.memory({ mount: INPUT_FOLDER })
  // As Linux's: root's, and nobody else makes names in it.
  memory.root.mode = 0o755
  for (const device of devices) new Served(device, memory, vfs, started)
}
