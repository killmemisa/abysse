import { setServerEdit } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

/** What a server edit refreshes once the core runs the new config. */
export const AFTER_SERVER_EDIT = [['getServerMarks'], ['getProfiles']] as const
/** Edits of one subscription go through the funnel one after another. */
export const serverEditId = (profileUid: string) => `server-edit:${profileUid}`

/** Drops the person's edit of one server; the row menu and the dialog share it. */
export async function revertServer(
  profileUid: string,
  name: string,
  messages: {
    done: string
    rejected: (message: string) => string
    busy: string
  },
) {
  const result = await mutate(() => setServerEdit(profileUid, name, null), {
    id: serverEditId(profileUid),
    revalidate: AFTER_SERVER_EDIT,
  })
  if (result.ok && result.value.status === 'valid') {
    showNotice.success(messages.done)
    return true
  }
  showNotice.error(
    result.ok && result.value.status === 'invalid'
      ? messages.rejected(result.value.message)
      : messages.busy,
  )
  return false
}
