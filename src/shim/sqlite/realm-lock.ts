// The names realms go by in a database's lock folder (lock-protocol.ts), and the Web Lock each holds under its own while it lives:
// another realm of its lock manager tells by it that it has ended. A leaf.

/** How long after a realm ended its last file call may still be on its way. */
export const LAST_CALL_MS = 100

export const HOLDER_LOCK = 'orivon-sqlite-holder:'
export const holderLock = (realm: string): string => `${HOLDER_LOCK}${realm}`

export interface RealmLocks {
  request (name: string, callback: (lock: unknown) => unknown): Promise<unknown>
  request (name: string, options: { mode: 'shared', ifAvailable: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>
  query (): Promise<{ readonly held?: ReadonlyArray<{ readonly name?: string }> }>
}

export const webLocks = (): RealmLocks | undefined => (globalThis as unknown as { navigator?: { locks?: RealmLocks } }).navigator?.locks ?? undefined

/** A realm's name: `<birth number>-<token>-<manager>`. A name in the folder is `<realm>.<number>`. */
export interface RealmName { readonly born: number, readonly token: string, readonly manager: string }

export function parsed (realm: string): RealmName {
  const [born = '', token = '', manager = ''] = realm.split('-')
  return { born: parseInt(born, 36), token, manager }
}

/** The realm a name of the folder belongs to. */
export const realmOf = (name: string): string => name.split('.')[0] ?? ''
