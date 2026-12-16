// SHA-256 fingerprint of a skill file's text, used to tell files the plugin wrote from files the
// person edited. Line endings are normalised so an editor switching to CRLF is not an edit.
import { createHash } from 'node:crypto'

export function fingerprint(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}
