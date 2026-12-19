/**
 * Validates and normalizes a configured API/WebSocket base URL (#900).
 *
 * A misconfigured or unvalidated base URL — a typo, a stray trailing
 * garbage string, or an http:// origin that silently ships to production —
 * fails open today: axios/WebSocket just send requests wherever the bad
 * value points. This throws instead, as early as module load, so a broken
 * deployment fails loudly rather than leaking traffic.
 */

export interface ApiBaseUrlOptions {
  /** Defaults to NODE_ENV === "production". */
  isProduction?: boolean;
  /** Label used in error messages, e.g. the source env var's name. */
  label?: string;
}

export class InvalidApiBaseUrlError extends Error {}

/**
 * Parses `raw` as an absolute URL whose protocol is in `allowedProtocols`.
 * Returns the URL with any trailing slash removed.
 */
function validateUrl(
  raw: string,
  allowedProtocols: readonly string[],
  label: string,
): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new InvalidApiBaseUrlError(`${label} must not be empty`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidApiBaseUrlError(`${label} is not a valid URL: "${trimmed}"`);
  }

  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new InvalidApiBaseUrlError(
      `${label} must use ${allowedProtocols.join(" or ")}, got "${parsed.protocol}" (${trimmed})`,
    );
  }

  return trimmed.replace(/\/+$/, "");
}

/**
 * Parses `raw` as an absolute http(s) URL, requiring https when
 * `isProduction` (directly or via NODE_ENV).
 */
export function validateApiBaseUrl(
  raw: string,
  options: ApiBaseUrlOptions = {},
): string {
  const label = options.label ?? "API base URL";
  const isProduction =
    options.isProduction ?? process.env.NODE_ENV === "production";
  return validateUrl(raw, isProduction ? ["https:"] : ["http:", "https:"], label);
}

/**
 * Parses `raw` as an absolute ws(s) URL, requiring wss when `isProduction`
 * (directly or via NODE_ENV).
 */
export function validateWebSocketBaseUrl(
  raw: string,
  options: ApiBaseUrlOptions = {},
): string {
  const label = options.label ?? "WebSocket base URL";
  const isProduction =
    options.isProduction ?? process.env.NODE_ENV === "production";
  return validateUrl(raw, isProduction ? ["wss:"] : ["ws:", "wss:"], label);
}
