/**
 * The answer of one of the browser's own records, which an app needs before it can start. A browser that is busy, as one
 * just opened on a slow computer is, answers after the call's own limit: it is asked again, since an app given up on here
 * stays closed until its page is reloaded.
 */
export async function answerTo<T> (ask: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await ask() } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'timeout') throw error
    }
  }
}
