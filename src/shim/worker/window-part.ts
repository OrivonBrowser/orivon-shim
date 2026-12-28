// Which starts of a WASIX program need the window part of the kernel (../wasix/kernel/window/part.ts). The page decides
// from what the start says: there is no request and no wait. Nothing of the kernel may be imported here.

export interface WindowStart {
  readonly sockets?: unknown
  readonly devices?: unknown
  readonly later?: unknown
  readonly env?: Readonly<Record<string, string>>
}

export const needsWindowPart = ({ sockets, devices, later, env }: WindowStart): boolean =>
  sockets !== undefined || devices !== undefined || later !== undefined || env?.['ORIVON_MEMFD_OWN'] === '1'
