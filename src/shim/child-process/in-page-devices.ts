// `inPage.devices`, checked as the other options of in-page.ts are. What a device is, is checked where it is served.

import { invalidOption } from '../arg-errors.js'
import type { PageDevice } from '../wasix/kernel/input/protocol.js'

const MOST_DEVICES = 16

const EVENT = /^\/dev\/input\/event([0-9]|[1-9][0-9])$/
const JOYSTICK = /^\/dev\/input\/js([0-9]|[12][0-9]|3[01])$/

export function devicesOption (value: unknown): readonly PageDevice[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw invalidOption('inPage.devices', 'an instance of Array', value)
  if (value.length > MOST_DEVICES) throw invalidOption('inPage.devices', `a list of at most ${String(MOST_DEVICES)}`, value)
  const devices = value.map((entry: unknown, at): PageDevice => {
    const name = `inPage.devices[${String(at)}]`
    if (entry === null || typeof entry !== 'object') throw invalidOption(name, 'of type object', entry)
    const { path, port, describe, joydev } = entry as Record<string, unknown>
    if (typeof path !== 'string' || !EVENT.test(path)) throw invalidOption(`${name}.path`, '/dev/input/eventN', path)
    if (joydev !== undefined && (typeof joydev !== 'string' || !JOYSTICK.test(joydev))) throw invalidOption(`${name}.joydev`, '/dev/input/jsN', joydev)
    if (!(port instanceof MessagePort)) throw invalidOption(`${name}.port`, 'an instance of MessagePort', port)
    return { path, port, ...(describe === undefined ? {} : { describe: describe as NonNullable<PageDevice['describe']> }), ...(joydev === undefined ? {} : { joydev }) }
  })
  const paths = devices.flatMap(({ path, joydev }) => joydev === undefined ? [path] : [path, joydev])
  if (new Set(paths).size !== paths.length) throw invalidOption('inPage.devices', 'a list with no path twice', value)
  return devices.length === 0 ? undefined : devices
}
