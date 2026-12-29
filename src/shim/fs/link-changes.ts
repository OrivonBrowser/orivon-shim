// The changes to the link store (links.ts holds its table, link-lock.ts its token): a hard link, a symbolic link, and the
// removal or rename of a path that is a name of one. Each is one function of steps that runs holding the token, first
// bringing the table to what the store is, then writing what it is about to do, then doing it. orivon.fs has no hard link,
// so the bytes of a file with several names are in a hidden file of the store's folder and each name is an empty file whose
// entry leads there. The last name left gets the bytes back and is an ordinary file again.
//
// The order of the steps is what a holder that dies leaves behind: at every step the bytes are at a name or in the hidden
// file, and what was written before the first step tells the next holder how to finish (`recover`). A name whose file is
// missing was removed, so its entry goes; the one exception is the file whose bytes were being moved to the hidden file.

import { dirname } from 'path/posix'
import { announceStore, contextId, doubtState, madeElsewhere, onStore } from './notices.js'
import { flushDueRecords, flushRecordsSync, holdingWrites, loadRecords, setRecord } from './records.js'
import { moveTimes } from './times.js'
import { dataIdOf, dataKeyOf, LINK_DIR, under, TRASH_NAME } from './store-keys.js'
import { isRootPath } from './root.js'
import { encodeEntry, isEntryName, isMissing, nameAt, parseEntry, type LinkEntry } from './link-store.js'
import { arrived as newsFromOutside } from './outside.js'
import { STORE_CHANGE } from '../worker/sync-channel.js'
import {
  completeWith, changing, changingSync, changingThere, changingThereSync, discard, listFolder, makeFile, moveFile, newId, readBytes, recoverWith, removeFile, stateNow, statOf, statsOf, writeBytes, discardEach, lookingAt, placeEach, spare, stateIs,
  type Answer, type Change, type Doing, type Hold, type State, type Steps
} from './link-lock.js'
import {
  adoptWith, advance, arrived, askNext, bury, changedBefore, deadEntries, entryAt, follows, hasEntry, heardOf, isEmptyFile, isShared, linkOf, liveEntries, namesOf, refresh, refreshSync, replaceAll, type Entry, type Link
} from './links.js'
import type { FileStat } from '../../contracts/handles.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'

/** What a change came to: the errno Node gives the call, or what its caller still has to do. */
export interface Outcome {
  readonly errno?: 'ENOENT' | 'EEXIST' | 'ENOTDIR' | 'EPERM'
  /** Files that moved, for the times and modes kept of them. */
  readonly moved?: ReadonlyArray<readonly [string, string]>
  /** Files that are gone, for the same. */
  readonly gone?: readonly string[]
  /** A removed folder, moved out of the way whole: to be deleted. */
  readonly trash?: string
  /** The change was the call's own and is done; without it nothing in the store was in its way and the caller makes its plain call. */
  readonly done?: true
  /** A rename of one name of a file onto another of the same file: nothing was done. */
  readonly same?: true
  /** A link of which the rest is left for later, or its first name's removal: what follows may join what is kept of the file. */
  readonly late?: true
}

const NOTHING = new Uint8Array(0)

const fileOf = (name: string): string => `${LINK_DIR}/${name}`
const groupOf = (id: string): Link => ({ target: `${VIRTUAL_ROOT}/${dataKeyOf(id)}`, hard: id })
/** The id of the hidden file `link` leads to: none for a symbolic link, with two names or one. */
const bytesOf = (link: Link | undefined): string | undefined => link?.soft === true ? undefined : link?.hard

const removal = (key: string, entry: Entry): Change => ({ name: entry.file, path: key, target: null })

/** The change that gives `key` the entry `link`: over the file its entry has, or a new one of the first free name of its series. */
function setting (key: string, link: Link, used: Set<string>): Change {
  let name = (entryAt(key) ?? deadEntries().get(key))?.file
  for (let index = 0; name === undefined; index += 1) {
    const free = nameAt(key, index)
    if (!used.has(free)) name = free
  }
  used.add(name)
  return { name, path: key, ...linkOf(link) }
}

const usedNames = (): Set<string> => new Set([...liveEntries().values(), ...deadEntries().values()].map(({ file }) => file))

function * entryIn (name: string): Steps<LinkEntry | undefined> {
  try {
    return parseEntry(yield * readBytes(fileOf(name)))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/** Makes one change on the entry files. An entry written over keeps its old content until the new one is whole. */
function * put (hold: Hold, change: Change): Steps<void> {
  const { name, path, target } = change
  if (target === null) {
    // Something that does not hold the token may have given the name to another path.
    if ((yield * entryIn(name))?.path === path) yield * discard(fileOf(name))
    return
  }
  const data = encodeEntry({ ...change, path, target } as LinkEntry)
  if (!usedNames().has(name)) {
    yield * writeBytes(fileOf(name), data)
    return
  }
  const whole = fileOf(`t${newId()}`)
  yield * writeBytes(whole, data)
  yield * moveFile(whole, fileOf(name))
}

// ---- Beginning and ending a change ------------------------------------------------------------------------------------

function * readAll (hold: Hold): Steps<void> {
  const found: Array<readonly [string, LinkEntry]> = []
  for (const name of yield * listFolder(LINK_DIR)) {
    if (!isEntryName(name)) continue
    const entry = parseEntry(yield * readBytes(fileOf(name)))
    if (entry !== undefined) found.push([name, entry])
  }
  replaceAll(found, hold.state)
}

const begun = new WeakSet<Hold>()

recoverWith(function * (hold) {
  yield * readAll(hold)
  const doing = hold.halfDone()
  if (doing !== undefined) yield * putRight(hold, doing)
})

/** Brings the table to what the store is. */
function * begin (hold: Hold): Steps<void> {
  yield * completing(hold)
  if (!begun.has(hold)) {
    begun.add(hold)
    if (!advance(hold.state)) yield * readAll(hold)
  }
  yield * clean(hold)
}

function told (hold: Hold, changes: readonly Change[]): void {
  const { gen, seq, hard } = hold.state
  announceStore({ kind: 'links', gen, seq, hard, at: hold.began, names: changes.filter((change) => change.target !== null && bytesOf(change as Link) !== undefined).map(({ path }) => path) })
}

/** Writes what is about to be done, then runs `steps`; what they leave undone when one fails is put right before the failure goes on. */
function * making<T> (hold: Hold, changes: readonly Change[], doing: Doing, steps: () => Steps<T>): Steps<T> {
  const hard = changes.some((change) => change.target !== null && bytesOf(change as Link) !== undefined)
  const first = hard && !hold.state.hard
  yield * hold.plan(changes, hard, doing)
  // Told before a byte moves, so that a realm asks the store's state again and finds the change under way. A site's first
  // hard link names its paths here: from then on its realms, and the Workers this one answers, ask before they trust their tables.
  heardOf(hold.state)
  told(hold, first ? changes : [])
  const value = yield * whole(hold, doing, steps)
  follows(hold.state, changes)
  told(hold, changes)
  // The change is made: the list it was made by only takes room.
  try {
    yield * hold.forgetDoing()
  } catch {}
  return value
}

/** Runs `steps`, which `doing` tells of; what they leave undone when one fails is put right before the failure goes on. */
function * whole<T> (hold: Hold, doing: Doing, steps: () => Steps<T>): Steps<T> {
  try {
    return yield * steps()
  } catch (error) {
    hold.spares = []
    try {
      yield * putRight(hold, doing)
    } catch {
      // The store cannot be put right now: the token is left as a dead holder leaves it, for the next one to do it.
      hold.abandon()
    }
    throw error
  }
}

/** Room for an entry whatever its paths, but for the longest, which take more. */
const SPARE_BYTES = 4096
/** How far a disk's clock may be from the realm's: some keep the time of a file by steps of two seconds. */
const CLOCK_SLACK_MS = 2000

const spareNames = ({ spares }: Doing): string[] => (spares ?? []).map(fileOf)

/**
 * What a link leaves for later: both entries, which lead nowhere until the bytes are in the hidden file, that, and an empty file under the first name. The new name
 * is taken, and files that stood in for the entries have kept room for them, or they are written already: what is left needs none, so a full disk has refused the link itself.
 */
function * makingRest ({ from, groups, changes, spares }: Doing): Steps<void> {
  if (spares !== undefined) yield * placeEach((changes ?? []).map((change, nth) => [fileOf(spares[nth] as string), fileOf(change.name), encodeEntry(change as LinkEntry)]))
  yield * moveFile(from as string, dataKeyOf(groups[0] as string))
  yield * makeFile(from as string)
}

/** Whether what is at the new name of a link left for later is the empty file that took it, and not one that was there before. */
const tookName = ({ at }: Doing, target: FileStat | undefined): boolean => target !== undefined && isEmptyFile(target) && target.mtimeMs >= (at ?? 0) - CLOCK_SLACK_MS

/** Takes back a link that was left for later: the file keeps its first name alone. Nothing here needs room. */
function * undoLate (hold: Hold, doing: Doing): Steps<void> {
  const { from, to, groups, changes } = doing
  const data = dataKeyOf(groups[0] as string)
  const [hidden, source, target] = yield * statsOf([data, from as string, to as string])
  if (hidden !== undefined && (source === undefined || isEmptyFile(source))) yield * moveFile(data, from as string)
  if (tookName(doing, target)) yield * discard(to as string)
  for (const { name, path } of changes ?? []) yield * put(hold, { name, path, target: null })
  yield * discardEach(spareNames(doing))
}

/** Makes the rest of the link that was left so, if there is one: before anything else is done with the token, or it is given back. */
function * completing (hold: Hold): Steps<void> {
  const { late } = hold
  if (late === undefined) return
  hold.late = undefined
  hold.spares = []
  try {
    yield * whole(hold, late, () => makingRest(late))
  } catch (error) {
    if (hold.over) throw error
    // The link was answered long ago, and what comes next may be what makes room for it.
    console.error('orivon shim: a hard link could not be made whole, and its new name is gone', error)
  }
}

completeWith(completing)

/**
 * A link left for later by a holder that died, or whose rest was refused. Its source was removed where it is gone: the new name has the bytes. Where the new name
 * is there and empty the link was made, or was about to be, and is made whole if the disk lets it; else it never was.
 */
function * finishLate (hold: Hold, doing: Doing): Steps<void> {
  const [from, to, id] = [doing.from as string, doing.to as string, doing.groups[0] as string]
  const [hidden, source, target] = yield * statsOf([dataKeyOf(id), from, to])
  try {
    if (hidden !== undefined) {
      if (namesOf(id).length === 2 && target !== undefined && isEmptyFile(target) && (source !== undefined || (yield * makeFile(from)))) return
    } else if (source === undefined) {
      yield * discardEach([...(doing.changes ?? []).map(({ name }) => fileOf(name)), ...spareNames(doing)])
      return
    } else if (source.isFile && tookName(doing, target) && (doing.spares !== undefined || namesOf(id).length === 2)) {
      yield * makingRest(doing)
      return
    }
  } catch (error) {
    if (hold.over) throw error
  }
  yield * undoLate(hold, doing)
}

/** Finishes or undoes what `doing` says was half done, from what the files are, and has every realm read the entries again. */
function * putRight (hold: Hold, doing: Doing): Steps<void> {
  yield * readAll(hold)
  if (doing.late === true) {
    yield * finishLate(hold, doing)
    yield * readAll(hold)
  }
  if (doing.op === 'rename' && doing.from !== undefined && doing.to !== undefined && (yield * statOf(doing.from)) === undefined && (yield * statOf(doing.to)) !== undefined) {
    for (const change of doing.changes ?? []) yield * put(hold, change)
    yield * readAll(hold)
  }
  for (const id of doing.groups) yield * settle(hold, id, doing.op === 'link' ? doing.from : undefined)
  for (const key of doing.keys) {
    const entry = entryAt(key)
    if (entry === undefined || bytesOf(entry) !== undefined) continue
    const at = yield * statOf(key)
    if (at === undefined || !isEmptyFile(at)) yield * put(hold, removal(key, entry))
  }
  yield * discardEach(spareNames(doing))
  yield * hold.restart()
  yield * readAll(hold)
  told(hold, [])
}

/** Puts the group `id` right: `source` is the name whose bytes were being moved to the hidden file, the one name that is made again when it is missing. */
function * settle (hold: Hold, id: string, source: string | undefined): Steps<void> {
  const data = dataKeyOf(id)
  const hidden = yield * statOf(data)
  const left: string[] = []
  for (const key of namesOf(id)) {
    const entry = entryAt(key) as Entry
    const at = yield * statOf(key)
    if (hidden !== undefined && at === undefined && key === source && (yield * makeFile(key))) left.push(key)
    else if (hidden !== undefined && at !== undefined && isEmptyFile(at)) left.push(key)
    else yield * put(hold, removal(key, entry))
  }
  if (hidden === undefined || left.length > 1) return
  const [sole] = left
  if (sole === undefined) {
    yield * discard(data)
    return
  }
  yield * moveFile(data, sole)
  putBack.push([data, sole])
  yield * put(hold, removal(sole, entryAt(sole) as Entry))
}

/** The bytes a dead holder's change left to be put back under the last name of their file: their times and modes follow. */
const putBack: Array<readonly [string, string]> = []

/**
 * Hard links from before the store kept a state: whatever made them left them whole or half made, so each file with names is
 * put right, and the site is one that has a hard link from here on.
 */
function adopting (): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    if (hold.state.hard) return {}
    const ids = new Set([...liveEntries().values()].flatMap((entry) => bytesOf(entry) ?? []))
    for (const id of ids) {
      const [only, ...others] = namesOf(id)
      yield * settle(hold, id, others.length === 0 ? only : undefined)
    }
    yield * hold.restart()
    yield * readAll(hold)
    told(hold, [])
    return {}
  }
}

/** Removes the entries this realm found to lead nowhere, unless their file is a link's again. */
function * clean (hold: Hold): Steps<void> {
  if (deadEntries().size === 0) return
  const dead: Array<[string, Entry]> = []
  for (const [key, entry] of deadEntries()) {
    const at = yield * statOf(key)
    if (at === undefined || !isEmptyFile(at)) dead.push([key, entry])
    else follows(hold.state, [{ name: entry.file, path: key, ...linkOf(entry) }])
  }
  if (dead.length === 0) return
  const rest = yield * leaving(new Set(dead.map(([key]) => key)), dead)
  const changes = [...dead.map(([key, entry]) => removal(key, entry)), ...rest.changes]
  yield * making(hold, changes, { op: 'check', keys: dead.map(([key]) => key), groups: rest.groups }, function * () {
    for (const [key, entry] of dead) yield * put(hold, removal(key, entry))
    yield * rest.run(hold)
  })
}

/** What removing names means for the names they shared bytes with. */
interface Leaving {
  readonly groups: readonly string[]
  readonly changes: readonly Change[]
  readonly moved: ReadonlyArray<readonly [string, string]>
  readonly gone: readonly string[]
  readonly run: (hold: Hold) => Steps<void>
}

/** With one name left the bytes go back under it, in one rename over its empty file; with none they go. `keep` are names that stay but move. */
function * leaving (keys: ReadonlySet<string>, from: ReadonlyArray<readonly [string, Entry]>, keep: ReadonlySet<string> = new Set()): Steps<Leaving> {
  const groups = [...new Set(from.flatMap(([, entry]) => bytesOf(entry) ?? []))]
  const changes: Change[] = []
  const moved: Array<readonly [string, string]> = []
  const gone: string[] = []
  for (const id of groups) {
    const data = dataKeyOf(id)
    const rest = namesOf(id).filter((key) => !keys.has(key))
    const [sole] = rest
    if (rest.length > 1 || (sole !== undefined && keep.has(sole))) continue
    if (sole !== undefined) {
      const at = yield * statOf(sole)
      changes.push(removal(sole, entryAt(sole) as Entry))
      if (at !== undefined && isEmptyFile(at)) {
        moved.push([data, sole])
        continue
      }
    }
    gone.push(data)
  }
  return {
    groups,
    changes,
    moved,
    gone,
    run: function * (hold) {
      for (const [data, sole] of moved) yield * moveFile(data, sole)
      for (const data of gone) yield * discard(data)
      for (const change of changes) yield * put(hold, change)
    }
  }
}

// ---- The changes ------------------------------------------------------------------------------------------------------

/** Node's checks of the place a new name goes to, after its source's: it must be free, in a folder that exists. */
function * refusedAt (to: string): Steps<Outcome | undefined> {
  const [there, folder] = yield * statsOf([to, ...isRootPath(dirname(to)) ? [] : [dirname(to)]])
  return refusalAt(to, there, folder)
}

function refusalAt (to: string, there: FileStat | undefined, parent: FileStat | undefined): Outcome | undefined {
  if (there !== undefined) return { errno: 'EEXIST' }
  bury(to)
  if (isRootPath(dirname(to))) return undefined
  return parent === undefined ? { errno: 'ENOENT' } : parent.isDirectory ? undefined : { errno: 'ENOTDIR' }
}

/**
 * A second name for the file at `from`. A file with one name has its bytes moved to a hidden file first: its entry is
 * written (it leads nowhere while the file still holds its bytes), the file is renamed, an empty one is made in its place.
 * A file that is open meanwhile stays the same file. A symbolic link gets a second name with the same target.
 */
export function linking (from: string, to: string): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    // Most new names are the only one a moment later, when the first is removed: only what needs room on the disk is made until it is known.
    // Not before every realm of the site asks where it finds an empty file.
    if (hold.mayWait && hold.state.hard && !hasEntry(from) && !hasEntry(to)) {
      const outcome = yield * linkingLate(hold, from, to)
      if (outcome !== undefined) return outcome
    }
    const [source, there, folder] = yield * statsOf([from, to, ...isRootPath(dirname(to)) ? [] : [dirname(to)]])
    if (source === undefined) {
      bury(from)
      return { errno: 'ENOENT' }
    }
    const refused = refusalAt(to, there, folder)
    if (refused !== undefined) return refused
    if (source.isDirectory) return { errno: 'EPERM' }
    if (!isEmptyFile(source)) bury(from)
    const held = entryAt(from)
    const group = held?.hard !== undefined ? held : held !== undefined ? { target: held.target, hard: newId(), soft: true } : groupOf(newId())
    const used = usedNames()
    const [first, second] = [held?.hard === undefined ? setting(from, group, used) : undefined, setting(to, group, used)]
    const id = bytesOf(group)
    const data = id === undefined || held !== undefined ? undefined : dataKeyOf(id)
    const changes = first === undefined ? [second] : [first, second]
    const taken = yield * making(hold, changes, { op: 'link', keys: [to], groups: id === undefined ? [] : [id], from }, function * () {
      if (first !== undefined) yield * put(hold, first)
      if (data !== undefined) {
        yield * moveFile(from, data)
        yield * makeFile(from)
      }
      yield * put(hold, second)
      if (yield * makeFile(to)) return false
      // Something that does not go through the store took the name since it was looked at.
      const at = yield * statOf(to)
      return at === undefined || !isEmptyFile(at)
    })
    if (!taken) return { done: true, ...(data === undefined ? {} : { moved: [[from, data]] }) }
    bury(to)
    yield * clean(hold)
    return { errno: 'EEXIST' }
  }
}

/**
 * A second name for a file that has one, of which the new name alone is made (`Doing.late`). What is at the two names is looked at while the state is written. Undefined, with
 * nothing done, for an empty file, which a name that is taken could not be told from.
 */
function * linkingLate (hold: Hold, from: string, to: string): Steps<Outcome | undefined> {
  const id = newId()
  const used = usedNames()
  const changes = [setting(from, groupOf(id), used), setting(to, groupOf(id), used)]
  const room = Math.max(...changes.map((change) => encodeEntry(change as LinkEntry).length), SPARE_BYTES)
  const old = hold.spareBytes < room ? hold.spares : []
  const made = hold.inPlace && (hold.spares.length === 0 || old.length > 0) ? changes.map(() => `t${newId()}`) : []
  if (made.length > 0) [hold.spares, hold.spareBytes] = [made, room]
  const late: Doing = { op: 'link', keys: [to], groups: [id], from, to, changes, late: true, at: Date.now(), ...(hold.inPlace ? { spares: hold.spares } : {}) }
  const files = hold.inPlace ? made.map((name) => [fileOf(name), spare(room)] as const) : changes.map((change) => [fileOf(change.name), encodeEntry(change as LinkEntry)] as const)
  let looked: ReadonlyArray<FileStat | undefined>
  try {
    looked = (yield * hold.plan(changes, true, late, lookingAt([from, to], files))) as ReadonlyArray<FileStat | undefined>
  } catch (error) {
    // No room was kept: nothing may take these for spares, and the state, where it says the link is being made, is taken back.
    hold.spares = []
    yield * discardEach([...old, ...made].map(fileOf))
    yield * takeBack(hold, changes, id)
    throw error
  }
  const [source, there] = looked
  if (old.length > 0) yield * discardEach(old.map(fileOf))
  heardOf(hold.state)
  told(hold, [])
  const refused = source === undefined ? 'ENOENT' : there !== undefined ? 'EEXIST' : source.isDirectory ? 'EPERM' : undefined
  if (refused !== undefined || isEmptyFile(source as FileStat)) {
    yield * takeBack(hold, changes, id)
    return refused === undefined ? undefined : { errno: refused }
  }
  let taken: boolean
  try {
    taken = !(yield * makeFile(to))
  } catch (error) {
    // Its folder is not there, or no name can be made in it. Nothing was.
    yield * takeBack(hold, changes, id)
    const why = isMissing(error) || (error as { platformCode?: unknown }).platformCode === 'ENOTDIR' ? yield * refusedAt(to) : undefined
    if (why === undefined) throw error
    return why
  }
  if (taken) {
    yield * takeBack(hold, changes, id)
    return { errno: 'EEXIST' }
  }
  follows(hold.state, changes)
  told(hold, changes)
  hold.late = late
  // Until it is written out the first name's file holds the bytes, by which this realm's own `fs` would take it for no link.
  askNext()
  return { done: true, moved: [[from, dataKeyOf(id)]], late: true }
}

const nothingLeft = (changes: readonly Change[]): Change[] => changes.map(({ name, path }) => ({ name, path, target: null }))

/** The names of the group `id` that `changes` gave are nobody's: nothing leads to them. */
function * takeBack (hold: Hold, changes: readonly Change[], id: string): Steps<void> {
  const none = nothingLeft(changes)
  yield * hold.plan(none, false, { op: 'check', keys: [], groups: [id] })
  if (!hold.inPlace) yield * discardEach(none.map(({ name }) => fileOf(name)))
  follows(hold.state, none)
  told(hold, none)
}

/** A symbolic link at `key`: its entry first, so an empty file another realm finds there has one. */
export function symlinking (key: string, target: string): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    const refused = yield * refusedAt(key)
    if (refused !== undefined) return refused
    const change = setting(key, { target }, usedNames())
    const made = yield * making(hold, [change], { op: 'check', keys: [key], groups: [] }, function * () {
      yield * put(hold, change)
      return yield * makeFile(key)
    })
    if (made) return { done: true }
    const at = yield * statOf(key)
    if (at === undefined || !isEmptyFile(at)) bury(key)
    yield * clean(hold)
    return { errno: 'EEXIST' }
  }
}

/** The removal of the one path `key`. */
export function unlinking (key: string): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    const { late } = hold
    if (late?.from === key) {
      // The first name goes before anything was made for two: the bytes go under the other, over its empty file.
      const { groups: [id], to, changes } = late
      // Where that fails the link is made whole or taken back, and is not left for later any more.
      hold.late = undefined
      yield * whole(hold, late, () => moveFile(key, to as string))
      const none = nothingLeft(changes ?? [])
      yield * hold.note(none, { op: 'check', keys: [], groups: [id as string], ...(late.spares === undefined ? {} : { spares: hold.spares }) })
      if (late.spares === undefined) yield * discardEach(none.map(({ name }) => fileOf(name)))
      follows(hold.state, none)
      told(hold, none)
      return { done: true, moved: [[dataKeyOf(id as string), to as string]], late: true }
    }
    yield * begin(hold)
    const entry = entryAt(key)
    if (entry === undefined) {
      yield * removeFile(key)
      return { done: true }
    }
    const at = yield * statOf(key)
    if (at === undefined || !isEmptyFile(at)) {
      bury(key)
      yield * clean(hold)
      if (at === undefined) return { errno: 'ENOENT' }
      yield * removeFile(key)
      return { done: true }
    }
    const rest = yield * leaving(new Set([key]), [[key, entry]])
    const gone = removal(key, entry)
    yield * making(hold, [gone, ...rest.changes], { op: 'check', keys: [key], groups: rest.groups }, function * () {
      yield * removeFile(key)
      yield * put(hold, gone)
      yield * rest.run(hold)
    })
    return { done: true, moved: rest.moved, gone: rest.gone }
  }
}

/** A rename: the entries at and inside `from` go to `to`, and any at or inside `to` are gone. */
export function renaming (from: string, to: string): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    const [here, there] = [entryAt(from), entryAt(to)]
    // Two names of one file: Node does nothing.
    if (from !== to && here?.hard !== undefined && here.hard === there?.hard) return { done: true, same: true }
    const moving = from === to ? [] : [...liveEntries()].filter(([key]) => under(key, from))
    const losing = from === to ? [] : [...liveEntries()].filter(([key]) => under(key, to) && !under(key, from))
    if (moving.length + losing.length === 0) {
      yield * moveFile(from, to)
      return { done: true }
    }
    if ((yield * statOf(from)) === undefined) {
      bury(from)
      return { errno: 'ENOENT' }
    }
    const used = usedNames()
    const made = moving.map(([key, entry]) => setting(`${to}${key.slice(from.length)}`, entry, used))
    const kept = new Set(made.map(({ path }) => path))
    const dropped = [...moving, ...losing].filter(([key]) => !kept.has(key)).map(([key, entry]) => removal(key, entry))
    const rest = yield * leaving(new Set(losing.map(([key]) => key)), losing, new Set(moving.map(([key]) => key)))
    const own = [...made, ...dropped]
    const changes = [...own, ...rest.changes]
    yield * making(hold, changes, { op: 'rename', keys: [], groups: rest.groups, from, to, changes: own }, function * () {
      yield * moveFile(from, to)
      for (const change of own) yield * put(hold, change)
      yield * rest.run(hold)
    })
    return { done: true, moved: rest.moved, gone: rest.gone }
  }
}

/**
 * Drops the entries of links in the folder `key` whose files are gone, and nothing else: an `rmdir` then removes the
 * folder only while it is empty, so what was saved in it since it was listed keeps it.
 */
export function emptying (key: string): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    const gone: Array<[string, Entry]> = []
    for (const [name, entry] of [...liveEntries()].filter(([name]) => under(name, key))) {
      const at = yield * statOf(name)
      if (at === undefined || !isEmptyFile(at)) gone.push([name, entry])
    }
    if (gone.length === 0) return {}
    const keys = gone.map(([name]) => name)
    const rest = yield * leaving(new Set(keys), gone)
    const own = gone.map(([name, entry]) => removal(name, entry))
    yield * making(hold, [...own, ...rest.changes], { op: 'check', keys, groups: rest.groups }, function * () {
      for (const change of own) yield * put(hold, change)
      yield * rest.run(hold)
    })
    return { gone: rest.gone, moved: rest.moved }
  }
}

/**
 * The removal of `key` and everything in it. With a name in it the folder is moved out of the way whole, so a holder that
 * dies leaves either the folder with its names or neither; the caller deletes what was moved.
 */
export function clearing (key: string): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    const inside = [...liveEntries()].filter(([name]) => under(name, key))
    if (inside.length === 0 || (yield * statOf(key)) === undefined) return {}
    const keys = inside.map(([name]) => name)
    const rest = yield * leaving(new Set(keys), inside)
    const own = inside.map(([name, entry]) => removal(name, entry))
    const trash = fileOf(`${TRASH_NAME}${newId()}`)
    const away = yield * making(hold, [...own, ...rest.changes], { op: 'check', keys, groups: rest.groups }, function * () {
      let there = true
      try {
        yield * moveFile(key, trash)
      } catch {
        // Windows moves no folder with a file open in it.
        yield * removeFile(key, true)
        there = false
      }
      for (const change of own) yield * put(hold, change)
      yield * rest.run(hold)
      return there
    })
    return { done: true, gone: rest.gone, moved: rest.moved, ...(away ? { trash } : {}) }
  }
}

// ---- What was done by path before a realm knew of a link ----------------------------------------------------------------

/** What this realm last did to a path as a plain file, when it last wrote it whole, and where it moved it. */
interface Plain {
  readonly did: 'removed' | 'moved' | 'wrote' | 'appended'
  readonly wroteAt?: number
  readonly to?: string | undefined
}

/**
 * What this realm did by path on a site it knows no hard link of: kept in memory alone, so it costs the site nothing. When
 * another realm says it had linked such a path before this one did it, `mending` puts it right.
 */
const plain = new Map<string, Plain>()
const PLAIN_LIMIT = 512

/** Remembers what this realm did by path; true when it learned with the answer that names share bytes, and has to put it right now. */
export function didPlainly (key: string, did: Plain['did'], to?: string): boolean {
  if (isShared()) return true
  const wroteAt = did === 'wrote' ? Date.now() : did === 'appended' ? plain.get(key)?.wroteAt : undefined
  plain.delete(key)
  plain.set(key, { did, to, ...(wroteAt === undefined ? {} : { wroteAt }) })
  if (plain.size > PLAIN_LIMIT) plain.delete(plain.keys().next().value as string)
  return false
}

/** The bytes a plain write left in a name's own file go to the hidden one, and the name's file is empty again. */
function * absorb (hold: Hold, key: string, id: string, appended: boolean): Steps<void> {
  const data = dataKeyOf(id)
  const written = yield * readBytes(key)
  const before = appended ? yield * readBytes(data) : NOTHING
  const whole = new Uint8Array(before.length + written.length)
  whole.set(before)
  whole.set(written, before.length)
  yield * writeBytes(data, whole)
  yield * writeBytes(key, NOTHING)
}

/**
 * Puts right what this realm did to `key`, or to the folder `key` with names in it, by path after another one had made the
 * names, `linkedAt` by the clock they share.
 */
function mending (key: string, { did, to, wroteAt }: Plain, linkedAt: number): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    for (const [name, entry] of [...liveEntries()].filter(([name]) => under(name, key))) {
      const id = bytesOf(entry)
      if (id === undefined) continue
      const at = yield * statOf(name)
      if (at !== undefined) {
        if (!at.isFile || at.size === 0) continue
        // Bytes this realm wrote before the name was made went to the hidden file with it: what is here is another's to put right.
        if (did === 'appended') yield * absorb(hold, name, id, wroteAt === undefined || wroteAt <= linkedAt)
        else if (did === 'wrote' && (wroteAt === undefined || wroteAt >= linkedAt)) yield * absorb(hold, name, id, false)
        continue
      }
      const target = did === 'moved' && to !== undefined ? `${to}${name.slice(key.length)}` : undefined
      const moved = target === undefined ? undefined : yield * statOf(target)
      if (target === undefined || moved === undefined || !isEmptyFile(moved) || entryAt(target) !== undefined) {
        bury(name)
        continue
      }
      const changes = [setting(target, entry, usedNames()), removal(name, entry)]
      yield * making(hold, changes, { op: 'check', keys: [], groups: [id] }, function * () {
        for (const change of changes) yield * put(hold, change)
      })
    }
    yield * clean(hold)
    return {}
  }
}

/**
 * A whole-file write this realm made to a path that was a name of the group `id` without its knowing: the bytes went to the
 * name's own file, wherever that is by now. They go to the hidden one, and the names' files are empty again. Not `done`
 * when the group is no more: the call is made again.
 */
export function absorbing (id: string, bytes: Uint8Array): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    const names = namesOf(id)
    if (names.length === 0) return {}
    yield * writeBytes(dataKeyOf(id), bytes)
    for (const key of names) {
      const at = yield * statOf(key)
      if (at?.isFile === true && at.size > 0) yield * writeBytes(key, NOTHING)
    }
    return { done: true }
  }
}

/**
 * A whole write to `key`, a path as its caller resolved it: into the hidden file when it is one or is a name of it now. No link
 * is made of the file, and no name of it goes, between the look and the write. Not `done` when the path leads elsewhere by now.
 */
export function writing (key: string, bytes: Uint8Array): (hold: Hold) => Steps<Outcome> {
  return function * (hold) {
    yield * begin(hold)
    const group = dataIdOf(key)
    if (group !== undefined && namesOf(group).length === 0) return {}
    const entry = entryAt(key)
    const at = entry === undefined ? undefined : yield * statOf(key)
    const id = at !== undefined && isEmptyFile(at) ? bytesOf(entry) : undefined
    if (at !== undefined && isEmptyFile(at) && id === undefined) return {}
    if (entry !== undefined && id === undefined) {
      bury(key)
      yield * clean(hold)
    }
    yield * writeBytes(id === undefined ? key : dataKeyOf(id), bytes)
    return { done: true }
  }
}

onStore((notice) => {
  if (notice.kind !== 'links' || plain.size === 0) return
  for (const name of notice.names) {
    for (let key = name; ; key = dirname(key)) {
      const what = plain.get(key)
      if (what !== undefined) {
        plain.delete(key)
        change(['mending', key, what, notice.at]).catch(() => {})
        break
      }
      if (dirname(key) === key || dirname(key) === '.') break
    }
  }
})

// ---- Running a change ---------------------------------------------------------------------------------------------------

/** Moves and drops the times and modes kept of what the change moved and removed. */
function followRecords ({ moved = [], gone = [] }: Outcome): boolean {
  for (const [from, to] of moved) moveTimes(from, to)
  for (const data of gone) setRecord(data, null)
  return moved.length + gone.length > 0
}

/** What this realm put back for a dead holder joins what its own change moved. */
const withPutBack = (outcome: Outcome): Outcome => putBack.length === 0 ? outcome : { ...outcome, moved: [...outcome.moved ?? [], ...putBack.splice(0)] }

const BODIES = { adopting, linking, symlinking, unlinking, renaming, clearing, emptying, writing, absorbing, mending }

/** A change by its name and arguments, so that the realm which serves a Worker can be asked for it. */
export type Order = { [K in keyof typeof BODIES]: readonly [K, ...Parameters<(typeof BODIES)[K]>] }[keyof typeof BODIES]

const bodyOf = ([name, ...args]: Order): (hold: Hold) => Steps<Outcome> => (BODIES[name] as (...rest: unknown[]) => (hold: Hold) => Steps<Outcome>)(...args)

/** Has the Workers this realm serves ask it for their changes. */
;(globalThis as { [STORE_CHANGE]?: (order: Order | readonly ['looking']) => Promise<Answer> })[STORE_CHANGE] = async (order) => {
  const further = await changingThere(order)
  if (further !== undefined) {
    if (!arrived(further.state)) await refresh()
    return further
  }
  if (order[0] === 'looking') {
    const state = await stateNow()
    return { outcome: state, state, realm: contextId }
  }
  let state: State | undefined
  const body = bodyOf(order)
  const outcome = await changing(function * (hold) {
    const came = yield * body(hold)
    state = hold.state
    return withPutBack(came)
  }, true)
  return { outcome, state: state as State, realm: contextId }
}

adoptWith({ ask: async () => { await change(['adopting']) }, block: () => { changeSync('fs', ['adopting']) } })

/** What this realm remembers of the paths a change made elsewhere touched is old: of every path, where they are not known. */
function touchedBy (order: Order, { state }: Answer): void {
  const listed = ['linking', 'unlinking', 'renaming', 'symlinking'].includes(order[0]) ? changedBefore(state) : undefined
  madeElsewhere(listed === undefined ? undefined : [...new Set([...order.slice(1) as string[], ...listed])])
}

/** Whether what the realm that serves this Worker answered shows that somebody else was at work in the site: then what is remembered of any path may be old. */
function tellsOfOthers ([, ...own]: Order, { outcome, state }: Answer): boolean {
  if ((outcome as Outcome).errno !== undefined) return true
  const listed = changedBefore(state)
  // The other names of a file it asked about change with it.
  const files = new Set(own.map((mine) => typeof mine === 'string' ? entryAt(mine)?.hard : undefined))
  const its = (path: string): boolean => {
    const id = entryAt(path)?.hard
    return dataIdOf(path) !== undefined || (id !== undefined && files.has(id)) || own.some((mine) => typeof mine === 'string' && under(path, mine))
  }
  return listed === undefined || !listed.every(its)
}

async function askedThere (order: Order): Promise<Answer | undefined> {
  let there: Answer | undefined
  try {
    there = await changingThere(order)
  } catch (error) {
    newsFromOutside()
    throw error
  }
  if (there !== undefined && tellsOfOthers(order, there)) newsFromOutside()
  return there
}

export async function change (order: Order): Promise<Outcome> {
  const there = await askedThere(order)
  if (there !== undefined) touchedBy(order, there)
  const outcome = there === undefined ? withPutBack(await changing(bodyOf(order))) : there.outcome as Outcome
  // The change is made: a table that cannot be read now is read at the next call.
  if (there !== undefined && !arrived(there.state)) await refresh().catch(() => {})
  // Whoever looks at the file next has the rest of its link made.
  else if (there !== undefined && order[0] === 'linking' && outcome.late === true) doubtState()
  else if (there !== undefined) stateIs(there.state)
  if ((outcome.moved?.length ?? 0) > 0) await loadRecords()
  // Where one change of the file follows another, what is kept of it is written once, a moment later.
  if (outcome.late === true) holdingWrites(() => followRecords(outcome))
  else if (followRecords(outcome)) await flushDueRecords().catch(() => {})
  return outcome
}

/** `change`, blocking. */
export function changeSync (api: string, order: Order): Outcome {
  const there = changingThereSync(order)
  if (there !== undefined) touchedBy(order, there)
  if (there !== undefined && !arrived(there.state)) refreshSync()
  const outcome = there === undefined ? withPutBack(changingSync(api, bodyOf(order))) : there.outcome as Outcome
  if (followRecords(outcome)) {
    try { flushRecordsSync(api) } catch { /* kept for the next write */ }
  }
  return outcome
}
