import { nodeLabel } from '@/components/orbita/countries'
import { getServerMarks, type ServerMark } from '@/services/cmds'
import { useQuery } from '@/services/query-client'

export type ServerMarks = Record<string, ServerMark>

/**
 * The person's labels and edited servers of the running config, by the subscription's
 * server name. It is read again whenever the running config changes.
 */
export function useServerMarks(): ServerMarks | undefined {
  const { data } = useQuery({
    queryKey: ['getServerMarks'],
    queryFn: getServerMarks,
  })
  return data
}

/**
 * The name shown for a server: the person's label, else the subscription's name for the
 * screen. Groups, rules, modules and the core keep the subscription's name.
 */
export function serverLabel(
  name: string,
  language: string,
  marks: ServerMarks | undefined,
  plain: (name: string, language: string) => string = nodeLabel,
) {
  return marks?.[name]?.label || plain(name, language)
}
