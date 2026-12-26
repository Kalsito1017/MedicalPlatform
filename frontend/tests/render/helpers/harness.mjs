import { settle } from '../../domshim.mjs';

const results = [];

export async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error && error.message ? error.message : String(error) });
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertContains(text, needle, message) {
  assert(text.includes(needle), `${message} — expected to find ${JSON.stringify(needle)} in output`);
}

export async function waitFor(condition, timeout = 1200) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (condition()) return true;
    await settle(20);
  }
  return false;
}

export function assertEqualLocal(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  }
}

export function report() {
  const failed = results.filter((r) => !r.ok);
  for (const result of results) {
    process.stdout.write(`${result.ok ? 'PASS' : 'FAIL'} ${result.name}${result.ok ? '' : `: ${result.detail}`}\n`);
  }
  process.stdout.write(`\n${results.length - failed.length}/${results.length} render-path scenarios passed\n`);
  if (failed.length > 0) process.exitCode = 1;
}
