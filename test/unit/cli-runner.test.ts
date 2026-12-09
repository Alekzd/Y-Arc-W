import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { CliRunner, resolveWindowsCommand } from '../../src/main/core/cli-runner.ts'
import {
  CLI_MAX_LOG_LINE_CHARS,
  defaultCliPresetsConfig,
  parseStreamJsonLine,
  sanitizeCliLogLine,
  type CliPresetsConfig,
  type CliRunInfo
} from '../../src/shared/cli-presets.ts'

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
        reject(new Error(`Timed out waiting for CLI status; seen: ${events.map((e) => e.status).join(', ')}`))
      }
    }, 20)
  })
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForPidDead(pid: number, timeoutMs = 4_000): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (!isPidAlive(pid)) return true
    await new Promise((r) => setTimeout(r, 40))
  }
  return !isPidAlive(pid)
}

describe('CliRunner', () => {
  test('creates cli-presets.json atomically and recovers from malformed JSON (isolated AGY & fresh CI environments)', () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-cli-presets-'))
    const agyHome = mkdtempSync(join(tmpdir(), 'yarc-cli-home-agy-'))
    const freshHome = mkdtempSync(join(tmpdir(), 'yarc-cli-home-fresh-'))
    const freshUserDir = mkdtempSync(join(tmpdir(), 'yarc-cli-presets-fresh-'))
    try {
      mkdirSync(join(agyHome, '.gemini'), { recursive: true })
      writeFileSync(join(agyHome, '.gemini', 'account_switcher.py'), '# dummy switcher\n', 'utf8')

      const agyRunner = new CliRunner(
        userDir,
        {
          onLog: () => {},
          onStatus: () => {}
        },
        { homeDir: agyHome, env: { PATH: '' } }
      )
      const filePath = agyRunner.presetsFilePath()
      assert.equal(existsSync(filePath), false)

      const loaded = agyRunner.loadPresets()
      assert.equal(existsSync(filePath), true)
      assert.equal(loaded.defaultPresetId, 'agy-1')

      writeFileSync(filePath, '{not valid json', 'utf8')
      const recovered = agyRunner.loadPresets()
      assert.equal(recovered.defaultPresetId, 'agy-1')

      // Fresh machine / CI without ~/.gemini/account_switcher.py and no CLI tools on PATH
      const freshRunner = new CliRunner(
        freshUserDir,
        {
          onLog: () => {},
          onStatus: () => {}
        },
        { homeDir: freshHome, env: { PATH: '' } }
      )
      const freshPath = freshRunner.presetsFilePath()
      assert.equal(existsSync(freshPath), false)

      const freshLoaded = freshRunner.loadPresets()
      assert.equal(existsSync(freshPath), true)
      assert.equal(freshLoaded.defaultPresetId, 'claude-code')
      assert.equal(
        freshLoaded.presets.filter((p) => p.id.startsWith('agy-')).every((p) => p.enabled === false),
        true
      )

      writeFileSync(freshPath, '{not valid json', 'utf8')
      const freshRecovered = freshRunner.loadPresets()
      assert.equal(freshRecovered.defaultPresetId, 'claude-code')
    } finally {
      rmSync(userDir, { recursive: true, force: true })
      rmSync(agyHome, { recursive: true, force: true })
      rmSync(freshHome, { recursive: true, force: true })
      rmSync(freshUserDir, { recursive: true, force: true })
    }
  })

  test('spawns real Node process, strips ANSI/parses NDJSON, redacts mcpToken, and cleans up temp MCP config', async () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-cli-run-'))
    try {
      const token = 'yarc-secret-token-987654'
      const mcpUrl = 'http://127.0.0.1:43210/mcp'
      const logs: string[] = []
      const statuses: CliRunInfo[] = []
      const cleanups: CliRunInfo[] = []

      const runner = new CliRunner(userDir, {
        onLog: (_run, line) => logs.push(line),
        onStatus: (run) => statuses.push(run),
        onCleanup: (run) => cleanups.push(run)
      })

      const mcpSeenFile = join(userDir, 'seen-mcp-path.txt')
      const script = [
        "const fs = require('node:fs');",
        'const cfgPath = process.argv[1];',
        'const prompt = process.argv[2];',
        `fs.writeFileSync(${JSON.stringify(mcpSeenFile)}, cfgPath + '\\n' + fs.readFileSync(cfgPath, 'utf8'));`,
        "console.log(JSON.stringify({ text: 'Hello ' + prompt + ' token=' + process.env.YARC_MCP_TOKEN }));",
        "console.log('\\x1b[31mANSI status\\x1b[0m');",
        "console.error('stderr leak ' + process.env.YARC_MCP_TOKEN);"
      ].join(' ')

      const presetsConfig: CliPresetsConfig = {
        version: 1,
        defaultPresetId: 'node-json',
        presets: [
          {
            id: 'node-json',
            label: 'Node Stream JSON',
            enabled: true,
            command: process.execPath,
            argsTemplate: ['-e', script, '{{mcpConfigFile}}', '{{prompt}}'],
            mcpInjection: 'claude-json-file',
            env: {
              YARC_MCP_URL: '{{mcpUrl}}',
              YARC_MCP_TOKEN: '{{mcpToken}}'
            },
            outputMode: 'stream-json',
            instanceAlias: 'agy3'
          }
        ]
      }
      writeFileSync(runner.presetsFilePath(), JSON.stringify(presetsConfig, null, 2), 'utf8')

      const started = runner.start({
        canvasId: 'canvas-1',
        profileId: 'prof-1',
        nodeId: 'node-1',
        presetId: 'node-json',
        prompt: 'World $(echo no-shell)',
        mcpUrl,
        mcpToken: token
      })

      assert.equal(started.status, 'running')
      assert.equal(started.instanceAlias, 'agy3')
      assert.ok(started.pid && started.pid > 0)

      const done = await waitForStatus(statuses, (r) => r.status === 'done')
      assert.equal(done.exitCode, 0)
      assert.equal(cleanups.length, 1)
      assert.equal(cleanups[0].runId, started.runId)
      assert.equal(runner.activeRunForCanvas('canvas-1'), undefined)
      assert.deepEqual(runner.listActiveRuns(), [])

      // Verify temp MCP file existed during execution with valid auth header, and was deleted after exit
      const seenRaw = readFileSync(mcpSeenFile, 'utf8')
      const [tempMcpPath, ...jsonLines] = seenRaw.split('\n')
      assert.ok(tempMcpPath.startsWith(tmpdir()))
      const parsedMcp = JSON.parse(jsonLines.join('\n')) as {
        mcpServers: { yarc: { type: string; url: string; headers: { Authorization: string } } }
      }
      assert.equal(parsedMcp.mcpServers.yarc.url, mcpUrl)
      assert.equal(parsedMcp.mcpServers.yarc.headers.Authorization, `Bearer ${token}`)
      assert.equal(existsSync(tempMcpPath), false)

      // Verify logs are ANSI-stripped, parsed, literal (no shell interpolation), and token-redacted
      assert.ok(logs.some((l) => l.includes('Hello World $(echo no-shell)')))
      assert.ok(logs.some((l) => l === 'ANSI status'))
      assert.ok(logs.some((l) => l === 'stderr leak [REDACTED]'))
      for (const line of logs) {
        assert.equal(line.includes(token), false, `token leaked in log: ${line}`)
      }
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })

  test('stop() kills entire child process tree and triggers stopped + onCleanup', async () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-cli-stop-'))
    try {
      const childPidFile = join(userDir, 'grandchild.pid')
      const statuses: CliRunInfo[] = []
      const cleanups: CliRunInfo[] = []
      const runner = new CliRunner(userDir, {
        onLog: () => {},
        onStatus: (run) => statuses.push(run),
        onCleanup: (run) => cleanups.push(run)
      })

      const parentScript = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
        `fs.writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid));`,
        "console.log('READY');",
        'setInterval(() => {}, 1000);'
      ].join(' ')

      writeFileSync(
        runner.presetsFilePath(),
        JSON.stringify({
          version: 1,
          defaultPresetId: 'long-proc',
          presets: [
            {
              id: 'long-proc',
              label: 'Long Process',
              enabled: true,
              command: process.execPath,
              argsTemplate: ['-e', parentScript],
              mcpInjection: 'none',
              outputMode: 'text',
              instanceAlias: 'agy2'
            }
          ]
        }),
        'utf8'
      )

      const started = runner.start({
        canvasId: 'canvas-stop',
        profileId: 'prof-1',
        nodeId: 'node-stop',
        presetId: 'long-proc',
        prompt: 'wait forever',
        mcpUrl: 'http://127.0.0.1:1/mcp',
        mcpToken: 'tok'
      })

      // Wait until grandchild PID file is written
      const deadline = Date.now() + 5_000
      while (!existsSync(childPidFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      assert.equal(existsSync(childPidFile), true)
      const grandchildPid = Number(readFileSync(childPidFile, 'utf8').trim())
      assert.ok(grandchildPid > 0 && isPidAlive(grandchildPid))

      assert.ok(runner.activeRunForCanvas('canvas-stop'))
      assert.equal(runner.listActiveRuns().length, 1)

      assert.equal(runner.stop('canvas-stop'), true)
      const stopped = await waitForStatus(statuses, (r) => r.status === 'stopped')
      assert.equal(stopped.runId, started.runId)
      assert.equal(cleanups.length, 1)
      assert.equal(runner.activeRunForCanvas('canvas-stop'), undefined)
      assert.equal(runner.stop('canvas-stop'), false)

      assert.equal(await waitForPidDead(grandchildPid), true, 'grandchild process should be terminated by process-tree kill')
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })

  test('validates disabled/unknown presets, duplicate canvas run, and spawn error cleanup', async () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-cli-err-'))
    try {
      const statuses: CliRunInfo[] = []
      const cleanups: CliRunInfo[] = []
      const runner = new CliRunner(userDir, {
        onLog: () => {},
        onStatus: (r) => statuses.push(r),
        onCleanup: (r) => cleanups.push(r)
      })

      assert.throws(
        () =>
          runner.start({
            canvasId: 'c1',
            profileId: 'p1',
            nodeId: 'n1',
            presetId: 'nonexistent',
            prompt: 'hi',
            mcpUrl: 'http://127.0.0.1:1/mcp',
            mcpToken: 't'
          }),
        /Unknown CLI preset/
      )

      const isolatedDir = mkdtempSync(join(tmpdir(), 'yarc-cli-disabled-'))
      const isolatedRunner = new CliRunner(
        isolatedDir,
        { onLog: () => {}, onStatus: () => {} },
        { homeDir: isolatedDir, env: { PATH: '' } }
      )
      try {
        assert.throws(
          () =>
            isolatedRunner.start({
              canvasId: 'c1',
              profileId: 'p1',
              nodeId: 'n1',
              presetId: 'agy-4',
              prompt: 'hi',
              mcpUrl: 'http://127.0.0.1:1/mcp',
              mcpToken: 't'
            }),
          /disabled/
        )
      } finally {
        rmSync(isolatedDir, { recursive: true, force: true })
      }

      writeFileSync(
        runner.presetsFilePath(),
        JSON.stringify({
          version: 1,
          defaultPresetId: 'bad-cmd',
          presets: [
            {
              id: 'bad-cmd',
              label: 'Missing Binary',
              enabled: true,
              command: join(userDir, 'definitely-missing-binary-xyz'),
              argsTemplate: ['--mcp-config', '{{mcpConfigFile}}'],
              mcpInjection: 'claude-json-file',
              outputMode: 'text'
            }
          ]
        }),
        'utf8'
      )

      const badRun = runner.start({
        canvasId: 'c-err',
        profileId: 'p1',
        nodeId: 'n1',
        presetId: 'bad-cmd',
        prompt: 'test',
        mcpUrl: 'http://127.0.0.1:1/mcp',
        mcpToken: 'secret-err-tok'
      })
      const errored = await waitForStatus(statuses, (r) => r.runId === badRun.runId && r.status === 'error')
      assert.ok(errored.error)
      assert.equal(cleanups.some((c) => c.runId === badRun.runId), true)

      // H5: getRun retains last settled error CliRunInfo while runningCanvasIds excludes it
      assert.deepEqual(runner.runningCanvasIds(), [])
      const retained = runner.getRun('c-err')
      assert.ok(retained)
      assert.equal(retained.runId, badRun.runId)
      assert.equal(retained.status, 'error')
      assert.ok(retained.error)

      runner.clearCanvas('c-err')
      assert.equal(runner.getRun('c-err'), null)
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })

  test('parseStreamJsonLine handles >600-char NDJSON assistant/result lines and strips CSI+OSC ANSI', () => {
    const longText = 'A'.repeat(700)
    const assistantNdjson = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: longText }] }
    })
    assert.ok(assistantNdjson.length > 600)
    const parsedAssistant = parseStreamJsonLine(`\u001b]0;Title\u0007\u001b[32m${assistantNdjson}\u001b[0m`)
    assert.ok(parsedAssistant)
    assert.equal(parsedAssistant.startsWith('{'), false)
    assert.equal(parsedAssistant.length, CLI_MAX_LOG_LINE_CHARS)
    assert.ok(parsedAssistant.endsWith('...'))

    const resultNdjson = JSON.stringify({ type: 'result', result: 'B'.repeat(650) })
    const parsedResult = parseStreamJsonLine(resultNdjson)
    assert.ok(parsedResult)
    assert.equal(parsedResult.startsWith('{'), false)
    assert.equal(parsedResult.length, CLI_MAX_LOG_LINE_CHARS)
    assert.ok(parsedResult.startsWith('BBB'))

    assert.equal(sanitizeCliLogLine('\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\ \u001b[31mred\u001b[0m\r'), 'link red')
  })

  test('defaultCliPresetsConfig uses portable homeDir and injects PYTHONUTF8=1', () => {
    const cfg = defaultCliPresetsConfig('C:\\Users\\sample-user')
    const agy1 = cfg.presets.find((p) => p.id === 'agy-1')
    assert.ok(agy1)
    assert.equal(agy1.argsTemplate[0], 'C:\\Users\\sample-user\\.gemini\\account_switcher.py')
    assert.equal(agy1.env?.PYTHONUTF8, '1')
    assert.equal(agy1.env?.PYTHONIOENCODING, 'utf-8')
    const activeUsername = process.env.USERNAME || userInfo().username
    if (activeUsername && activeUsername !== 'sample-user') {
      assert.equal(JSON.stringify(cfg).includes(activeUsername), false)
    }

    const fallbackCfg = defaultCliPresetsConfig()
    if (activeUsername) {
      assert.equal(JSON.stringify(fallbackCfg).includes(activeUsername), false)
    }
    assert.equal(fallbackCfg.presets[0].argsTemplate[0], '~/.gemini/account_switcher.py')
  })

  test('resolveWindowsCommand unwraps npm .cmd shims and rejects .ps1/unwrappable .cmd', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-win-shim-'))
    try {
      const targetJs = join(dir, 'cli.js')
      writeFileSync(targetJs, 'console.log("ok")', 'utf8')
      const cmdShim = join(dir, 'tool.cmd')
      writeFileSync(cmdShim, `@ECHO off\r\n"%_prog%" "%dp0%\\cli.js" %*\r\n`, 'utf8')
      const badCmd = join(dir, 'bad.cmd')
      writeFileSync(badCmd, `@ECHO off\r\necho hello\r\n`, 'utf8')
      const ps1File = join(dir, 'script.ps1')
      writeFileSync(ps1File, 'Write-Output "hi"', 'utf8')

      const env: NodeJS.ProcessEnv = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1' }
      const unwrapped = resolveWindowsCommand('tool', ['--flag'], env)
      assert.equal(unwrapped.args[0], targetJs)
      assert.deepEqual(unwrapped.args.slice(1), ['--flag'])

      assert.throws(() => resolveWindowsCommand('bad', [], env), /Cannot unwrap Windows batch shim/)
      assert.throws(() => resolveWindowsCommand('script', [], env), /Cannot launch PowerShell script/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('loadPresets backfills agy-5 on existing agy-1..4 account_switcher config without altering minimal custom configs', () => {
    const userDir = mkdtempSync(join(tmpdir(), 'yarc-cli-backfill-'))
    try {
      const runner = new CliRunner(userDir, { onLog: () => {}, onStatus: () => {} })
      const switcherPath = 'C:\\Users\\demo\\.gemini\\account_switcher.py'
      const legacyConfig: CliPresetsConfig = {
        version: 1,
        defaultPresetId: 'agy-1',
        presets: [1, 2, 3, 4].map((slot) => ({
          id: `agy-${slot}`,
          label: `Antigravity CLI (agy${slot})`,
          enabled: slot <= 3,
          command: 'python',
          argsTemplate: [switcherPath, 'launch', String(slot), 'antigravity-cli', '-p', '{{prompt}}'],
          mcpInjection: 'env' as const,
          outputMode: 'stream-json' as const,
          instanceAlias: `agy${slot}`
        }))
      }
      legacyConfig.presets.push({
        id: 'claude-code',
        label: 'Claude Code',
        enabled: false,
        command: 'claude',
        argsTemplate: ['-p', '{{prompt}}'],
        mcpInjection: 'claude-json-file',
        outputMode: 'stream-json'
      })
      writeFileSync(runner.presetsFilePath(), JSON.stringify(legacyConfig, null, 2), 'utf8')

      const migrated = runner.loadPresets()
      assert.deepEqual(migrated.presets.map((p) => p.id), ['agy-1', 'agy-2', 'agy-3', 'agy-4', 'agy-5', 'claude-code'])
      const agy5 = migrated.presets[4]
      assert.equal(agy5.enabled, true)
      assert.equal(agy5.instanceAlias, 'agy5')
      assert.equal(agy5.argsTemplate[0], switcherPath)

      const persisted = JSON.parse(readFileSync(runner.presetsFilePath(), 'utf8')) as CliPresetsConfig
      assert.equal(persisted.presets.some((p) => p.id === 'agy-5'), true)

      // Minimal custom config without account_switcher.py agy presets must remain untouched
      const customConfig: CliPresetsConfig = {
        version: 1,
        defaultPresetId: 'p1',
        presets: [{
          id: 'p1',
          label: 'Custom',
          enabled: true,
          command: 'node',
          argsTemplate: ['-v'],
          mcpInjection: 'none',
          outputMode: 'text'
        }]
      }
      writeFileSync(runner.presetsFilePath(), JSON.stringify(customConfig, null, 2), 'utf8')
      const loadedCustom = runner.loadPresets()
      assert.deepEqual(loadedCustom.presets.map((p) => p.id), ['p1'])
    } finally {
      rmSync(userDir, { recursive: true, force: true })
    }
  })
})
