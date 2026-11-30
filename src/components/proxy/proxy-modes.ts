export const MODES = ['rule', 'global', 'direct'] as const
export type Mode = (typeof MODES)[number]

const MODE_SET = new Set<string>(MODES)
export const isMode = (value: unknown): value is Mode =>
  typeof value === 'string' && MODE_SET.has(value)
