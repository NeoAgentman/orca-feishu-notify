// The small set of worker services shared by every module that runs inside the trusted worker
// (delivery, outbox, Needs you, onboarding). Built once in worker.ts.
import type { OrcaWorkerApi } from 'orca/worker'
import type { Lang, Translate } from '../i18n'
import type { PluginStateSnapshot } from '../shared/protocol'
import type { CredentialInfo, PluginSettings } from './settings'

export type WorkerContext = {
  orca: OrcaWorkerApi
  nowFn: () => number
  /** Translator for the current effective language. */
  t: () => Translate
  lang?: () => Lang
  log: (message: string) => void
  isDisposed: () => boolean
  readSettings: () => Promise<PluginSettings>
  readCredentials: () => Promise<CredentialInfo>
  /** Rebuilds the state snapshot and posts it to open panels. */
  broadcast: () => Promise<PluginStateSnapshot>
  /** Best-effort desktop notification; never throws. */
  notifyDesktop: (body: string) => Promise<void>
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
