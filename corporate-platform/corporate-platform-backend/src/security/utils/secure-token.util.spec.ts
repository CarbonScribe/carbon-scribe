import {
  MIN_BYPASS_TOKEN_BYTES,
  firstHeaderValue,
  matchBypassTokenIndex,
  parseBypassTokenList,
  validateBypassTokenEnv,
} from './secure-token.util';

const TOKEN_A = 'a'.repeat(40);
const TOKEN_B = 'b'.repeat(40);

describe('secure-token.util', () => {
  describe('parseBypassTokenList', () => {
    it('splits a comma-separated list and trims entries', () => {
      expect(parseBypassTokenList(`${TOKEN_A}, ${TOKEN_B} ,,`)).toEqual([
        TOKEN_A,
        TOKEN_B,
      ]);
    });

    it('returns an empty list for unset or blank values', () => {
      expect(parseBypassTokenList(undefined)).toEqual([]);
      expect(parseBypassTokenList(null)).toEqual([]);
      expect(parseBypassTokenList('  , ,')).toEqual([]);
    });
  });

  describe('matchBypassTokenIndex', () => {
    it('returns the index of the matching token', () => {
      expect(matchBypassTokenIndex(TOKEN_B, [TOKEN_A, TOKEN_B])).toBe(1);
    });

    it('returns -1 for a wrong token', () => {
      expect(matchBypassTokenIndex('wrong-token-value', [TOKEN_A])).toBe(-1);
    });

    it('returns -1 when no tokens are configured or none provided', () => {
      expect(matchBypassTokenIndex(TOKEN_A, [])).toBe(-1);
      expect(matchBypassTokenIndex(undefined, [TOKEN_A])).toBe(-1);
      expect(matchBypassTokenIndex(null, [TOKEN_A])).toBe(-1);
    });

    it('accepts every token in a rotation list', () => {
      const tokens = [TOKEN_A, TOKEN_B, 'c'.repeat(40)];
      expect(matchBypassTokenIndex(TOKEN_A, tokens)).toBe(0);
      expect(matchBypassTokenIndex(TOKEN_B, tokens)).toBe(1);
      expect(matchBypassTokenIndex('c'.repeat(40), tokens)).toBe(2);
    });
  });

  describe('validateBypassTokenEnv', () => {
    it('rejects tokens shorter than 32 bytes', () => {
      const errors = validateBypassTokenEnv('TEST_TOKEN', 'short-token');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('TEST_TOKEN');
      expect(errors[0]).toContain(String(MIN_BYPASS_TOKEN_BYTES));
    });

    it('rejects a rotation list containing one short token', () => {
      const errors = validateBypassTokenEnv(
        'TEST_TOKEN',
        `${TOKEN_A}, tiny, ${TOKEN_B}`,
      );
      expect(errors).toHaveLength(1);
    });

    it('accepts unset values and sufficiently long tokens', () => {
      expect(validateBypassTokenEnv('TEST_TOKEN', undefined)).toEqual([]);
      expect(validateBypassTokenEnv('TEST_TOKEN', '')).toEqual([]);
      expect(
        validateBypassTokenEnv('TEST_TOKEN', `${TOKEN_A}, ${TOKEN_B}`),
      ).toEqual([]);
    });
  });

  describe('firstHeaderValue', () => {
    it('handles string, array, and missing headers', () => {
      expect(firstHeaderValue('abc')).toBe('abc');
      expect(firstHeaderValue(['abc', 'def'])).toBe('abc');
      expect(firstHeaderValue(undefined)).toBeUndefined();
    });
  });
});
