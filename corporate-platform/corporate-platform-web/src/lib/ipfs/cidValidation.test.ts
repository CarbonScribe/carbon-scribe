import { describe, it, expect } from 'vitest';
import { isValidCid, parseBatchCids } from './cidValidation';

const VALID_CIDV0 = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const VALID_CIDV1_BASE32 = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';

describe('isValidCid (#908)', () => {
  it('accepts a real CIDv0', () => {
    expect(isValidCid(VALID_CIDV0)).toBe(true);
  });

  it('accepts a real CIDv1 (base32)', () => {
    expect(isValidCid(VALID_CIDV1_BASE32)).toBe(true);
  });

  it('rejects arbitrary tokens', () => {
    expect(isValidCid('not-a-cid')).toBe(false);
    expect(isValidCid('hello world')).toBe(false);
    expect(isValidCid('')).toBe(false);
  });

  it('rejects a CIDv0-shaped string with the wrong length', () => {
    expect(isValidCid('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd')).toBe(false);
  });

  it('rejects a CIDv0-shaped string with an invalid base58 character', () => {
    // '0' (zero) is not in the base58btc alphabet
    expect(isValidCid('Qm0wAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG')).toBe(false);
  });
});

describe('parseBatchCids (#908)', () => {
  it('splits on commas, whitespace and newlines', () => {
    const input = `${VALID_CIDV0}, ${VALID_CIDV1_BASE32}\n${VALID_CIDV0}`;
    const result = parseBatchCids(input);

    expect(result.cids).toEqual([VALID_CIDV0, VALID_CIDV1_BASE32]);
    expect(result.duplicatesRemoved).toBe(1);
    expect(result.invalid).toEqual([]);
  });

  it('lists invalid entries separately instead of silently dropping them', () => {
    const result = parseBatchCids(`${VALID_CIDV0}, not-a-cid, also-bad`);

    expect(result.cids).toEqual([VALID_CIDV0]);
    expect(result.invalid).toEqual(['not-a-cid', 'also-bad']);
  });

  it('returns empty results for blank input', () => {
    const result = parseBatchCids('   \n\n  ');

    expect(result.cids).toEqual([]);
    expect(result.invalid).toEqual([]);
    expect(result.duplicatesRemoved).toBe(0);
  });
});
