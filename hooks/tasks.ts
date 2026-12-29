// Pure logic for background tasks and test runs. No `$` here, so everything is testable.

import type { TaskKind, TestRun } from '../types'

export const MAX_FAILURES = 20

const TEST_COMMAND = /(?:^|[\s;&|/])(?:playwright\s+test|jest|vitest)(?=$|[\s;&|])|(?:^|[;&|]\s*|\s)(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|e2e)(?::[\w:-]+)?(?=$|[\s;&|])/
const INSTALL = /\b(?:npm|pnpm|yarn|bun|npx)\s+(?:i|install|add|remove|uninstall)\b/

/** Whether a shell command runs a Playwright, Jest or Vitest suite. */
export const isTestCommand = (command: string) => TEST_COMMAND.test(command) && !INSTALL.test(command)

/** The history key of a command: the same command learns from its own past runs. */
export function commandKey(kind: TaskKind, text: string): string {
  // Hashed, so no command line is kept in the plugin's store
  let h = 0
  for (const ch of text.replace(/\s+/g, ' ').trim()) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return `${kind}|${h.toString(36)}`
}

/** The kind of a task as the engine's Stop event labels it, or null for one the crew already draws. */
export function kindOf(type: string): TaskKind | null {
  const t = type.toLowerCase()
  if (t.includes('subagent') || t.includes('agent') || t.includes('teammate')) return null
  if (t.includes('monitor')) return 'monitor'
  if (t.includes('workflow')) return 'workflow'
  if (t.includes('mcp')) return 'mcp'
  if (t.includes('shell') || t.includes('bash')) return 'shell'
  return null
}

/** The tasks a `<task-notification>` prompt reports as ended. Monitor events carry no status. */
export function parseNotifications(text: string): { id: string; status: 'done' | 'failed' | 'cancelled' }[] {
  const out: { id: string; status: 'done' | 'failed' | 'cancelled' }[] = []
  for (const block of text.split('<task-notification>').slice(1) as string[]) {
    const body = block.split('</task-notification>')[0]!
    const id = /<task-id>([^<]+)<\/task-id>/.exec(body)?.[1]?.trim()
    const status = /<status>([^<]+)<\/status>/.exec(body)?.[1]?.trim()
    if (!id || !status) continue
    out.push({ id, status: status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'cancelled' })
  }
  return out
}

/** The text a Bash result holds, whether it succeeded or failed. */
export function outputOf(result: unknown): string {
  const r = result as { result?: unknown; content?: unknown; message?: unknown }
  const inner = r?.result as { stdout?: unknown; stderr?: unknown } | string | undefined
  if (typeof inner === 'string') return inner
  const parts = [inner?.stdout, inner?.stderr, r?.content, r?.message].filter((x): x is string => typeof x === 'string')
  return parts.join('\n')
}

export const testsDone = (t: TestRun) => t.passed + t.failed + t.skipped

/** "12/40 tests", "12 tests", or "3 files" while a runner reports only files. */
export function testProgressText(t: TestRun): string {
  const done = testsDone(t)
  if (t.total) return `${done}/${t.total} tests`
  if (done) return `${done} tests`
  return t.files ? `${t.files} files` : 'Running tests'
}

export function testCountsText(t: TestRun): string {
  return [t.passed ? `${t.passed} passed` : '', t.failed ? `${t.failed} failed` : '', t.skipped ? `${t.skipped} skipped` : ''].filter(Boolean).join(', ')
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const tidy = (s: string) => s.replace(/\s*[─]{2,}.*$/, '').replace(/\s*\(retry #\d+\)/, '').replace(/\s*\(?\d+(?:\.\d+)?\s?m?s\)?\s*$/, '').trim()

/**
 * Reads what Playwright (list, line, dot), Jest and Vitest print to a pipe. Null when the text
 * holds nothing from a test runner yet. A runner's closing summary wins over the lines counted.
 */
export function parseTests(raw: string): TestRun | null {
  const lines = raw.replace(ANSI, '').split(/\r?\n|\r/)
  const outcomes = new Map<string, 'passed' | 'failed' | 'skipped'>()
  const files = new Map<string, { tests: number; failed: number; skipped: number }>()
  const failures = new Set<string>()
  const summary: { passed?: number; failed?: number; skipped?: number; total?: number } = {}
  let total: number | undefined
  let lineAt = 0
  const dots = { passed: 0, failed: 0, skipped: 0 }
  let playwright = false
  for (const line of lines) {
    let m: RegExpExecArray | null
    if ((m = /^\s*Running (\d+) tests? using \d+ workers?/.exec(line))) {
      total = Number(m[1]!)
      playwright = true
    } else if (playwright && (m = /^\s*(✓|✔|ok|✘|✗|x|-)\s+\d+\s+(.+)$/.exec(line))) {
      const name = tidy(m[2]!)
      const outcome = m[1]! === '-' ? 'skipped' : m[1]! === '✘' || m[1]! === '✗' || m[1]! === 'x' ? 'failed' : 'passed'
      outcomes.set(name, outcome) // a retry's outcome replaces the first attempt's
    } else if (playwright && (m = /^\s*\[(\d+)\/(\d+)\]/.exec(line))) {
      lineAt = Math.max(lineAt, Number(m[1]!) - 1)
    } else if (playwright && /^[·F×°±T]+$/.test(line)) {
      for (const c of line) dots[c === '·' || c === '±' ? 'passed' : c === '°' ? 'skipped' : c === '×' ? 'skipped' : 'failed'] += 1
    } else if (playwright && (m = /^\s+\d+\)\s+(.+›.+)$/.exec(line))) {
      failures.add(tidy(m[1]!))
    } else if (playwright && (m = /^\s+(\d+) (passed|failed|flaky|skipped|did not run|interrupted)\b/.exec(line))) {
      const n = Number(m[1]!)
      const key = m[2]! === 'passed' || m[2]! === 'flaky' ? 'passed' : m[2]! === 'failed' || m[2]! === 'interrupted' ? 'failed' : 'skipped'
      summary[key] = (summary[key] ?? 0) + n
    } else if ((m = /^\s*[✓❯×↓]\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+\((\d+) tests?([^)]*)\)/.exec(line))) {
      files.set(m[1]!, { tests: Number(m[2]!), failed: Number(/(\d+) failed/.exec(m[3]!)?.[1] ?? 0), skipped: Number(/(\d+) skipped/.exec(m[3]!)?.[1] ?? 0) })
    } else if ((m = /^\s*(PASS|FAIL)\s+(\S+\.[cm]?[jt]sx?)(?:\s*>\s*(.+))?/.exec(line))) {
      if (m[3]!) failures.add(tidy(`${m[2]!} > ${m[3]!}`))
      else if (!files.has(m[2]!)) files.set(m[2]!, { tests: 0, failed: 0, skipped: 0 })
    } else if ((m = /^\s*●\s+(.+)$/.exec(line))) {
      if (m[1]!.trim() !== 'Console') failures.add(tidy(m[1]!))
    } else if ((m = /^\s+(✓|✔|✕|✗|×|○)\s+(.+?)(?:\s+\(?\d+\s?m?s\)?)?$/.exec(line)) && !playwright) {
      const outcome = m[1]! === '○' ? 'skipped' : m[1]! === '✓' || m[1]! === '✔' ? 'passed' : 'failed'
      outcomes.set(`${files.size}|${m[2]!}`, outcome)
      if (outcome === 'failed') failures.add(tidy(m[2]!))
    } else if ((m = /^\s*Tests:?\s+(\d+ .*?)(?:,\s*(\d+) total|\s*\((\d+)\))\s*$/.exec(line))) {
      summary.total = Number(m[2]! ?? m[3]!)
      summary.passed = Number(/(\d+) passed/.exec(m[1]!)?.[1] ?? 0)
      summary.failed = Number(/(\d+) failed/.exec(m[1]!)?.[1] ?? 0)
      summary.skipped = Number(/(\d+) (?:skipped|todo)/.exec(m[1]!)?.[1] ?? 0)
    }
  }
  const count = { passed: 0, failed: 0, skipped: 0 }
  for (const o of outcomes.values()) count[o] += 1
  // Vitest's file lines carry each file's totals: use them when they say more than the test lines
  const fromFiles = [...files.values()].reduce((s, f) => ({ passed: s.passed + f.tests - f.failed - f.skipped, failed: s.failed + f.failed, skipped: s.skipped + f.skipped }), { passed: 0, failed: 0, skipped: 0 })
  const dotted = dots.passed + dots.failed + dots.skipped
  const size = (c: typeof count) => c.passed + c.failed + c.skipped
  let counted = [fromFiles, dots].reduce((best, c) => (size(c) > size(best) ? c : best), count)
  // The line reporter names no outcomes while it runs: what it has passed counts as passed
  if (!dotted && lineAt > size(counted)) counted = { ...counted, passed: lineAt - counted.failed - counted.skipped }
  const finished = summary.passed !== undefined || summary.failed !== undefined || summary.skipped !== undefined
  const final = finished ? { passed: summary.passed ?? 0, failed: summary.failed ?? 0, skipped: summary.skipped ?? 0 } : { ...counted, failed: Math.max(counted.failed, failures.size) }
  if (total === undefined && summary.total === undefined && !size(final) && !files.size && !failures.size) return null
  const all = summary.total ?? total ?? (finished ? size(final) : undefined)
  return {
    ...final,
    ...(all !== undefined ? { total: all } : {}),
    ...(files.size ? { files: files.size } : {}),
    failures: [...failures].slice(0, MAX_FAILURES),
    ...(finished ? { finished: true as const } : {}),
  }
}
