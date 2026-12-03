import { countryName, nodeLabel } from '../countries'

export type LabelServer = {
  name: string
  /** The person's label of the server, shown in place of its name. */
  label?: string
  code: string | null
  delay: number | null
}

/**
 * What the label at a country point names: the server hovered in the list when
 * it lies in that country, then the chosen server there unless its own label
 * already shows it, then the country itself. Naming only the country let two
 * servers of one country read as the second one («Польша» and its count, 2).
 */
export function globeLabel(
  code: string,
  {
    hovered,
    chosen,
    chosenShown,
  }: {
    hovered: LabelServer | null
    chosen: LabelServer | null
    chosenShown: boolean
  },
  language: string,
): { title: string; server: LabelServer | null } {
  const server =
    hovered?.code === code
      ? hovered
      : chosen?.code === code && !chosenShown
        ? chosen
        : null
  return {
    title: server
      ? server.label || nodeLabel(server.name, language)
      : countryName(code, language),
    server,
  }
}
