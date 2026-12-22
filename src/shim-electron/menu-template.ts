// The order `Menu.buildFromTemplate` gives a template, ported from Electron 44.9.3's `lib/browser/api/menu-utils.ts`
// and `menu.ts` (MIT, `NOTICE`): `before`, `after` and the two group positions move items and groups, and a separator
// at an end or beside another is dropped. A group is what lies between two separators.

/** What of a template entry says where it goes. */
export interface Placed {
  readonly id?: unknown
  readonly type?: unknown
  readonly visible?: unknown
  readonly before?: readonly unknown[]
  readonly after?: readonly unknown[]
  readonly beforeGroupContaining?: readonly unknown[]
  readonly afterGroupContaining?: readonly unknown[]
}

const isPlainSeparator = (item: Placed): boolean =>
  item.type === 'separator' && !item.before && !item.after && !item.beforeGroupContaining && !item.afterGroupContaining

function splitGroups<T extends Placed> (items: readonly T[]): T[][] {
  const groups: T[][] = [[]]
  for (const item of items) {
    const current = groups[groups.length - 1] as T[]
    if (!isPlainSeparator(item)) current.push(item)
    else if (current.length > 0) groups.push([])
  }
  return groups.at(-1)?.length === 0 ? groups.slice(0, -1) : groups
}

/** A depth-first topological sort of `order`; a cycle is broken where it is met. */
function sortByEdges (order: readonly number[], edges: ReadonlyMap<number, number[]>): number[] {
  const sorted: number[] = []
  const marked = new Set<number>()
  const visit = (mark: number): void => {
    if (marked.has(mark)) return
    marked.add(mark)
    for (const edge of edges.get(mark) ?? []) visit(edge)
    sorted.push(mark)
  }
  for (const each of order) visit(each)
  return sorted
}

const addEdge = (edges: Map<number, number[]>, from: number, to: number): void => {
  const found = edges.get(from)
  if (found === undefined) edges.set(from, [to])
  else found.push(to)
}

const groupWith = <T extends Placed>(groups: readonly T[][], id: unknown, ignore: readonly T[]): number =>
  groups.findIndex((group) => group !== ignore && group.some((item) => item.id === id))

/** Puts a group that names, with `before` or `after`, an item of another group into that group, until none does. */
function mergeGroups<T extends Placed> (groups: T[][]): T[][] {
  const mergeOne = (): boolean => {
    for (const [i, group] of groups.entries()) {
      for (const item of group) {
        for (const id of [...(item.before ?? []), ...(item.after ?? [])]) {
          const target = groups[groupWith(groups, id, group)]
          if (target === undefined) continue
          target.push(...group)
          groups.splice(i, 1)
          return true
        }
      }
    }
    return false
  }
  while (mergeOne()) { /* one at a time: each merge moves the indices */ }
  return groups
}

function sortGroup<T extends Placed> (group: readonly T[]): T[] {
  const edges = new Map<number, number[]>()
  const indexOfId = new Map(group.map((item, i) => [item.id, i]))
  for (const [i, item] of group.entries()) {
    for (const id of item.before ?? []) {
      const to = indexOfId.get(id)
      if (to !== undefined) addEdge(edges, to, i)
    }
    for (const id of item.after ?? []) {
      const to = indexOfId.get(id)
      if (to !== undefined) addEdge(edges, i, to)
    }
  }
  return sortByEdges(group.map((_item, i) => i), edges).map((i) => group[i] as T)
}

function sortGroups<T extends Placed> (groups: T[][]): T[][] {
  const edges = new Map<number, number[]>()
  // The first position of a group that names another decides where the group goes.
  const place = (group: T[], i: number): void => {
    for (const item of group) {
      for (const id of item.beforeGroupContaining ?? []) {
        const to = groupWith(groups, id, group)
        if (to !== -1) { addEdge(edges, to, i); return }
      }
      for (const id of item.afterGroupContaining ?? []) {
        const to = groupWith(groups, id, group)
        if (to !== -1) { addEdge(edges, i, to); return }
      }
    }
  }
  groups.forEach(place)
  return sortByEdges(groups.map((_group, i) => i), edges).map((i) => groups[i] as T[])
}

function sortItems<T extends Placed> (items: readonly T[]): T[] {
  const separators = items.filter(isPlainSeparator)
  const groups = sortGroups(mergeGroups(splitGroups(items)).map(sortGroup))
  return groups.reduce<T[]>((joined, group, i) => {
    if (i > 0 && group.length > 0) joined.push(separators.shift() ?? { type: 'separator' } as T)
    return joined.concat(group)
  }, [])
}

/** A hidden item is kept where it is; a separator beside another, or at an end, is not. */
function withoutExtraSeparators<T extends Placed> (items: readonly T[]): T[] {
  const kept = (item: T): boolean => item.visible === false || item.type !== 'separator'
  return items
    .filter((item, i, all) => kept(item) || i === 0 || all[i - 1]?.type !== 'separator')
    .filter((item, i, all) => kept(item) || (i !== 0 && i !== all.length - 1))
}

/** The entries of `template` in the order Electron builds them. */
export function arrangeTemplate<T extends Placed> (template: readonly T[]): T[] {
  return withoutExtraSeparators(sortItems(template))
}
