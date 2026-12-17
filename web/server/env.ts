/**
 * A setting as stored in the environment, without what a terminal paste tends to add: surrounding whitespace,
 * bracketed-paste markers (ESC [200~ … ESC [201~) and other control characters. Secrets, ids and tokens here
 * never contain those, so removing them cannot change a correct value.
 */
export function cleanSetting(v: string | undefined): string {
  if (!v) return ''
  // eslint-disable-next-line no-control-regex
  return v.replace(/\x1b\[20[01]~/g, '').replace(/[\x00-\x1f\x7f]/g, '').trim()
}
