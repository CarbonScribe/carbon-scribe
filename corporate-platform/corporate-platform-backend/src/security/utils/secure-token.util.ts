import { createHash, timingSafeEqual } from 'crypto';

/**
 * Minimum length (in bytes) for any admin/tenant bypass token. Shorter
 * tokens are rejected at startup by StartupValidator — a bypass token is a
 * bearer credential and must have enough entropy to resist guessing.
 */
export const MIN_BYPASS_TOKEN_BYTES = 32;

/**
 * Environment variables that carry bypass tokens. Each accepts a
 * comma-separated list so a new token can be deployed before the old one
 * is retired (rotation without downtime).
 */
export const BYPASS_TOKEN_ENV_VARS = [
  'ADMIN_SECURITY_OVERRIDE_TOKEN',
  'TENANT_SYSTEM_BYPASS_TOKEN',
] as const;

/**
 * Splits a comma-separated token environment variable into individual
 * tokens. Empty entries and surrounding whitespace are ignored.
 */
export function parseBypassTokenList(
  raw: string | undefined | null,
): string[] {
  return (raw ?? '')
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/**
 * Returns human-readable validation errors for a bypass token env var.
 * An unset/empty value is allowed (the bypass is simply disabled); every
 * configured token must be at least MIN_BYPASS_TOKEN_BYTES bytes.
 */
export function validateBypassTokenEnv(
  envName: string,
  raw: string | undefined | null,
): string[] {
  const errors: string[] = [];
  for (const token of parseBypassTokenList(raw)) {
    const byteLength = Buffer.byteLength(token, 'utf8');
    if (byteLength < MIN_BYPASS_TOKEN_BYTES) {
      errors.push(
        `${envName} contains a token shorter than ${MIN_BYPASS_TOKEN_BYTES} bytes (${byteLength} bytes) — bypass tokens must be at least ${MIN_BYPASS_TOKEN_BYTES} bytes`,
      );
    }
  }
  return errors;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time membership check for a provided token against a list of
 * configured tokens. Both sides are SHA-256 digested before comparison so
 * `timingSafeEqual` always operates on equal-length buffers (it throws on
 * length mismatch) and the comparison does not leak token length or which
 * list position matched.
 *
 * Returns the index of the matching token, or -1 when nothing matches.
 */
export function matchBypassTokenIndex(
  provided: string | undefined | null,
  tokens: string[],
): number {
  if (!provided || tokens.length === 0) {
    return -1;
  }

  const providedDigest = digest(provided);
  let matchedIndex = -1;

  for (let i = 0; i < tokens.length; i += 1) {
    if (timingSafeEqual(providedDigest, digest(tokens[i]))) {
      matchedIndex = i;
    }
  }

  return matchedIndex;
}

/**
 * Extracts the first value of a header that may arrive as a string, an
 * array of strings, or be absent.
 */
export function firstHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && value.length > 0) {
    return value[0];
  }
  return undefined;
}
