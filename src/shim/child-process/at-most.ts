/**
 * `work` over `items`, at most `most` of them in flight, the results in the order of the items. A page that asks for
 * thousands of files at once is refused by the browser (ERR_INSUFFICIENT_RESOURCES).
 */
export async function atMost<T, R> (most: number, items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++
      results[at] = await work(items[at] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, lane))
  return results
}
