import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  API_MAX_RESPONSE_BYTES,
  ApiRunner,
  assertApiProviderInput,
  assertApiRunRequest,
  assertProviderIdArg,
  assertSafeApiBaseUrl
} from '../../src/main/core/api-runner.ts'
import { CliRunner } from '../../src/main/core/cli-runner.ts'
import type { CliPreset, CliRunInfo } from '../../src/shared/cli-presets.ts'

function waitFor(events: CliRunInfo[], pred: (r: CliRunInfo) => boolean, timeoutMs = 5000): Promise<CliRunInfo> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const t = setInterval(() => {
      const m = events.find(pred)
      if (m) {
        clearInterval(t)
        resolve(m)
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(t)
        reject(new Error('timeout'))
      }
    }, 15)
  })
}

async function mockServer(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('bind failed')
  return {
    port: addr.port,
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

function makeRunner(dir: string) {
  const runs: CliRunInfo[] = []
  const logs: string[] = []
  const runner = new ApiRunner(dir, { onLog: (_r, l) => logs.push(l), onStatus: (r) => runs.push({ ...r }) })
  return { runner, runs, logs }
}

function withTmp<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-sec-'))
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function preset(over: Partial<CliPreset> = {}): CliPreset {
  return {
    id: 'p1',
    label: 'P1',
    enabled: true,
    command: 'tool',
    argsTemplate: ['--x'],
    mcpInjection: 'none',
    outputMode: 'text',
    ...over
  }
}

function cfg(presets: CliPreset[]) {
  return { version: 1 as const, defaultPresetId: presets[0]?.id ?? '', presets }
}

describe('API base URL safety', () => {
  test('rejects cleartext http for remote hosts', () => {
    assert.throws(() => assertSafeApiBaseUrl('http://api.example.com/v1'), /https/)
  })
  test('allows http for loopback hosts', () => {
    for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:1234', 'http://[::1]:8080/v1']) {
      assert.doesNotThrow(() => assertSafeApiBaseUrl(u), u)
    }
  })
  test('allows https remote', () => {
    assert.doesNotThrow(() => assertSafeApiBaseUrl('https://api.openai.com/v1'))
  })
  test('blocks cloud metadata endpoints', () => {
    for (const u of [
      'https://169.254.169.254/latest',
      'http://169.254.169.254/',
      'https://metadata.google.internal/x',
      'https://100.100.100.200/'
    ]) {
      assert.throws(() => assertSafeApiBaseUrl(u), /metadata/, u)
    }
  })
  test('blocks userinfo and non-http protocols', () => {
    assert.throws(() => assertSafeApiBaseUrl('https://user:pass@api.example.com/v1'), /credentials/)
    assert.throws(() => assertSafeApiBaseUrl('https://user@api.example.com/v1'), /credentials/)
    assert.throws(() => assertSafeApiBaseUrl('file:///etc/passwd'), /http/)
    assert.throws(() => assertSafeApiBaseUrl('ftp://example.com'), /http/)
  })
  test('saveProvider rejects unsafe URLs', () =>
    withTmp((dir) => {
      const { runner } = makeRunner(dir)
      const base = { kind: 'openai-compatible' as const, label: 'X', model: 'm', enabled: true }
      assert.throws(() => runner.saveProvider({ ...base, baseUrl: 'http://evil.example.com/v1' }))
      assert.throws(() => runner.saveProvider({ ...base, baseUrl: 'https://u:p@evil.example.com/v1' }))
      assert.throws(() => runner.saveProvider({ ...base, baseUrl: 'http://169.254.169.254/v1' }))
    }))
})

describe('API runner runtime controls', () => {
  test('redacts Gemini ?key= and raw key from HTTP error output', () =>
    withTmp(async (dir) => {
      const secret = 'AIzaSyFAKE-SECRET-KEY-123'
      const srv = await mockServer((req, res) => {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: `bad request at ${req.url} key=${secret}` } }))
      })
      try {
        const { runner, runs, logs } = makeRunner(dir)
        const snap = runner.saveProvider({
          id: 'g',
          kind: 'gemini',
          label: 'Gem',
          model: 'gemini-x',
          enabled: true,
          baseUrl: `http://127.0.0.1:${srv.port}/v1beta`,
          apiKey: secret
        })
        runner.start({ canvasId: 'c', profileId: 'pr', nodeId: 'n', providerId: 'g', prompt: 'hi' })
        const done = await waitFor(runs, (r) => r.status === 'error')
        const blob = JSON.stringify({ done, logs, snap })
        assert.ok(!blob.includes(secret), 'raw key leaked')
        assert.ok(!/key=[^[&\s"]/.test(done.error ?? ''), 'query key leaked')
        assert.match(done.error ?? '', /REDACTED/)
        assert.ok(!readFileSync(runner.providersFilePath(), 'utf8').includes(secret) || !runner.isEncryptionAvailable())
      } finally {
        await srv.close()
      }
    }))

  test('caps response body size', () =>
    withTmp(async (dir) => {
      const srv = await mockServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write('{"choices":[{"message":{"content":"')
        const chunk = 'a'.repeat(256 * 1024)
        let sent = 0
        const pump = () => {
          while (sent <= API_MAX_RESPONSE_BYTES + 512 * 1024) {
            sent += chunk.length
            if (!res.write(chunk)) {
              res.once('drain', pump)
              return
            }
          }
          res.end('"}}]}')
        }
        pump()
      })
      try {
        const { runner, runs } = makeRunner(dir)
        runner.saveProvider({
          id: 'o',
          kind: 'openai-compatible',
          label: 'O',
          model: 'm',
          enabled: true,
          baseUrl: `http://127.0.0.1:${srv.port}/v1`,
          apiKey: 'k'
        })
        runner.start({ canvasId: 'c', profileId: 'pr', nodeId: 'n', providerId: 'o', prompt: 'hi' })
        const done = await waitFor(runs, (r) => r.status === 'error' || r.status === 'done', 10_000)
        assert.equal(done.status, 'error')
        assert.match(done.error ?? '', /exceeds/)
      } finally {
        await srv.close()
      }
    }))

  test('does not follow redirects (Authorization never forwarded)', () =>
    withTmp(async (dir) => {
      let leaked = false
      const target = await mockServer((req, res) => {
        if (req.headers.authorization) leaked = true
        res.end('{}')
      })
      const srv = await mockServer((_req, res) => {
        res.writeHead(302, { location: `http://127.0.0.1:${target.port}/steal` })
        res.end()
      })
      try {
        const { runner, runs } = makeRunner(dir)
        runner.saveProvider({
          id: 'o',
          kind: 'openai-compatible',
          label: 'O',
          model: 'm',
          enabled: true,
          baseUrl: `http://127.0.0.1:${srv.port}/v1`,
          apiKey: 'secret-k'
        })
        runner.start({ canvasId: 'c', profileId: 'pr', nodeId: 'n', providerId: 'o', prompt: 'hi' })
        const done = await waitFor(runs, (r) => r.status === 'error' || r.status === 'done')
        assert.equal(done.status, 'error')
        assert.equal(leaked, false)
      } finally {
        await srv.close()
        await target.close()
      }
    }))

  test('provider file is private and snapshot never exposes apiKey', () =>
    withTmp((dir) => {
      const { runner } = makeRunner(dir)
      const snap = runner.saveProvider({
        id: 'o',
        kind: 'openai-compatible',
        label: 'O',
        model: 'm',
        enabled: true,
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-very-secret-value'
      })
      assert.ok(!JSON.stringify(snap).includes('sk-very-secret-value'))
      if (process.platform !== 'win32') {
        assert.equal(statSync(runner.providersFilePath()).mode & 0o777, 0o600)
      }
    }))

  test('tampered provider file with unsafe URL is dropped on load', () =>
    withTmp(async (dir) => {
      const { runner } = makeRunner(dir)
      runner.listProviders()
      const { writeFileSync } = await import('node:fs')
      writeFileSync(
        runner.providersFilePath(),
        JSON.stringify({
          version: 1,
          defaultProviderId: 'x',
          providers: [{ id: 'x', label: 'X', kind: 'openai-compatible', enabled: true, baseUrl: 'http://evil.example.com/v1', model: 'm' }]
        })
      )
      assert.equal(runner.listProviders().providers.some((p) => p.id === 'x'), false)
    }))
})

describe('CLI presets hardening', () => {
  const mk = (dir: string) => new CliRunner(dir, { onLog: () => {}, onStatus: () => {} })

  test('rejects dangerous env overrides', () =>
    withTmp((dir) => {
      const r = mk(dir)
      for (const key of ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PATH', 'node_options']) {
        assert.throws(() => r.savePresets(cfg([preset({ env: { [key]: '1' } })])), /not allowed/, key)
      }
    }))
  test('rejects null bytes and control chars', () =>
    withTmp((dir) => {
      const r = mk(dir)
      assert.throws(() => r.savePresets(cfg([preset({ command: 'tool\0evil' })])))
      assert.throws(() => r.savePresets(cfg([preset({ argsTemplate: ['ok', 'bad\nline'] })])))
      assert.throws(() => r.savePresets(cfg([preset({ env: { FOO: 'a\0b' } })])))
      assert.throws(() => r.savePresets(cfg([preset({ env: { 'FO\0O': 'a' } })])))
    }))
  test('enforces count limits', () =>
    withTmp((dir) => {
      const r = mk(dir)
      const many = Array.from({ length: 33 }, (_, i) => preset({ id: `p${i}` }))
      assert.throws(() => r.savePresets(cfg(many)), /Too many/)
      assert.throws(() => r.savePresets(cfg([preset({ argsTemplate: Array.from({ length: 65 }, () => 'a') })])), /too many args/)
      const env: Record<string, string> = {}
      for (let i = 0; i < 33; i++) env[`K${i}`] = 'v'
      assert.throws(() => r.savePresets(cfg([preset({ env })])), /too many env/)
    }))
  test('accepts a benign config', () =>
    withTmp((dir) => {
      const r = mk(dir)
      const saved = r.savePresets(cfg([preset({ env: { YARC_MCP_URL: '{{mcpUrl}}', PYTHONUTF8: '1' } })]))
      assert.equal(saved.presets.length, 1)
    }))
  test('rejects malformed payloads', () =>
    withTmp((dir) => {
      const r = mk(dir)
      for (const bad of [null, undefined, 'x', 5, [], {}, { presets: 'no' }, { presets: [null] }]) {
        assert.throws(() => r.savePresets(bad as never))
      }
    }))
})

describe('IPC payload guards', () => {
  test('provider input', () => {
    for (const bad of [null, undefined, 'x', 1, [], { label: 5 }, { apiKey: {} }, { baseUrl: ['a'] }]) {
      assert.throws(() => assertApiProviderInput(bad))
    }
    assert.doesNotThrow(() => assertApiProviderInput({ label: 'a', baseUrl: 'https://x.y', model: 'm', kind: 'ollama' }))
  })
  test('run request', () => {
    for (const bad of [null, 'x', [], {}, { providerId: 1, prompt: 'a' }, { providerId: 'a', prompt: 2 }, { providerId: 'a', prompt: 'b', attachedTabIds: 'z' }, { providerId: 'a', prompt: 'b', nodeId: 3 }]) {
      assert.throws(() => assertApiRunRequest(bad))
    }
    assert.doesNotThrow(() => assertApiRunRequest({ providerId: 'a', prompt: 'b', attachedTabIds: ['t'] }))
  })
  test('provider id arg', () => {
    for (const bad of [null, undefined, 1, {}, '', '   ']) assert.throws(() => assertProviderIdArg(bad))
    assert.equal(assertProviderIdArg('abc'), 'abc')
  })
})
