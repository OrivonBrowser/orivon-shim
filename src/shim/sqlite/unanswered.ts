/** Whether the host did not carry a call out: the site has no calls left, asked again for as long as a caller may wait, or it came too late. Nothing is known of the file then. */
export const isUnanswered = (error: unknown): boolean => ['limit', 'timeout'].includes(String((error as { orivonCode?: unknown } | null)?.orivonCode))

/**
 * Whether what a call was refused for passes: somebody has the file open, on Windows, or the host did not carry the call out. A lock
 * that could not be asked for so is not to be had now, and SQLite asks again for as long as `timeout` says. A full disk or quota stays full.
 */
export function isPassing (error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown, message?: unknown }
  if (code === 'EPERM' || code === 'EBUSY') return true
  return isUnanswered(error) && code !== 'ENOSPC' && !/quota/.test(String(message))
}
