import { commands } from './bindings'

// The card window loads only this boundary, so it does not pull in the main window's services.
export const coreAlertReady = (incident: string, height: number) =>
  commands.coreAlertReady(incident, height)

export const coreAlertClose = (incident: string, open: boolean) =>
  commands.coreAlertClose(incident, open)
