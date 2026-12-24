// What a page may only do after the person said so, asked as the web lets a page ask: at a call that follows a click,
// and never before the app used the function that needs it. A browser that refuses or lacks one answers `undefined` or
// `denied`, and the caller stays as it was.

export interface AskRealm {
  readonly navigator?: object | undefined
}

/** Whether the call being run follows a click or a key press closely enough for the browser to ask the person. */
export function clicked (realm: AskRealm): boolean {
  return (realm.navigator as { userActivation?: { isActive?: boolean } } | undefined)?.userActivation?.isActive === true
}

export interface Status {
  readonly state: string
}

/**
 * The standing of a permission now; `undefined` where the browser does not know its name. Asked afresh at each need: a
 * status once answered keeps its `state` and fires no `change` here. An undecided permission reads `denied`.
 */
export async function permission (realm: AskRealm, name: string): Promise<Status | undefined> {
  const permissions = (realm.navigator as { permissions?: { query?: (descriptor: { name: string }) => Promise<Status> } } | undefined)?.permissions
  try {
    return await permissions?.query?.({ name })
  } catch {
    return undefined
  }
}
