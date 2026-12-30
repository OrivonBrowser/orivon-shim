// Where a name is looked for among the modules of a program, as Linux's loader has it: first the ones open to all, in the order
// they were opened, the program among the first; then the library that was opened and what it needs, breadth first. RTLD_DEEPBIND
// turns the two round. Handles only: the kernel, which says which functions of a library others define before it, and every
// thread's linker keep one of these alike.

import { MAIN_HANDLE } from './log.js'

export interface Member {
  readonly handle: number
  /** The libraries it was linked with, in its own order. */
  readonly needs: readonly number[]
  readonly preload?: boolean | undefined
}

export interface Opened {
  /** The library asked for; the program for what comes with it. */
  readonly root: number
  readonly global: boolean
  readonly deep?: boolean | undefined
}

export class Scopes {
  readonly #needs = new Map<number, readonly number[]>()
  /** The library each was opened with. */
  readonly #root = new Map<number, number>()
  readonly #deep = new Set<number>()
  #global: number[] = []
  #orders = new Map<number, readonly number[]>()

  constructor (from?: Scopes) {
    if (from === undefined) return
    this.#needs = new Map(from.#needs)
    this.#root = new Map(from.#root)
    this.#deep = new Set(from.#deep)
    this.#global = [...from.#global]
  }

  /** The program and what it was linked with (`needs`); what LD_PRELOAD named comes before both, as the C library is in the program. */
  start (members: readonly Member[], needs: readonly number[]): void {
    this.#needs.set(MAIN_HANDLE, needs)
    this.#take(members, { root: MAIN_HANDLE, global: true })
    const preloads = members.filter((member) => member.preload === true).map((member) => member.handle)
    this.#global = [...new Set([...preloads, MAIN_HANDLE, ...preloads.flatMap((handle) => this.group(handle)), ...this.group(MAIN_HANDLE)])]
  }

  #take (members: readonly Member[], { root, deep }: Opened): void {
    for (const { handle, needs } of members) {
      this.#needs.set(handle, needs)
      this.#root.set(handle, root)
      if (deep === true) this.#deep.add(handle)
    }
    this.#orders.clear()
  }

  add (members: readonly Member[], opened: Opened): void {
    this.#take(members, opened)
    if (opened.global) this.open(opened.root)
  }

  /** `root` and all it needs are open to every module from now on. */
  open (root: number): void {
    this.#global = [...new Set([...this.#global, ...this.group(root)])]
    this.#orders.clear()
  }

  /** Whether `root` and all it needs are open to every module. */
  isOpen (root: number): boolean {
    return this.group(root).every((handle) => this.#global.includes(handle))
  }

  /** A library and what it needs, breadth first: where `dlsym` of its handle looks. The program's is all that is open. */
  group (root: number): readonly number[] {
    const found = new Set([root])
    for (const handle of found) for (const needed of this.#needs.get(handle) ?? []) found.add(needed)
    return [...found].filter((handle) => this.#needs.has(handle))
  }

  /**
   * In what order the constructors of `root` and all it needs run: what one needs before it, and of the others the last found first, as
   * glibc sorts them. Destructors go the other way.
   */
  constructed (root: number): number[] {
    const done = new Set<number>()
    const seen = new Set<number>()
    const visit = (handle: number): void => {
      if (seen.has(handle)) return
      seen.add(handle)
      for (const needed of this.#needs.get(handle) ?? []) visit(needed)
      done.add(handle)
    }
    const group = root === MAIN_HANDLE ? [MAIN_HANDLE, ...this.#global.filter((handle) => handle !== MAIN_HANDLE)] : this.group(root)
    for (const handle of [...group].reverse()) visit(handle)
    return [...done]
  }

  get global (): readonly number[] { return this.#global }

  /** Where what `handle` imports is looked for. */
  order (handle: number): readonly number[] {
    let order = this.#orders.get(handle)
    if (order === undefined) {
      const root = this.#root.get(handle)
      const local = [...(root === undefined || root === MAIN_HANDLE ? [] : this.group(root)), ...(handle === MAIN_HANDLE ? [] : this.group(handle))]
      order = [...new Set(this.#deep.has(handle) ? [...local, ...this.#global] : [...this.#global, ...local])]
      this.#orders.set(handle, order)
    }
    return order
  }

  /** What stays when only `roots` and the program are held: all they need and, by `uses`, all that their names were found in. */
  kept (roots: Iterable<number>, uses: (handle: number) => Iterable<number>): Set<number> {
    const found = new Set([MAIN_HANDLE, ...this.group(MAIN_HANDLE), ...roots])
    for (const handle of found) for (const other of [...this.#needs.get(handle) ?? [], ...uses(handle)]) found.add(other)
    return found
  }

  delete (handles: ReadonlySet<number>): void {
    for (const handle of handles) {
      this.#needs.delete(handle)
      this.#root.delete(handle)
      this.#deep.delete(handle)
    }
    this.#global = this.#global.filter((handle) => !handles.has(handle))
    this.#orders.clear()
  }
}
