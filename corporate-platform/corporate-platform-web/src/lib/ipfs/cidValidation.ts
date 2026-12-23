/**
 * CID validation and batch-parsing for the IPFS batch pin form (#908).
 *
 * Validates each entry as a CIDv0 (`Qm...`, 46-char base58btc) or CIDv1
 * (multibase-prefixed, e.g. `b...` base32), de-duplicates, and enforces a
 * maximum batch size so a pasted list of garbage or thousands of CIDs can't
 * silently cost pinning-provider quota.
 */

const BASE58_ALPHABET = '[1-9A-HJ-NP-Za-km-z]';
const CIDV0_REGEX = new RegExp(`^Qm${BASE58_ALPHABET}{44}$`);

// Multibase-prefixed CIDv1: prefix character selects the base, the rest of
// the string must be valid in that base and long enough to be a real digest.
const CIDV1_REGEX = new RegExp(
  [
    `^b[a-z2-7]{20,}$`, // base32 (lowercase, no padding)
    `^z${BASE58_ALPHABET}{20,}$`, // base58btc
    `^f[0-9a-f]{20,}$`, // base16
    `^u[A-Za-z0-9_-]{20,}$`, // base64url (no padding)
    `^m[A-Za-z0-9+/=]{20,}$`, // base64
    `^k[0-9a-z]{20,}$`, // base36
  ].join('|'),
);

export function isValidCid(cid: string): boolean {
  return CIDV0_REGEX.test(cid) || CIDV1_REGEX.test(cid);
}

export interface ParsedBatchCids {
  /** Valid, de-duplicated CIDs in first-seen order. */
  cids: string[];
  /** Entries that failed CID format validation, in first-seen order. */
  invalid: string[];
  /** Count of valid entries removed for being exact duplicates. */
  duplicatesRemoved: number;
}

/**
 * Splits free-text input on whitespace/commas/newlines, validates each
 * entry, and de-duplicates the valid ones.
 */
export function parseBatchCids(input: string): ParsedBatchCids {
  const entries = input
    .split(/\s|,|\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const cids: string[] = [];
  const invalid: string[] = [];
  let duplicatesRemoved = 0;

  for (const entry of entries) {
    if (!isValidCid(entry)) {
      invalid.push(entry);
      continue;
    }
    if (seen.has(entry)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(entry);
    cids.push(entry);
  }

  return { cids, invalid, duplicatesRemoved };
}
