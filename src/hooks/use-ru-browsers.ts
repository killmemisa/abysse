import { getRuBrowsers, setRuBrowser } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { setCacheData, useQuery } from '@/services/query-client'

const ruBrowsersQueryKey = ['getRuBrowsers'] as const

/**
 * The browsers this computer has for the «Browser for Russia» module, and the choice. The
 * backend looks at the disk on every read, so a browser installed meanwhile shows up when the
 * window gets the focus back or the list opens.
 */
export function useRuBrowsers() {
  const { data, refetch } = useQuery({
    queryKey: ruBrowsersQueryKey,
    queryFn: getRuBrowsers,
    refetchOnWindowFocus: true,
  })
  return {
    ruBrowsers: data,
    refreshRuBrowsers: () => void refetch(),
    chooseRuBrowser: async (id: string) => {
      try {
        await mutate(() => setRuBrowser(id), {
          id: 'ru-browser',
          onFulfilled: (view) => void setCacheData(ruBrowsersQueryKey, view),
        })
      } catch {
        // The funnel has shown the failure; the choice on screen stays the saved one.
      }
    },
  }
}
