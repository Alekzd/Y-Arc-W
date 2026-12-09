import type { UpdateStatus } from '../../shared/types'
import type { Browser } from '../browser'

/** Upstream YARC auto-updater is permanently disabled in YARC Work to protect local builds. */
export class Updater {
  readonly status: UpdateStatus = { state: 'none' }

  constructor(private readonly browser: Browser) {}

  sync(): void {}

  async check(manual: boolean): Promise<void> {
    if (manual) this.browser.toast('Upstream auto-update is disabled in YARC Work')
  }

  async apply(_notesRead = false): Promise<void> {
    this.browser.toast('Upstream auto-update is disabled in YARC Work')
  }

  actionTitle(): string {
    return this.status.state === 'none' ? '' : 'Check for Updates'
  }
}
