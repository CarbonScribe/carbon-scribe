import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';

/**
 * Lint-style regression guard for #907: this repo has no ESLint config
 * (package.json's "lint" script is just `tsc --noEmit`), so this test
 * stands in for the "ESLint rule" the issue asks for. It fails if any
 * source file outside the shared HTTP/auth layer calls raw `fetch(...)`
 * while also setting an `Authorization` header nearby, instead of going
 * through `authorizedFetch` (or the `apiRequest`/`authApiClient` layer).
 */

const SRC_DIR = path.join(__dirname, '..', '..');

// Files that legitimately own raw `fetch` + `Authorization` header logic:
// authorizedFetch.ts itself, and the shared request-client layers it sits
// atop or alongside (pre-existing; consolidating them is out of scope here).
const ALLOWLIST = new Set([
  path.join(SRC_DIR, 'lib', 'api', 'authorizedFetch.ts'),
  path.join(SRC_DIR, 'lib', 'api', 'http.ts'),
  path.join(SRC_DIR, 'lib', 'api', 'auth-http.ts'),
  path.join(SRC_DIR, 'lib', 'api', 'apiClient.ts'),
  path.join(SRC_DIR, 'services', 'api-client.ts'),
]);

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      collectSourceFiles(fullPath, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(fullPath);
    }
  }
  return out;
}

function findUnguardedRawFetchCalls(content: string): number[] {
  const lines = content.split('\n');
  const rawFetchLineNumbers: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (/(?<!authorized)\bfetch\(/i.test(lines[i])) {
      rawFetchLineNumbers.push(i + 1);
    }
  }

  if (rawFetchLineNumbers.length === 0) return [];

  // A raw fetch call anywhere in a file that also builds or sets an
  // Authorization header anywhere else in the same file (whether inline,
  // via a headers object built just above, or via a helper like
  // getAuthHeaders()) means that call is authenticating outside the
  // shared helper.
  if (!/Authorization/.test(content)) return [];

  return rawFetchLineNumbers;
}

describe('authorizedFetch guard (#907)', () => {
  it('has no raw fetch() calls with an Authorization header outside the shared helper', () => {
    const files = collectSourceFiles(SRC_DIR);
    const violations: string[] = [];

    for (const file of files) {
      if (ALLOWLIST.has(file)) continue;
      const content = readFileSync(file, 'utf-8');
      const offendingLines = findUnguardedRawFetchCalls(content);
      for (const line of offendingLines) {
        violations.push(`${path.relative(SRC_DIR, file)}:${line}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
