import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ApiRunner, type SafeStorageLike } from '../../src/main/core/api-runner.ts'
import { CliRunner } from '../../src/main/core/cli-runner.ts'
import { WorkService } from '../../src/main/features/work.ts'
import type { CliRunInfo } from '../../src/shared/cli-presets.ts'

function waitForStatus(
  events: CliRunInfo[],
  predicate: (run: CliRunInfo) => boolean,
  timeoutMs = 5_000
): Promise<CliRunInfo> {
  const existing = events.find(predicate)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      const match = events.find(predicate)
      if (match) {
        clearInterval(timer)
        resolve(match)
        return
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error(`Timed out waiting for status; seen: ${events.map((e) => e.status).join(', ')}`))
      }
    }, 15)
  })
}

function createFakeBinary(dir: string, name: string): string {
  const fileName = process.platform === 'win32' ? `${name}.cmd` : name
  const fullPath = join(dir, fileName)
  writeFileSync(fullPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n', 'utf8')
  if (process.platform !== 'win32') chmodSync(fullPath, 0o755)
  return fullPath
}

function createMockSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => Buffer.from(`enc:${Buffer.from(plainText, 'utf8').toString('hex')}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const raw = encrypted.toString('utf8')
      if (!raw.startsWith('enc:')) throw new Error('corrupt ciphertext')
      return Buffer.from(raw.slice(4), 'hex').toString('utf8')
    }
  }
}

interface CapturedRequest {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: unknown
}

async function startMockServer(
  handler: (req: CapturedRequest, rawReq: IncomingMessage, res: ServerResponse) => void
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((rawReq, res) => {
    const chunks: Buffer[] = []
    rawReq.on('data', (chunk: Buffer) => chunks.push(chunk))
    rawReq.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let parsed: unknown = rawBody
      try {
        parsed = rawBody ? JSON.parse(rawBody) : undefined
      } catch {}
      handler(
        {
          method: rawReq.method ?? 'GET',
          url: rawReq.url ?? '/',
          headers: rawReq.headers,
          body: parsed
        },
        rawReq,
        res
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock HTTP server')
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
}

describe('Universal CLI detection & presets bootstrap', () => {
  test('fresh machine without account_switcher.py disables agy-* and enables installed standard CLIs', () => {
    const root = mkdtempSync(join(tmpdir(), 'yarc-fresh-cli-'))
    try {
      const userDir = join(root, 'userData')
      const fakeHome = join(root, 'home')
      const binDir = join(root, 'bin')
      mkdirSync(fakeHome, { recursive: true })
      mkdirSync(binDir, { recursive: true })

      const codexPath = createFakeBinary(binDir, 'codex')
      const geminiPath = createFakeBinary(binDir, 'gemini')
      const ollamaPath = createFakeBinary(binDir, 'ollama')

      const env: NodeJS.ProcessEnv =
        process.platform === 'win32'
          ? { PATH: binDir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
          : { PATH: binDir }

      const runner = new CliRunner(
        userDir,
        { onLog: () => {}, onStatus: () => {} },
        { homeDir: fakeHome, env, platform: process.platform }
      )

      const report = runner.detectCliTools(false)
      assert.equal(report.t3Available, false)
      assert.ok(report.checkedAt > 0)

      const byId = new Map(report.cliTools.map((t) => [t.id, t]))
      assert.equal(byId.get('claude-code')?.installed, false)
      assert.equal(byId.get('codex-cli')?.installed, true)
      assert.equal(byId.get('codex-cli')?.resolvedPath, codexPath)
      assert.equal(byId.get('opencode')?.installed, false)
      assert.equal(byId.get('gemini-cli')?.installed, true)
      assert.equal(byId.get('gemini-cli')?.resolvedPath, geminiPath)
      assert.equal(byId.get('ollama-cli')?.installed, true)
      assert.equal(byId.get('ollama-cli')?.resolvedPath, ollamaPath)
      assert.equal(byId.get('antigravity-cli')?.installed, false)

      const presets = runner.loadPresets()
      assert.equal(existsSync(runner.presetsFilePath()), true)
      assert.equal(presets.defaultPresetId, 'codex-cli')

      const presetById = new Map(presets.presets.map((p) => [p.id, p]))
      for (const agyId of ['agy-1', 'agy-2', 'agy-3', 'agy-4', 'agy-5']) {
        assert.equal(presetById.get(agyId)?.enabled, false, `${agyId} should be disabled on fresh machine`)
      }
      assert.equal(presetById.get('claude-code')?.enabled, false)
      assert.equal(presetById.get('codex-cli')?.enabled, true)
      assert.equal(presetById.get('opencode')?.enabled, false)
      assert.equal(presetById.get('gemini-cli')?.enabled, true)
      assert.deepEqual(presetById.get('gemini-cli')?.argsTemplate, ['-p', '{{prompt}}'])
      assert.equal(presetById.get('ollama-cli')?.enabled, true)
      assert.deepEqual(presetById.get('ollama-cli')?.argsTemplate, ['run', 'llama3.2', '{{prompt}}'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('fresh machine with zero CLI tools falls back to defaultPresetId claude-code with all disabled', () => {
    const root = mkdtempSync(join(tmpdir(), 'yarc-empty-cli-'))
    try {
      const userDir = join(root, 'userData')
      const fakeHome = join(root, 'home')
      const emptyBin = join(root, 'empty-bin')
      mkdirSync(fakeHome, { recursive: true })
      mkdirSync(emptyBin, { recursive: true })

      const runner = new CliRunner(
        userDir,
        { onLog: () => {}, onStatus: () => {} },
        { homeDir: fakeHome, env: { PATH: emptyBin, PATHEXT: '.EXE;.CMD' }, platform: process.platform }
      )

      const initial = runner.createInitialPresetsForEnvironment()
      assert.equal(initial.defaultPresetId, 'claude-code')
      assert.equal(initial.presets.some((p) => p.enabled), false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('machine with ~/.gemini/account_switcher.py enables agy-1..5 and defaultPresetId agy-1', () => {
    const root = mkdtempSync(join(tmpdir(), 'yarc-agy-cli-'))
    try {
      const userDir = join(root, 'userData')
      const fakeHome = join(root, 'home')
      const geminiDir = join(fakeHome, '.gemini')
      const emptyBin = join(root, 'empty-bin')
      mkdirSync(geminiDir, { recursive: true })
      mkdirSync(emptyBin, { recursive: true })
      const switcherPath = join(geminiDir, 'account_switcher.py')
      writeFileSync(switcherPath, '# mock account switcher\n', 'utf8')

      const runner = new CliRunner(
        userDir,
        { onLog: () => {}, onStatus: () => {} },
        { homeDir: fakeHome, env: { PATH: emptyBin, PATHEXT: '.EXE;.CMD' }, platform: process.platform }
      )

      const report = runner.detectCliTools(true)
      assert.equal(report.t3Available, true)
      const agyTool = report.cliTools.find((t) => t.id === 'antigravity-cli')
      assert.equal(agyTool?.installed, true)
      assert.equal(agyTool?.resolvedPath, switcherPath)

      const initial = runner.loadPresets()
      assert.equal(initial.defaultPresetId, 'agy-1')
      const byId = new Map(initial.presets.map((p) => [p.id, p]))
      assert.equal(byId.get('agy-1')?.enabled, true)
      assert.equal(byId.get('agy-2')?.enabled, true)
      assert.equal(byId.get('agy-3')?.enabled, true)
      assert.equal(byId.get('agy-4')?.enabled, true)
      assert.equal(byId.get('agy-5')?.enabled, true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('savePresets normalizes config and persists atomically to cli-presets.json', () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-save-presets-'))
    try {
      const runner = new CliRunner(userDir, { onLog: () => {}, onStatus: () => {} })
      const saved = runner.savePresets({
        version: 1,
        defaultPresetId: 'nonexistent',
        presets: [
          {
            id: ' custom-one ',
            label: ' Custom One ',
            enabled: false,
            command: ' echo ',
            argsTemplate: ['{{prompt}}'],
            mcpInjection: 'none',
            outputMode: 'text'
          },
          {
            id: 'custom-two',
            label: 'Custom Two',
            enabled: true,
            command: 'gemini',
            argsTemplate: ['-p', '{{prompt}}'],
            mcpInjection: 'env',
            outputMode: 'text'
          },
          {
            id: 'custom-two',
            label: 'Duplicate Ignored',
            enabled: true,
            command: 'gemini',
            argsTemplate: [],
            mcpInjection: 'none',
            outputMode: 'text'
          }
        ]
      })

      assert.equal(saved.presets.length, 2)
      assert.equal(saved.presets[0].id, 'custom-one')
      assert.equal(saved.defaultPresetId, 'custom-two')

      const reloaded = runner.loadPresets()
      assert.deepEqual(reloaded, saved)
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })
})

describe('ApiRunner CRUD, SafeStorage encryption, and validation', () => {
  test('seeds defaults, encrypts keys with safeStorage, masks hints, and validates baseUrl', () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-api-crud-'))
    try {
      const runner = new ApiRunner(
        userDir,
        { onLog: () => {}, onStatus: () => {} },
        { safeStorage: createMockSafeStorage() }
      )

      const initial = runner.listProviders()
      assert.equal(initial.encryptionAvailable, true)
      assert.equal(initial.providers.length, 4)
      assert.equal(initial.providers.every((p) => p.hasApiKey === false), true)

      // Invalid baseUrl rejected
      assert.throws(
        () =>
          runner.saveProvider({
            id: 'bad',
            label: 'Bad URL',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'ftp://example.com/v1',
            model: 'gpt-4o-mini'
          }),
        /baseUrl/
      )
      assert.throws(
        () =>
          runner.saveProvider({
            id: 'bad2',
            label: 'Bad URL 2',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'not-a-url',
            model: 'gpt-4o-mini'
          }),
        /baseUrl/
      )

      const secret = 'sk-proj-supersecret9876'
      const afterSave = runner.saveProvider({
        id: 'openai',
        label: 'OpenAI Primary',
        kind: 'openai-compatible',
        enabled: true,
        baseUrl: 'https://api.openai.com/v1/',
        model: 'gpt-4o-mini',
        apiKey: secret
      })

      const openai = afterSave.providers.find((p) => p.id === 'openai')
      assert.ok(openai)
      assert.equal(openai.baseUrl, 'https://api.openai.com/v1')
      assert.equal(openai.hasApiKey, true)
      assert.equal(openai.apiKeyHint, 'sk-…9876')
      assert.equal('apiKey' in openai, false)
      assert.equal('apiKeyEncrypted' in openai, false)
      assert.equal(JSON.stringify(afterSave).includes(secret), false)

      // Verify disk file has encrypted ciphertext and NOT plaintext secret
      const rawDisk = readFileSync(runner.providersFilePath(), 'utf8')
      assert.equal(rawDisk.includes(secret), false)
      assert.equal(rawDisk.includes('apiKeyEncrypted'), true)

      // Updating with apiKey: undefined preserves existing key
      const afterMetaUpdate = runner.saveProvider({
        id: 'openai',
        label: 'OpenAI Updated',
        kind: 'openai-compatible',
        enabled: true,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini'
      })
      const updated = afterMetaUpdate.providers.find((p) => p.id === 'openai')
      assert.equal(updated?.hasApiKey, true)
      assert.equal(updated?.apiKeyHint, 'sk-…9876')

      // Updating with apiKey: '' clears the key
      const afterClear = runner.saveProvider({
        id: 'openai',
        label: 'OpenAI Updated',
        kind: 'openai-compatible',
        enabled: true,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        apiKey: ''
      })
      const cleared = afterClear.providers.find((p) => p.id === 'openai')
      assert.equal(cleared?.hasApiKey, false)
      assert.equal(cleared?.apiKeyHint, undefined)

      // setDefaultProvider & deleteProvider
      const setDef = runner.setDefaultProvider('ollama-local')
      assert.equal(setDef.defaultProviderId, 'ollama-local')
      assert.throws(() => runner.setDefaultProvider('missing-id'), /Unknown API provider/)

      const afterDelete = runner.deleteProvider('ollama-local')
      assert.equal(afterDelete.providers.some((p) => p.id === 'ollama-local'), false)
      assert.notEqual(afterDelete.defaultProviderId, 'ollama-local')
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })

  test('falls back gracefully with encryptionAvailable: false when safeStorage is absent', () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-api-noenc-'))
    try {
      const runner = new ApiRunner(userDir, { onLog: () => {}, onStatus: () => {} })
      const snap = runner.saveProvider({
        id: 'custom-oa',
        label: 'Fallback OpenAI',
        kind: 'openai-compatible',
        enabled: true,
        baseUrl: 'http://127.0.0.1:9999/v1',
        model: 'local-model',
        apiKey: 'tok-abcdef1234'
      })
      assert.equal(snap.encryptionAvailable, false)
      const provider = snap.providers.find((p) => p.id === 'custom-oa')
      assert.equal(provider?.hasApiKey, true)
      assert.equal(provider?.apiKeyHint, 'tok…1234')
      assert.equal(JSON.stringify(snap).includes('tok-abcdef1234'), false)
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })
})

describe('ApiRunner HTTP execution for all 4 kinds, AbortController stop, and WorkService draft output', () => {
  test('executes openai-compatible, anthropic, gemini, and ollama against local mock HTTP server', async () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-api-http-'))
    const captured: CapturedRequest[] = []
    const server = await startMockServer((req, _raw, res) => {
      captured.push(req)
      if (req.url === '/openai/v1/chat/completions') {
        assert.equal(req.headers.authorization, 'Bearer sk-openai-test-1111')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: '# OpenAI Result\nHello from OpenAI.' } }]
          })
        )
        return
      }
      if (req.url === '/anthropic/v1/messages') {
        assert.equal(req.headers['x-api-key'], 'sk-ant-test-2222')
        assert.equal(req.headers['anthropic-version'], '2023-06-01')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            content: [{ type: 'text', text: '# Claude Result\nHello from Anthropic.' }]
          })
        )
        return
      }
      if (req.url === '/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=gem-key-3333') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '# Gemini Result\nHello from Gemini.' }] } }]
          })
        )
        return
      }
      if (req.url === '/ollama/v1/chat/completions') {
        assert.equal(req.headers.authorization, undefined)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: '# Ollama Result\nLocal llama response.' } }]
          })
        )
        return
      }
      if (req.url === '/gemini-err/v1beta/models/gemini-2.5-flash:generateContent?key=gem-secret-9999') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Invalid key gem-secret-9999' } }))
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `Unexpected path ${req.url}` } }))
    })

    try {
      const statuses: CliRunInfo[] = []
      const logs: string[] = []
      const outputs: { runId: string; text: string }[] = []

      const runner = new ApiRunner(
        userDir,
        {
          onLog: (_run, line) => logs.push(line),
          onStatus: (run) => statuses.push(run),
          onOutput: (run, out) => outputs.push({ runId: run.runId, text: out.text })
        },
        { safeStorage: createMockSafeStorage() }
      )

      runner.saveProvider({
        id: 'test-openai',
        label: 'Test OpenAI',
        kind: 'openai-compatible',
        enabled: true,
        baseUrl: `${server.baseUrl}/openai/v1`,
        model: 'gpt-4o-mini',
        apiKey: 'sk-openai-test-1111'
      })
      runner.saveProvider({
        id: 'test-anthropic',
        label: 'Test Anthropic',
        kind: 'anthropic',
        enabled: true,
        baseUrl: `${server.baseUrl}/anthropic/v1`,
        model: 'claude-sonnet-4-5-20250929',
        apiKey: 'sk-ant-test-2222'
      })
      runner.saveProvider({
        id: 'test-gemini',
        label: 'Test Gemini',
        kind: 'gemini',
        enabled: true,
        baseUrl: `${server.baseUrl}/gemini/v1beta`,
        model: 'gemini-2.5-flash',
        apiKey: 'gem-key-3333'
      })
      runner.saveProvider({
        id: 'test-ollama',
        label: 'Test Ollama',
        kind: 'ollama',
        enabled: true,
        baseUrl: `${server.baseUrl}/ollama/v1`,
        model: 'llama3.2'
      })
      runner.saveProvider({
        id: 'test-gemini-err',
        label: 'Test Gemini Err',
        kind: 'gemini',
        enabled: true,
        baseUrl: `${server.baseUrl}/gemini-err/v1beta`,
        model: 'gemini-2.5-flash',
        apiKey: 'gem-secret-9999'
      })

      const cases = [
        { providerId: 'test-openai', expected: '# OpenAI Result\nHello from OpenAI.' },
        { providerId: 'test-anthropic', expected: '# Claude Result\nHello from Anthropic.' },
        { providerId: 'test-gemini', expected: '# Gemini Result\nHello from Gemini.' },
        { providerId: 'test-ollama', expected: '# Ollama Result\nLocal llama response.' }
      ]

      for (const item of cases) {
        const started = runner.start({
          canvasId: `canvas-${item.providerId}`,
          profileId: 'prof-1',
          nodeId: `obj-${item.providerId}`,
          providerId: item.providerId,
          prompt: `Test prompt for ${item.providerId}`
        })
        assert.equal(started.status, 'running')
        const done = await waitForStatus(statuses, (r) => r.runId === started.runId && r.status === 'done')
        assert.equal(done.exitCode, 0)
        const out = outputs.find((o) => o.runId === started.runId)
        assert.equal(out?.text, item.expected)
      }

      assert.equal(captured.length, 4)

      // Verify secret redaction on HTTP error
      const errRun = runner.start({
        canvasId: 'canvas-err',
        profileId: 'prof-1',
        nodeId: 'obj-err',
        providerId: 'test-gemini-err',
        prompt: 'Trigger error'
      })
      const errored = await waitForStatus(statuses, (r) => r.runId === errRun.runId && r.status === 'error')
      assert.ok(errored.error?.includes('HTTP 401'))
      assert.equal(errored.error?.includes('gem-secret-9999'), false)
      assert.equal(logs.some((l) => l.includes('gem-secret-9999')), false)
    } finally {
      await server.close()
      rmSync(userDir, { recursive: true, force: true })
    }
  })

  test('stop(canvasId) aborts in-flight HTTP request via AbortController immediately', async () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-api-abort-'))
    let serverSawRequest!: () => void
    const requestArrived = new Promise<void>((resolve) => {
      serverSawRequest = resolve
    })
    let serverSawClose!: () => void
    const connectionClosed = new Promise<void>((resolve) => {
      serverSawClose = resolve
    })
    const openResponses = new Set<ServerResponse>()

    const server = await startMockServer((_req, rawReq, res) => {
      openResponses.add(res)
      serverSawRequest()
      rawReq.on('close', () => {
        openResponses.delete(res)
        serverSawClose()
      })
    })

    try {
      const statuses: CliRunInfo[] = []
      const cleanups: CliRunInfo[] = []
      const runner = new ApiRunner(userDir, {
        onLog: () => {},
        onStatus: (run) => statuses.push(run),
        onCleanup: (run) => cleanups.push(run)
      })
      runner.saveProvider({
        id: 'slow-ollama',
        label: 'Slow Ollama',
        kind: 'ollama',
        enabled: true,
        baseUrl: `${server.baseUrl}/v1`,
        model: 'llama3.2'
      })

      const started = runner.start({
        canvasId: 'canvas-abort',
        profileId: 'prof-1',
        nodeId: 'obj-abort',
        providerId: 'slow-ollama',
        prompt: 'Take forever'
      })

      await requestArrived
      assert.ok(runner.activeRunForCanvas('canvas-abort'))
      assert.equal(runner.stop('canvas-abort'), true)
      assert.equal(runner.activeRunForCanvas('canvas-abort'), undefined)
      assert.equal(runner.stop('canvas-abort'), false)

      const stopped = await waitForStatus(statuses, (r) => r.runId === started.runId && r.status === 'stopped')
      assert.equal(stopped.status, 'stopped')
      assert.equal(cleanups.some((c) => c.runId === started.runId), true)

      await Promise.race([
        connectionClosed,
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('Expected server request to abort')), 3000))
      ])
    } finally {
      for (const res of openResponses) res.destroy()
      await server.close()
      rmSync(userDir, { recursive: true, force: true })
    }
  })

  test('WorkService.runApi creates and updates a linked markdown draft node on the Work Canvas', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yarc-work-api-'))
    const profileDir = join(root, 'profile')
    const userDir = join(root, 'userData')
    mkdirSync(profileDir, { recursive: true })
    let callCount = 0

    const server = await startMockServer((_req, _raw, res) => {
      callCount += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: `## Draft v${callCount}\nStructured canvas output.` } }]
        })
      )
    })

    let workService: WorkService | undefined
    try {
      const statuses: CliRunInfo[] = []
      const apiRunner = new ApiRunner(userDir, {
        onLog: (run, line) => workService?.onCliLog(run, line),
        onStatus: (run) => {
          statuses.push(run)
          workService?.onCliStatus(run)
        },
        onOutput: (run, output) => workService?.onApiOutput(run, output),
        onCleanup: (run) => workService?.onCliCleanup(run)
      })
      apiRunner.saveProvider({
        id: 'local-ollama',
        label: 'Local Ollama',
        kind: 'ollama',
        enabled: true,
        baseUrl: `${server.baseUrl}/v1`,
        model: 'llama3.2'
      })

      workService = new WorkService(() => profileDir, undefined, undefined, apiRunner)
      const canvas = workService.createCanvas('prof-1', 'space-1', 'Direct API Canvas')

      // First run creates Objective + linked markdown Draft node
      const run1 = await workService.runApi('prof-1', canvas.id, {
        providerId: 'local-ollama',
        prompt: 'Summarize launch checklist'
      })
      await waitForStatus(statuses, (r) => r.runId === run1.runId && r.status === 'done')

      const snap1 = workService.getCanvas('prof-1', canvas.id)
      assert.ok(snap1)
      const objective = snap1.nodes.find((n) => n.kind === 'objective')
      const drafts1 = snap1.nodes.filter((n) => n.kind === 'draft')
      assert.ok(objective)
      assert.equal(objective.data.kind, 'objective')
      assert.equal(objective.data.status, 'done')
      assert.equal(drafts1.length, 1)
      assert.equal(drafts1[0].data.kind, 'draft')
      assert.equal(drafts1[0].data.format, 'markdown')
      assert.equal(drafts1[0].data.content, '## Draft v1\nStructured canvas output.')
      assert.equal(
        snap1.edges.some((e) => e.sourceNodeId === objective.id && e.targetNodeId === drafts1[0].id),
        true
      )

      // Second run against the same Objective updates the linked Draft node in-place
      const run2 = await workService.runApi('prof-1', canvas.id, {
        providerId: 'local-ollama',
        prompt: 'Refine launch checklist',
        nodeId: objective.id
      })
      await waitForStatus(statuses, (r) => r.runId === run2.runId && r.status === 'done')

      const snap2 = workService.getCanvas('prof-1', canvas.id)
      assert.ok(snap2)
      const drafts2 = snap2.nodes.filter((n) => n.kind === 'draft')
      assert.equal(drafts2.length, 1)
      assert.equal(drafts2[0].id, drafts1[0].id)
      assert.equal(drafts2[0].data.kind, 'draft')
      assert.equal(drafts2[0].data.content, '## Draft v2\nStructured canvas output.')
      assert.equal(snap2.edges.length, 1)
    } finally {
      workService?.closeAll()
      await server.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
