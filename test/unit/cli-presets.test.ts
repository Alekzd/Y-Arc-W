import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  CLI_MAX_LOG_LINE_CHARS,
  defaultCliPresetsConfig,
  normalizeCliPresetsConfig,
  parseStreamJsonLine,
  renderCliTemplate,
  sanitizeCliLogLine,
  validateCliPreset
} from '../../src/shared/cli-presets.ts'

describe('cli-presets helpers', () => {
  test('defaultCliPresetsConfig provides agy-1..5 and CLI templates', () => {
    const cfg = defaultCliPresetsConfig()
    assert.equal(cfg.version, 1)
    assert.equal(cfg.defaultPresetId, 'agy-1')
    const ids = cfg.presets.map((p) => p.id)
    assert.deepEqual(ids, ['agy-1', 'agy-2', 'agy-3', 'agy-4', 'agy-5', 'claude-code', 'codex-cli', 'opencode'])
    assert.equal(cfg.presets[0].enabled, true)
    assert.equal(cfg.presets[0].instanceAlias, 'agy1')
    assert.equal(cfg.presets[3].enabled, true)
    assert.equal(cfg.presets[4].enabled, true)
    assert.equal(cfg.presets[4].instanceAlias, 'agy5')
    assert.equal(cfg.presets[5].mcpInjection, 'claude-json-file')
  })

  test('validateCliPreset rejects invalid inputs and normalizes valid ones', () => {
    assert.equal(validateCliPreset(null), null)
    assert.equal(validateCliPreset({ id: '', label: 'x', command: 'y', argsTemplate: [] }), null)
    assert.equal(validateCliPreset({ id: 'a', label: 'A', command: 'node', argsTemplate: [123] }), null)

    const valid = validateCliPreset({
      id: ' custom ',
      label: ' Custom CLI ',
      enabled: 1,
      command: ' node ',
      argsTemplate: ['run', '{{prompt}}'],
      mcpInjection: 'unknown-mode',
      outputMode: 'stream-json',
      env: { FOO: 'bar', BAD: 42, ' ': 'ignored' },
      instanceAlias: ' agy5 '
    })
    assert.deepEqual(valid, {
      id: 'custom',
      label: 'Custom CLI',
      enabled: true,
      command: 'node',
      argsTemplate: ['run', '{{prompt}}'],
      mcpInjection: 'env',
      outputMode: 'stream-json',
      env: { FOO: 'bar' },
      instanceAlias: 'agy5'
    })
  })

  test('normalizeCliPresetsConfig deduplicates and resolves defaultPresetId', () => {
    const fallback = normalizeCliPresetsConfig({ version: 1, presets: [] })
    assert.equal(fallback.defaultPresetId, 'agy-1')

    const normalized = normalizeCliPresetsConfig({
      defaultPresetId: 'missing',
      presets: [
        { id: 'p1', label: 'Disabled', enabled: false, command: 'node', argsTemplate: [] },
        { id: 'p2', label: 'Enabled', enabled: true, command: 'node', argsTemplate: ['-v'] },
        { id: 'p2', label: 'Duplicate', enabled: true, command: 'node', argsTemplate: ['-e'] }
      ]
    })
    assert.equal(normalized.presets.length, 2)
    assert.equal(normalized.defaultPresetId, 'p2')
  })

  test('renderCliTemplate substitutes placeholders literally without shell expansion', () => {
    const out = renderCliTemplate('run {{prompt}} && {{missing}} {{mcpUrl}}', {
      prompt: 'hello $(whoami) `id`',
      mcpUrl: 'http://127.0.0.1:9999/mcp'
    })
    assert.equal(out, 'run hello $(whoami) `id` &&  http://127.0.0.1:9999/mcp')
  })

  test('sanitizeCliLogLine strips ANSI codes and truncates long lines', () => {
    assert.equal(sanitizeCliLogLine('\u001b[32mOK\u001b[0m done\r  '), 'OK done')
    const long = 'x'.repeat(CLI_MAX_LOG_LINE_CHARS + 50)
    const clean = sanitizeCliLogLine(long)
    assert.equal(clean.length, CLI_MAX_LOG_LINE_CHARS)
    assert.ok(clean.endsWith('...'))
  })

  test('parseStreamJsonLine extracts readable text from NDJSON variants', () => {
    assert.equal(parseStreamJsonLine('   '), null)
    assert.equal(parseStreamJsonLine('plain line'), 'plain line')
    assert.equal(parseStreamJsonLine('{"text":"hello"}'), 'hello')
    assert.equal(parseStreamJsonLine('{"result":"finished"}'), 'finished')
    assert.equal(parseStreamJsonLine('{"message":"status ok"}'), 'status ok')
    assert.equal(parseStreamJsonLine('{"delta":{"text":"chunk"}}'), 'chunk')
    assert.equal(parseStreamJsonLine('{"message":{"content":[{"text":"one"},{"text":"two"}]}}'), 'one two')
    assert.equal(parseStreamJsonLine('{"type":"tool_use","name":"read_file"}'), '[tool_use] read_file')
    assert.equal(parseStreamJsonLine('{"type":"error","error":"boom"}'), '[error] boom')
    assert.equal(parseStreamJsonLine('{"type":"ping"}'), null)
    assert.equal(parseStreamJsonLine('{broken json'), '{broken json')
  })
})
