import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { parseT3CmdLauncher, stripYarcPromptHeader, T3Bridge, type T3StartInput } from '../../src/main/core/t3-bridge.ts'
import type { CliRunInfo } from '../../src/shared/cli-presets.ts'
import { resolveT3Options, type T3Catalog, type T3ModelInfo } from '../../src/shared/t3-bridge.ts'

const token = 'mock-mcp-secret'

function setEnv(t: TestContext, key: string, value?: string): void {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
}

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'yarc t3-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const write = (path: string, value: unknown): void => writeFileSync(join(home, path), JSON.stringify(value))
  for (const dir of ['bin', 'caches', 'userdata']) mkdirSync(join(home, dir))

  write('userdata/settings.json', {
    providerInstances: {
      antigravity: { driver: 'antigravity', enabled: true, accentColor: '#ff9090', apiKey: 'settings-api-key' },
      codex: { driver: 'codex', enabled: true, displayName: 'Codex from settings' },
      claudeAgent: { driver: 'claudeAgent', enabled: false }
    },
    favorites: [{ provider: 'antigravity', model: 'gemini', token: 'favorite-token' }],
    providerModelPreferences: { antigravity: { hiddenModels: ['hidden'], modelOrder: ['gemini', 'flash'] } }
  })
  write('caches/antigravity.json', {
    displayName: 'Antigravity Local',
    status: 'ready',
    auth: { email: 'fixture@example.invalid', workspaceId: 'secret-workspace-id', token: 'cache-auth-token' },
    models: [
      { slug: 'flash', name: 'Flash' },
      { slug: 'hidden', name: 'Hidden Model' },
      { slug: 'other', name: 'Other Model' },
      {
        slug: 'gemini', name: 'Gemini Pro', isDefault: true,
        capabilities: { optionDescriptors: [{
          id: 'thought_level', label: 'Reasoning', type: 'select', currentValue: 'high', role: 'reasoning',
          options: [{ id: 'high', label: 'High', description: 'More time', isDefault: true, token: 'option-token' }]
        }] }
      }
    ]
  })
  write('caches/codex.json', {
    models: [{ slug: 'gpt', name: 'GPT', capabilities: { optionDescriptors: [
      { id: 'fast', label: 'Fast mode', type: 'boolean', currentValue: false },
      { id: 'invalid', label: 'Invalid', type: 'secret', currentValue: 'invalid-option-token' }
    ] } }]
  })
  write('caches/claudeAgent.json', { displayName: 'Disabled provider', models: [{ slug: 'claude', name: 'Claude' }] })

  const dbPath = join(home, 'userdata', 'statev2.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`CREATE TABLE projection_projects (
      project_id TEXT, title TEXT, workspace_root TEXT, default_model_selection_json TEXT,
      deleted_at TEXT, archived_at TEXT, updated_at TEXT
    )`)
    const insert = db.prepare('INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?)')
    insert.run('deleted', 'Deleted', process.cwd(), null, '2026-01-01', null, '2026-01-06')
    insert.run('archived', 'Archived', process.cwd(), null, null, '2026-01-01', '2026-01-05')
    insert.run('latest', 'Latest', join(home, 'latest'), 'corrupt JSON', null, null, '2026-01-04')
    insert.run('scratch', 'No project', home, null, null, null, '2026-01-03')
    insert.run('local', 'YARC Work', process.cwd(), JSON.stringify({
      instanceId: 'antigravity', provider: 'legacy-provider', model: 'gemini',
      options: [{ id: 'thought_level', value: 'high' }, { id: 'fast', value: false }],
      token: 'selection-token'
    }), null, null, '2026-01-02')
  } finally {
    db.close()
  }

  const commandOutput = join(home, 'command.json')
  const mockScript = `
    (async () => {
      const { writeFileSync } = await import('node:fs');
      process.stdin.setEncoding('utf8');
      let prompt = '';
      for await (const chunk of process.stdin) prompt += chunk;
      const args = process.argv.slice(2);
      writeFileSync(${JSON.stringify(commandOutput)}, JSON.stringify({ args, prompt, env: {
        ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
        T3CODE_DESKTOP_CLI_LAUNCHER: process.env.T3CODE_DESKTOP_CLI_LAUNCHER,
        T3CODE_HOME: process.env.T3CODE_HOME,
        PYTHONUTF8: process.env.PYTHONUTF8,
        PYTHONIOENCODING: process.env.PYTHONIOENCODING
      }}));
      if (prompt === 'hold') {
        console.log('ready');
        setInterval(() => {}, 1000);
      } else if (prompt === 'fail') {
        console.error('Fallback stderr');
        console.log(JSON.stringify({ error: 'Model failed: ${token}' }));
        process.exitCode = 1;
      } else if (args[1] === 'send') {
        console.log('Resuming');
        process.stdout.write(' '.repeat(600 * 1024) + '\\n');
        console.log(JSON.stringify({ thread: { id: args.at(-2) }, lastAssistantMessage: { text: 'Continued' } }));
      } else {
        console.log('\\x1b[31mStarting\\x1b[0m');
        console.log(JSON.stringify({ threadId: 'thread-123', reply: 'First reply ${token}\\nSecond reply' }, null, 2));
      }
    })().catch((error) => { console.error(error); process.exitCode = 1 });
  `
  const windows = process.platform === 'win32'
  const launcher = join(home, 'bin', windows ? 't3.cmd' : 't3')
  if (windows) {
    const script = join(home, 'bin', 'mock cli.mjs')
    writeFileSync(script, mockScript)
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "%~dp0mock cli.mjs" %*\r\n`)
  } else {
    writeFileSync(launcher, `#!${process.execPath}\n${mockScript}`, { mode: 0o755 })
  }
  setEnv(t, 'T3CODE_CLI_PATH')
  return { home, launcher, dbPath, write, readCommand: () => JSON.parse(readFileSync(commandOutput, 'utf8')) }
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await delay(20)
  }
  assert.fail('Timed out waiting for mock T3 CLI')
}

test('parses T3 desktop and mock Windows launchers', () => {
  const executable = String.raw`C:\Program Files\T3 Code (Beta).exe`
  const entry = String.raw`C:\Program Files\T3 Code\resources\server.asar\apps\server\dist\bin.mjs`
  assert.deepEqual(parseT3CmdLauncher(`@echo off\r\nif exist "${executable}" goto run\r\n:run\r\n"${executable}" "${entry}" %*\r\n`), {
    command: executable,
    prefixArgs: [entry]
  })
  assert.deepEqual(parseT3CmdLauncher('@node "%~dp0mock cli.js" %*'), {
    command: 'node', prefixArgs: ['%~dp0mock cli.js']
  })
  assert.equal(parseT3CmdLauncher(`"${executable}" "${entry}" %* & echo extra`), null)
  assert.equal(parseT3CmdLauncher('echo invalid'), null)
})

test('reads the live-model catalog and project defaults without copying secret fields', (t) => {
  const { home, launcher, dbPath } = fixture(t)
  const bridge = new T3Bridge({ t3Home: home })
  assert.equal(bridge.homeDir(), home)
  const catalog = bridge.getCatalog()
  assert.equal(catalog.available, true)
  assert.equal(catalog.cliPath, launcher)
  assert.deepEqual(catalog.providers.map((provider) => provider.id), ['antigravity', 'codex'])
  assert.deepEqual(catalog.providers[0], {
    id: 'antigravity', driver: 'antigravity', enabled: true, displayName: 'Antigravity Local',
    accentColor: '#ff9090', status: 'ready', planLabel: 'Starter', models: [
      { slug: 'gemini', name: 'Gemini Pro', isDefault: true, options: [{
        id: 'thought_level', label: 'Reasoning', type: 'select', currentValue: 'high', role: 'reasoning',
        options: [{ id: 'high', label: 'High', description: 'More time', isDefault: true }]
      }] },
      { slug: 'flash', name: 'Flash', options: [] },
      { slug: 'other', name: 'Other Model', options: [] }
    ]
  })
  assert.equal(catalog.providers[1].displayName, 'Codex from settings')
  assert.deepEqual(catalog.providers[1].models[0].options, [
    { id: 'fast', label: 'Fast mode', type: 'boolean', currentValue: false }
  ])
  assert.deepEqual(catalog.favorites, [{ provider: 'antigravity', model: 'gemini' }])
  assert.deepEqual(catalog.projects.map((project) => project.id), ['latest', 'scratch', 'local'])
  assert.equal(catalog.defaultProjectId, 'local')
  assert.deepEqual(catalog.projects[2], {
    id: 'local', title: 'YARC Work', workspaceRoot: process.cwd(), defaultProvider: 'antigravity',
    defaultModel: 'gemini', defaultOptions: { thought_level: 'high', fast: 'false' }
  })
  assert.doesNotMatch(JSON.stringify(catalog), /email|workspaceId|fixture@example\.invalid|secret-workspace-id|token|apiKey|settings-api-key/)

  const db = new DatabaseSync(dbPath)
  try {
    db.exec("UPDATE projection_projects SET archived_at = '2026-01-02' WHERE project_id = 'local'")
    assert.equal(bridge.getCatalog().defaultProjectId, 'scratch')
    db.exec("UPDATE projection_projects SET archived_at = '2026-01-02' WHERE project_id = 'scratch'")
    assert.equal(bridge.getCatalog().defaultProjectId, 'latest')
  } finally {
    db.close()
  }
  writeFileSync(join(home, 'caches', 'codex.json'), '{ malformed')
  assert.deepEqual(bridge.getCatalog().providers[1].models, [])
})

test('discovers added and cache-only instances, drops disabled or removed instances, and prunes favorites', (t) => {
  const { home, write } = fixture(t)
  const bridge = new T3Bridge({ t3Home: home })
  const agy = { driver: 'antigravity', enabled: true }
  const codex = { driver: 'codex', enabled: true }
  const favorites = [
    { provider: 'antigravity_2', model: 'gemini' },
    { provider: 'antigravity_6', model: 'gemini' },
    { provider: 'codex_2', model: 'gpt' },
    { provider: 'cursor', model: 'auto' }
  ]
  const gemini = { slug: 'gemini', name: 'Gemini' }
  write('caches/antigravity_2.json', { ...agy, status: 'ready', models: [gemini] })
  write('caches/cursor.json', {
    driver: 'cursor', enabled: true, status: 'ready', models: [{ slug: 'auto', name: 'Auto' }]
  })
  write('caches/grok.json', { driver: 'grok', enabled: true, status: 'error', models: [gemini] })
  write('userdata/settings.json', { favorites })
  assert.deepEqual(bridge.getCatalog().providers.map(({ id }) => id), ['antigravity_2', 'cursor'])
  assert.deepEqual(bridge.getCatalog().favorites, [favorites[0], favorites[3]])

  write('caches/antigravity_6.json', { ...agy, status: 'ready', displayName: 'Old name', accentColor: '#000000', models: [gemini] })
  write('caches/codex_2.json', { ...codex, status: 'ready', models: [{ slug: 'gpt', name: 'GPT' }] })
  write('userdata/settings.json', {
    providerInstances: {
      antigravity_2: { ...agy, enabled: false },
      antigravity_6: { ...agy, displayName: 'Renamed account', accentColor: '#123456' },
      codex_2: codex
    },
    favorites
  })
  const added = bridge.getCatalog()
  assert.deepEqual(added.providers.map(({ id }) => id), ['antigravity_6', 'codex_2', 'cursor'])
  assert.deepEqual(added.favorites, favorites.slice(1))
  assert.equal(added.providers[0].displayName, 'Renamed account')
  assert.equal(added.providers[0].accentColor, '#123456')

  write('userdata/settings.json', {
    providerInstances: { antigravity_2: { ...agy, enabled: false }, codex_2: codex },
    favorites
  })
  rmSync(join(home, 'caches', 'antigravity_6.json'))
  const removed = bridge.getCatalog()
  assert.deepEqual(removed.providers.map(({ id }) => id), ['codex_2', 'cursor'])
  assert.deepEqual(removed.favorites, favorites.slice(2))
})

test('refreshes plan and auth metadata and prunes favorites after plan or auth changes', (t) => {
  const { home, write } = fixture(t)
  const bridge = new T3Bridge({ t3Home: home })
  const favorites = [
    { provider: 'antigravity', model: 'claude-opus-5-5' },
    { provider: 'antigravity', model: 'gemini-4-neon' },
    { provider: 'antigravity', model: 'gemini-4-carbon' },
    { provider: 'codex', model: 'gpt' }
  ]
  write('userdata/settings.json', { providerInstances: {
    antigravity: { driver: 'antigravity', enabled: true }, codex: { driver: 'codex', enabled: true }
  }, favorites })
  const models = favorites.slice(0, 3).map(({ model }) => ({ slug: model, name: model }))
  const auth = { status: 'authenticated', label: 'owner@example.invalid (ChatGPT Plus)', workspaceId: 'private-workspace' }
  const checkedAt = '2026-12-01T01:23:45.000Z'
  write('caches/codex.json', { auth, checkedAt, models: [{ slug: 'gpt', name: 'GPT' }] })
  write('caches/antigravity.json', { auth: { status: 'authenticated' }, models })
  const pro = bridge.getCatalog()
  assert.deepEqual(pro.providers.map(({ planLabel }) => planLabel), ['Pro', 'Plus'])
  assert.equal(pro.providers[1].authStatus, 'authenticated')
  assert.equal(pro.providers[1].checkedAt, checkedAt)
  assert.doesNotMatch(JSON.stringify(pro), /owner@example\.invalid|private-workspace/)
  assert.deepEqual(pro.favorites, favorites)

  write('caches/antigravity.json', { auth: { status: 'authenticated' }, models: models.slice(2) })
  const starter = bridge.getCatalog()
  assert.equal(starter.providers[0].planLabel, 'Starter')
  assert.deepEqual(starter.providers[0].models.map(({ slug }) => slug), ['gemini-4-carbon'])
  assert.deepEqual(starter.favorites, favorites.slice(2))

  write('caches/codex.json', { auth: { status: 'unauthenticated' }, models: [{ slug: 'gpt', name: 'GPT' }] })
  const signedOut = bridge.getCatalog()
  assert.deepEqual(signedOut.providers.map(({ id }) => id), ['antigravity'])
  assert.deepEqual(signedOut.favorites, [favorites[2]])
})

test('uses current manifest models and profile options for missing and empty account caches', (t) => {
  const { home, write } = fixture(t)
  const bridge = new T3Bridge({ t3Home: home })
  const instance = { driver: 'claudeAgent', enabled: true }
  const fast = { id: 'fast', label: 'Fast mode', type: 'boolean' }
  write('userdata/settings.json', {
    providerInstances: { claudeAgent_8: instance, claudeAgent_9: instance },
    providerModelPreferences: { claudeAgent_8: { hiddenModels: ['hidden'], modelOrder: ['opus'] } }
  })
  write('userdata/model-manifest.json', { manifest: { providers: { claudeAgent: {
    models: [
      { slug: 'sonnet', name: 'Sonnet', status: 'current' },
      { slug: 'legacy', name: 'Legacy', status: 'deprecated' },
      { slug: 'hidden', name: 'Hidden', status: 'current' },
      { slug: 'opus', name: 'Opus', status: 'current', profile: 'opus-profile' }
    ],
    profiles: { 'opus-profile': { capabilities: { optionDescriptors: [fast] } } }
  } } } })
  write('caches/claudeAgent_9.json', { models: [] })
  const { providers } = bridge.getCatalog()
  assert.deepEqual(providers.map(({ id }) => id), ['claudeAgent_8', 'claudeAgent_9'])
  assert.deepEqual(providers[0].models, [
    { slug: 'opus', name: 'Opus', options: [fast] },
    { slug: 'sonnet', name: 'Sonnet', options: [] }
  ])
  assert.deepEqual(providers[1].models.map(({ slug }) => slug), ['sonnet', 'hidden', 'opus'])
})

test('polls catalog changes every three seconds and stops without leaving a timer', (t) => {
  const { home, write, dbPath } = fixture(t)
  const bridge = new T3Bridge({ t3Home: home })
  const scans = t.mock.method(bridge, 'getCatalog')
  t.mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => bridge.stopWatching())
  const updates: T3Catalog[] = []
  const onChange = (catalog: T3Catalog): void => { updates.push(catalog) }
  bridge.startWatching(onChange)
  bridge.startWatching(onChange)
  assert.equal(scans.mock.callCount(), 1)
  const scan = (ms = 3000): void => t.mock.timers.tick(ms)

  scan()
  assert.equal(scans.mock.callCount(), 1)
  assert.equal(updates.length, 0)

  write('userdata/settings.json', { providerInstances: { codex: { driver: 'codex', enabled: true } } })
  scan(2999)
  assert.equal(updates.length, 0)
  scan(1)
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0].providers.map(({ id }) => id), ['codex'])

  const models = [{ slug: 'gpt-new', name: 'New GPT model' }]
  write('caches/codex.json', { models })
  scan()
  assert.equal(updates.length, 2)
  assert.deepEqual(updates[1].providers[0].models.map(({ slug }) => slug), ['gpt-new'])
  assert.equal(typeof updates[1].scannedAt, 'number')

  write('caches/codex.json', { models, internal: 'irrelevant change' })
  scan()
  assert.equal(scans.mock.callCount(), 4)
  assert.equal(updates.length, 2)

  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA journal_mode = WAL')
    scan()
    assert.equal(updates.length, 2)
    db.exec("UPDATE projection_projects SET title = 'Renamed' WHERE project_id = 'local'")
    scan()
    assert.equal(updates.length, 3)
    assert.equal(updates[2].projects.find(({ id }) => id === 'local')?.title, 'Renamed')
  } finally {
    db.close()
  }

  bridge.stopWatching()
  write('userdata/settings.json', { providerInstances: { codex: { driver: 'codex', enabled: false } } })
  const stoppedAt = scans.mock.callCount()
  scan()
  assert.equal(scans.mock.callCount(), stoppedAt)
  assert.equal(updates.length, 3)

  bridge.startWatching(onChange)
  bridge.stopAll()
  write('caches/codex.json', { models: [] })
  scan()
  assert.equal(scans.mock.callCount(), stoppedAt + 1)
})

test('isolates the ambient T3 home in E2E and honors explicit overrides', (t) => {
  const { home, launcher } = fixture(t)
  setEnv(t, 'T3CODE_HOME', home)
  setEnv(t, 'T3CODE_CLI_PATH', launcher)
  setEnv(t, 'YARC_TEST', '1')
  setEnv(t, 'YARC_T3_HOME')
  const isolated = new T3Bridge()
  assert.deepEqual(isolated.getCatalog(), { available: false, providers: [], favorites: [], projects: [] })
  const scans = t.mock.method(isolated, 'getCatalog')
  t.mock.timers.enable({ apis: ['setInterval'] })
  isolated.startWatching(() => assert.fail('Isolated bridge should never emit a catalog'))
  t.mock.timers.tick(3000)
  assert.equal(scans.mock.callCount(), 0)
  assert.equal(new T3Bridge({ t3Home: home }).getCatalog().available, true)
  process.env.YARC_T3_HOME = home
  assert.equal(new T3Bridge().getCatalog().available, true)
  assert.equal(new T3Bridge({ t3Home: '' }).getCatalog().available, false)
})

test('starts and resumes a T3 thread with UTF-8 stdin, binding, and clean reply logs', async (t) => {
  const { home, readCommand } = fixture(t)
  const statuses: CliRunInfo[] = []
  const logs: string[] = []
  const bindings: string[][] = []
  const bridge = new T3Bridge({ t3Home: home, hooks: {
    onStatus: (info) => statuses.push(info),
    onLog: (_, line) => logs.push(line),
    onThreadBound: (...binding) => bindings.push(binding)
  } })
  const input: T3StartInput = {
    canvasId: 'canvas', profileId: 'profile', nodeId: 'node', canvasTitle: 'Plan '.repeat(30),
    prompt: 'Dự án\n$(literal) & <stdin>', providerInstanceId: 'antigravity', model: 'gemini',
    options: { thought_level: 'high', fast: 'false' }, mcpToken: token
  }
  const started = bridge.startRun(input)
  assert.equal(started.status, 'running')
  assert.equal(started.instanceAlias, 'agy1')
  assert.equal(started.presetId, 't3:antigravity:gemini')
  assert.equal(started.presetLabel, 'Antigravity Local · Gemini Pro')
  assert.deepEqual(bridge.listActiveRuns(), [started])
  assert.deepEqual(bridge.runningCanvasIds(), ['canvas'])
  assert.throws(() => bridge.startRun(input), /A T3 run is already active for this canvas/)
  assert.equal((await waitFor(() => statuses.find((run) => run.status === 'done'))).exitCode, 0)
  assert.deepEqual(readCommand(), {
    args: ['thread', 'start', '--base-dir', home, '--title', `Work: ${input.canvasTitle}`.slice(0, 120),
      '--provider', 'antigravity', '--model', 'gemini', '--option', 'thought_level=high',
      '--wait', '--json', 'local', '-'],
    prompt: input.prompt,
    env: { ELECTRON_RUN_AS_NODE: '1', T3CODE_DESKTOP_CLI_LAUNCHER: '1', T3CODE_HOME: home, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.deepEqual(bindings, [['canvas', 'thread-123']])
  assert.deepEqual(logs, ['Starting', 'First reply [REDACTED]', 'Second reply'])
  assert.equal(bridge.isRunning('canvas'), false)

  const resumed = bridge.startRun({ ...input, threadId: 'thread-123', projectId: 'other-project', prompt: 'Continue' })
  await waitFor(() => statuses.find((run) => run.runId === resumed.runId && run.status === 'done'))
  assert.deepEqual(readCommand().args, ['thread', 'send', '--base-dir', home, '--wait', '--json', 'thread-123', '-'])
  assert.equal(readCommand().prompt, 'Continue')
  assert.deepEqual(bindings, [['canvas', 'thread-123'], ['canvas', 'thread-123']])
  assert.deepEqual(logs.slice(-2), ['Resuming', 'Continued'])
  assert.equal(bridge.getRun(input.canvasId)?.runId, resumed.runId)
})

test('stops active runs and retains settled errors until cleared', async (t) => {
  const { home, write } = fixture(t)
  write('caches/antigravity_2.json', {
    driver: 'antigravity', enabled: true, status: 'ready', models: [{ slug: 'gemini', name: 'Gemini' }]
  })
  const cleanups: CliRunInfo[] = []
  const logs: string[] = []
  const bridge = new T3Bridge({ t3Home: home, hooks: {
    onStatus: () => {}, onLog: (_, line) => logs.push(line), onCleanup: (info) => cleanups.push(info)
  } })
  t.after(() => bridge.stopAll({ sync: true }))
  const input: T3StartInput = {
    canvasId: 'canvas', profileId: 'profile', nodeId: 'node', canvasTitle: 'Stop test',
    prompt: 'hold', providerInstanceId: 'antigravity_2', model: 'gemini', projectId: 'scratch', mcpToken: token
  }
  const started = bridge.startRun(input)
  assert.equal(started.instanceAlias, 'agy2')
  await waitFor(() => logs.find((line) => line === 'ready'))
  assert.equal(bridge.stopRun(input.canvasId), true)
  const stopped = await waitFor(() => cleanups.find((run) => run.runId === started.runId))
  assert.equal(stopped.status, 'stopped')
  assert.equal(bridge.stopRun(input.canvasId), false)

  const sync = bridge.startRun({ ...input, canvasId: 'sync' })
  bridge.stopAll({ sync: true })
  assert.equal(bridge.getRun(sync.canvasId)?.status, 'stopped')
  assert.equal(cleanups.filter((run) => run.runId === sync.runId).length, 1)

  const failed = bridge.startRun({ ...input, prompt: 'fail' })
  const error = await waitFor(() => cleanups.find((run) => run.runId === failed.runId))
  assert.equal(error.status, 'error')
  assert.equal(error.exitCode, 1)
  assert.equal(error.error, 'Model failed: [REDACTED]')
  assert.ok(logs.includes('[error] Model failed: [REDACTED]'))
  assert.ok(logs.includes('Fallback stderr'))
  assert.ok(logs.every((line) => !line.includes(token)))
  assert.deepEqual(bridge.getRun(input.canvasId), error)
  assert.deepEqual(bridge.runningCanvasIds(), [])
  bridge.clearCanvas(input.canvasId)
  assert.equal(bridge.getRun(input.canvasId), null)
})

test('retains a spawn failure and only cleans up once', async (t) => {
  const { home } = fixture(t)
  const broken = join(home, 'bin', process.platform === 'win32' ? 'broken.exe' : 'broken')
  writeFileSync(broken, '#!/missing-t3-test-interpreter\n', { mode: 0o755 })
  process.env.T3CODE_CLI_PATH = broken
  const cleanups: CliRunInfo[] = []
  const bridge = new T3Bridge({ t3Home: home, hooks: {
    onStatus: () => {}, onLog: () => {}, onCleanup: (info) => cleanups.push(info)
  } })
  const input: T3StartInput = {
    canvasId: 'failed-spawn', profileId: 'profile', nodeId: 'node', canvasTitle: 'Broken launcher',
    providerInstanceId: 'codex', model: 'gpt', prompt: 'Unable to start'
  }
  let run: CliRunInfo | undefined
  try {
    run = bridge.startRun(input)
  } catch (error) {
    assert.match(String(error), /spawn/)
  }
  const failed = await waitFor(() => cleanups[0])
  if (run) assert.equal(failed.runId, run.runId)
  assert.equal(failed.status, 'error')
  assert.equal(failed.exitCode, null)
  assert.match(failed.error ?? '', /spawn/)
  assert.deepEqual(bridge.getRun(input.canvasId), failed)
  assert.equal(bridge.isRunning(input.canvasId), false)
  assert.equal(cleanups.length, 1)
})

test('resolveT3Options sanitizes select and boolean options and drops undeclared keys', () => {
  const model: T3ModelInfo = {
    slug: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    options: [
      {
        id: 'thought_level',
        label: 'Reasoning',
        type: 'select',
        currentValue: 'medium',
        options: [
          { id: 'low', label: 'Low' },
          { id: 'medium', label: 'Medium', isDefault: true },
          { id: 'high', label: 'High' }
        ]
      },
      {
        id: 'fast',
        label: 'Fast mode',
        type: 'boolean',
        currentValue: false
      }
    ]
  }
  assert.deepEqual(resolveT3Options(model, { thought_level: 'high', fast: 'true', unknown: 'ignored' }), {
    thought_level: 'high',
    fast: 'true'
  })
  assert.deepEqual(resolveT3Options(model, { thought_level: 'xhigh', fast: 'invalid' }), {
    thought_level: 'medium',
    fast: 'false'
  })

  const orchestrator: T3ModelInfo = { slug: 'orchestrator', name: 'Orchestrator', options: [] }
  assert.deepEqual(resolveT3Options(orchestrator, { thought_level: 'high', fast: 'true' }), {})
})

test('readProviders skips disabled/error/unavailable caches without manifest fallback, detects Pro via usageLimits, and sorts deterministically', (t) => {
  const { home, write } = fixture(t)
  const bridge = new T3Bridge({ t3Home: home })
  const gemini = { slug: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }
  write('userdata/model-manifest.json', {
    manifest: {
      providers: {
        antigravity: { models: [{ slug: 'manifest-model', name: 'Manifest Model', status: 'current' }] },
        codex: { models: [{ slug: 'manifest-gpt', name: 'Manifest GPT', status: 'current' }] }
      }
    }
  })
  write('userdata/settings.json', {
    providerInstances: {
      codex: { driver: 'codex', enabled: true, displayName: 'Zeta Codex' },
      antigravity_5: { driver: 'antigravity', enabled: true, displayName: 'AGY 5' },
      antigravity_2: { driver: 'antigravity', enabled: true, displayName: 'AGY 2' },
      antigravity_custom: { driver: 'antigravity', enabled: true, displayName: 'AGY Custom' },
      antigravity: { driver: 'antigravity', enabled: true, displayName: 'AGY 1' },
      claudeAgent: { driver: 'claudeAgent', enabled: true, displayName: 'Alpha Claude' },
      antigravity_3: { driver: 'antigravity', enabled: true, displayName: 'AGY 3 (disabled cache)' },
      antigravity_4: { driver: 'antigravity', enabled: true, displayName: 'AGY 4 (error cache)' },
      antigravity_6: { driver: 'antigravity', enabled: true, displayName: 'AGY 6 (unavailable cache)' }
    }
  })
  write('caches/antigravity.json', {
    status: 'ready',
    models: [gemini],
    usageLimits: { windows: [{ id: 'claude_5h', remaining: 80 }] }
  })
  write('caches/antigravity_2.json', { status: 'ready', models: [gemini] })
  write('caches/antigravity_3.json', { enabled: false, status: 'ready', models: [] })
  write('caches/antigravity_4.json', { status: 'error', models: [] })
  write('caches/antigravity_5.json', { status: 'ready', models: [gemini] })
  write('caches/antigravity_6.json', { status: 'unavailable', models: [] })
  write('caches/antigravity_custom.json', { status: 'ready', models: [gemini] })
  write('caches/codex.json', { status: 'ready', models: [{ slug: 'gpt', name: 'GPT' }] })
  write('caches/claudeAgent.json', { status: 'ready', models: [{ slug: 'claude', name: 'Claude' }] })

  const { providers } = bridge.getCatalog()
  assert.deepEqual(
    providers.map((p) => p.id),
    ['antigravity', 'antigravity_2', 'antigravity_5', 'antigravity_custom', 'claudeAgent', 'codex']
  )
  assert.equal(providers[0].planLabel, 'Pro')
  assert.equal(providers[1].planLabel, 'Starter')
})

test('startRun rejects unavailable provider or model and sanitizes invalid option flags', async (t) => {
  const { home, readCommand } = fixture(t)
  const statuses: CliRunInfo[] = []
  const bridge = new T3Bridge({
    t3Home: home,
    hooks: { onStatus: (info) => statuses.push(info), onLog: () => {} }
  })

  assert.throws(
    () => bridge.startRun({
      canvasId: 'c1', profileId: 'p1', nodeId: 'n1', canvasTitle: 'Bad provider',
      prompt: 'hi', providerInstanceId: 'missing_provider', model: 'gemini'
    }),
    /Model "gemini" is unavailable on provider "missing_provider"/
  )
  assert.throws(
    () => bridge.startRun({
      canvasId: 'c2', profileId: 'p1', nodeId: 'n1', canvasTitle: 'Bad model',
      prompt: 'hi', providerInstanceId: 'antigravity', model: 'nonexistent-model'
    }),
    /Model "nonexistent-model" is unavailable on provider "antigravity"/
  )

  const started = bridge.startRun({
    canvasId: 'c3', profileId: 'p1', nodeId: 'n1', canvasTitle: 'Sanitized options',
    prompt: 'hello', providerInstanceId: 'antigravity', model: 'gemini',
    options: { thought_level: 'xhigh', bogus: '1' }
  })
  await waitFor(() => statuses.find((run) => run.runId === started.runId && run.status === 'done'))
  const args: string[] = readCommand().args
  const optionFlags = args.flatMap((arg, i) => (arg === '--option' ? [args[i + 1]] : []))
  assert.deepEqual(optionFlags, ['thought_level=high'])
})

test('stripYarcPromptHeader strips YARC injected context and preserves plain messages', () => {
  const injected = [
    'Work Canvas ID: c1\nWork Canvas Title: Plan\nSpace ID: s1\nObjective Node ID: n1',
    'Existing nodes (id | kind | title):\n(none)',
    'YARC Work MCP is currently off.',
    'User request:\nSummarize the top 3 items  '
  ].join('\n\n')
  assert.equal(stripYarcPromptHeader(injected), 'Summarize the top 3 items')
  assert.equal(stripYarcPromptHeader('  Direct user prompt\nUser request:\nkeep me  '), 'Direct user prompt\nUser request:\nkeep me')
})

test('readThreadMessages and findRecentThreadId query orchestration_v2 tables and fall back cleanly', (t) => {
  const { home, dbPath } = fixture(t)
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY,
        title TEXT,
        created_at TEXT,
        deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT,
        role TEXT,
        streaming INTEGER,
        created_at TEXT,
        updated_at TEXT,
        payload_json TEXT
      );
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY,
        title TEXT,
        created_at TEXT,
        deleted_at TEXT
      );
      CREATE TABLE projection_thread_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT,
        role TEXT,
        text TEXT,
        is_streaming INTEGER,
        created_at TEXT,
        updated_at TEXT
      );
    `)
    const now = Date.now()
    const iso1 = new Date(now - 1000).toISOString()
    const iso2 = new Date(now).toISOString()
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?)').run(
      'thr-v2',
      'Work: Board Alpha',
      iso1,
      null
    )
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?)').run(
      'thr-deleted',
      'Work: Board Alpha',
      iso2,
      iso2
    )
    const insertV2Msg = db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?)')
    insertV2Msg.run(
      'm1',
      'thr-v2',
      'user',
      0,
      iso1,
      iso1,
      JSON.stringify({
        id: 'm1',
        role: 'user',
        text: 'Work Canvas ID: c1\n\nUser request:\nClean question',
        streaming: false,
        createdAt: iso1,
        updatedAt: iso1
      })
    )
    insertV2Msg.run(
      'm2',
      'thr-v2',
      'assistant',
      1,
      iso2,
      iso2,
      JSON.stringify({
        id: 'm2',
        role: 'assistant',
        text: 'Streaming answer...',
        streaming: true,
        createdAt: iso2,
        updatedAt: iso2
      })
    )
    insertV2Msg.run(
      'm-empty',
      'thr-v2',
      'assistant',
      0,
      iso2,
      iso2,
      JSON.stringify({ id: 'm-empty', role: 'assistant', text: '   ', streaming: false, createdAt: iso2, updatedAt: iso2 })
    )

    db.prepare('INSERT INTO projection_threads VALUES (?, ?, ?, ?)').run('thr-v1', 'Work: Legacy Board', iso1, null)
    db.prepare('INSERT INTO projection_thread_messages VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'legacy-1',
      'thr-v1',
      'assistant',
      'Legacy answer',
      0,
      iso1,
      iso1
    )

    const bridge = new T3Bridge({ t3Home: home })
    assert.equal(bridge.findRecentThreadId('Board Alpha', now - 2000), 'thr-v2')
    assert.equal(bridge.findRecentThreadId('Legacy Board', now - 2000), 'thr-v1')
    assert.equal(bridge.findRecentThreadId('Missing Board', now - 2000), undefined)

    const v2Msgs = bridge.readThreadMessages('thr-v2')
    assert.equal(v2Msgs.length, 2)
    assert.equal(v2Msgs[0].role, 'user')
    assert.equal(v2Msgs[0].text, 'Clean question')
    assert.equal(v2Msgs[0].streaming, false)
    assert.equal(v2Msgs[1].role, 'assistant')
    assert.equal(v2Msgs[1].text, 'Streaming answer...')
    assert.equal(v2Msgs[1].streaming, true)

    const v1Msgs = bridge.readThreadMessages('thr-v1')
    assert.equal(v1Msgs.length, 1)
    assert.equal(v1Msgs[0].text, 'Legacy answer')

    assert.deepEqual(bridge.readThreadMessages('nonexistent'), [])
  } finally {
    db.close()
  }
})
