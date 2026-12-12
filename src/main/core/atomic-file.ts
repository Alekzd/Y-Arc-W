import { closeSync, fsyncSync, openSync, renameSync, writeSync } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'

let asyncWriteSeq = 0
const asyncWriteQueues = new Map<string, Promise<void>>()

/** A crash or power cut leaves the old or the new contents; readable only by this user. */
export function writeFileAtomic(file: string, data: string | Buffer): void {
  const tmp = `${file}.tmp`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

/** Async atomic write serialized per path via unique temp file + rename, without mid-session fsync stalls. */
export function writeFileAtomicAsync(file: string, data: string | Buffer): Promise<void> {
  const prev = asyncWriteQueues.get(file) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(async () => {
    const tmp = `${file}.${process.pid}.${++asyncWriteSeq}.tmp`
    try {
      await writeFile(tmp, data, { mode: 0o600 })
      await rename(tmp, file)
    } catch (err) {
      await unlink(tmp).catch(() => {})
      throw err
    }
  })
  const tail = next.catch(() => {})
  asyncWriteQueues.set(file, tail)
  tail.finally(() => {
    if (asyncWriteQueues.get(file) === tail) asyncWriteQueues.delete(file)
  })
  return next
}
