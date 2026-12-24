// The one user a page is, who is not root: what `os.userInfo()` answers and what a WASIX program runs as.

export const USER = { uid: 1000, gid: 1000, username: 'user', shell: '/bin/sh' } as const
