import { expect, mock, test } from 'claude-code/testing'
import { commandKey, isTestCommand, parseNotifications, parseTests } from '../hooks/tasks'

test('test commands are told apart from installs and config reads', () => {
  for (const c of ['npx playwright test', 'npx jest --watch=false', 'pnpm vitest run', 'npm test', 'cd web && npm run test:e2e', 'yarn e2e']) expect(isTestCommand(c)).toBe(true)
  for (const c of ['npm install jest', 'cat jest.config.js', 'npm run build', 'git log --grep=test']) expect(isTestCommand(c)).toBe(false)
  expect(commandKey('test', 'npm  test')).toBe(commandKey('test', 'npm test'))
})

test('playwright list output: counts, retries and the summary', () => {
  const running = parseTests('Running 4 tests using 2 workers\n\n  ✓  1 [chromium] › a.spec.ts:3:1 › logs in (1.2s)\n  ✘  2 [chromium] › a.spec.ts:9:1 › logs out (300ms)\n  ✓  3 [chromium] › a.spec.ts:9:1 › logs out (retry #1) (200ms)\n  -  4 [chromium] › a.spec.ts:20:1 › later\n')!
  expect([running.total, running.passed, running.failed, running.skipped]).toEqual([4, 2, 0, 1])
  const done = parseTests('Running 3 tests using 1 worker\n  ✘  1 a.spec.ts:1:1 › x (1s)\n\n  1) a.spec.ts:1:1 › x ──────────\n\n  1 failed\n    a.spec.ts:1:1 › x ──────\n  2 passed (3s)\n')!
  expect([done.passed, done.failed, done.finished]).toEqual([2, 1, true])
  expect(done.failures).toEqual(['a.spec.ts:1:1 › x'])
})

test('jest output: files while running, totals and failures at the end', () => {
  expect(parseTests('PASS src/a.test.js\n')!.files).toBe(1)
  const t = parseTests('PASS src/a.test.js\nFAIL src/b.test.js\n  ● math › adds\n\nTest Suites: 1 failed, 1 passed, 2 total\nTests:       1 failed, 5 passed, 6 total\n')!
  expect([t.passed, t.failed, t.total]).toEqual([5, 1, 6])
  expect(t.failures).toEqual(['math › adds'])
})

test('vitest output: file lines, then the summary', () => {
  const live = parseTests(' ✓ src/a.test.ts (3 tests) 5ms\n ❯ src/b.test.ts (4 tests | 1 failed) 10ms\n')!
  expect([live.passed, live.failed]).toEqual([6, 1])
  const end = parseTests(' FAIL  src/b.test.ts > sum > adds\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 6 passed (7)\n')!
  expect([end.passed, end.failed, end.total]).toEqual([6, 1, 7])
  expect(parseTests('building...\n')).toBeNull()
})

test('a task notification names the task and how it ended', () => {
  expect(parseNotifications('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>')).toEqual([{ id: 'b1', status: 'done' }])
  expect(parseNotifications('<task-notification><task-id>m1</task-id><event>line</event></task-notification>')).toEqual([])
})

const BAND = { hasSurvey: false, isWorking: true, maxRows: 30, bodyColumns: 140, scroll: { offset: 0, bodyRows: 30 }, view: {} }

test('a background test run shows its progress and failures, and ends with its notification', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  let output = 'Running 4 tests using 1 worker\n  ✓  1 a.spec.ts:1:1 › one (1s)\n'
  on('fs.stat', () => ({ value: { kind: 'file', size: output.length, mtimeMs: 0 } }) as never)
  on('fs.read', () => ({ value: output }) as never)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.render', () => ({ type: 'Text' as const, props: {}, children: ['ENGINE ROW'] }))
  on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: '/tmp/b1.out' } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await $.tool.call({ tool: 'Bash', command: 'npx playwright test', description: 'Run e2e', run_in_background: true, tool_use_id: 't1' } as any)
  await clock.advance(4_000)
  const ui = await $.ui.mount({ plugin: 'agent-crew', surface: 'desktop', component: 'AbovePrompt', props: BAND as never, viewport: { columns: 140, rows: 50 } })
  expect(await ui.find({ type: 'Text', text: /^1\/4 tests$/ })).toBeDefined()

  output += '  ✘  2 a.spec.ts:2:1 › two (1s)\n'
  await clock.advance(2_000)
  expect(await ui.find({ type: 'Text', text: /^2\/4 tests$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 failed/ })).toBeDefined()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await $.prompt.submit({ text: '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>', origin: { kind: 'task-notification' } } as any)
  expect(await ui.find({ type: 'Text', text: /^Failed$/ })).toBeDefined()
  await ui.unmount()
})
