// The folders, and the one file, the shim keeps at the site's root for itself. No listing, walk or watch of the root shows
// one, so this list is the one place a new one is named. A leaf.

export const ROOT_INDEX_DIR = '.orivon-shim-root'

/** The WASIX host's `/etc/machine-id`, which a program may read there and nowhere else. */
export const MACHINE_ID_FILE = '.orivon-shim-machine-id'

/** Where each family of WASIX programs says in which folders it has files with no name (../wasix/kernel/vfs/unnamed-left.ts). */
export const UNNAMED_FOLDER = '.orivon-shim-unnamed'

/** What a program's file with no name is called on the disk: no listing shows it and no watcher hears of it, the page's included. */
export const UNNAMED_PREFIX = '.#orivon-tmp-'
export const isUnnamed = (name: string): boolean => name.startsWith(UNNAMED_PREFIX, name.lastIndexOf('/') + 1)

export const SHIM_FOLDERS: ReadonlySet<string> = new Set([ROOT_INDEX_DIR, '.orivon-shim-links', '.orivon-shim-sync', UNNAMED_FOLDER, MACHINE_ID_FILE])

/** Whether `path`, from the site's root, is one of them or inside one, in whatever case it is written: a disk may not tell cases apart. */
export function isShimFolder (path: string): boolean {
  return SHIM_FOLDERS.has((path.split('/', 1)[0] as string).toLowerCase())
}
