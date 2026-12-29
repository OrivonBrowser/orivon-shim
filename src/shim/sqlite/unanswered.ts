/** Whether the host did not carry a call out: the site has no calls left, asked again for as long as a caller may wait, or it came too late. Nothing is known of the file then. */
export const isUnanswered = (error: unknown): boolean => ['limit', 'timeout'].includes(String((error as { orivonCode?: unknown } | null)?.orivonCode))
