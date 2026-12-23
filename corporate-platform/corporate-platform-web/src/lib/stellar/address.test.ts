import { describe, it, expect } from 'vitest'
import { encodeStellarAddress, isValidStellarAddress } from './address'

function payload(byte: number): Uint8Array {
  return new Uint8Array(32).fill(byte)
}

describe('isValidStellarAddress', () => {
  it('accepts a well-formed account address (round-trip encoded)', () => {
    const address = encodeStellarAddress('account', payload(1))
    expect(address).toHaveLength(56)
    expect(address.startsWith('G')).toBe(true)
    expect(isValidStellarAddress(address)).toBe(true)
  });

  it('accepts a well-formed contract id only when contract is an allowed kind', () => {
    const contractId = encodeStellarAddress('contract', payload(2))
    expect(contractId.startsWith('C')).toBe(true)
    expect(isValidStellarAddress(contractId, ['contract'])).toBe(true)
    expect(isValidStellarAddress(contractId, ['account'])).toBe(false)
  });

  it('rejects an address with a corrupted checksum', () => {
    const address = encodeStellarAddress('account', payload(3))
    const corrupted = address.slice(0, -1) + (address.at(-1) === 'A' ? 'B' : 'A')
    expect(isValidStellarAddress(corrupted)).toBe(false)
  });

  it('rejects the wrong length', () => {
    const address = encodeStellarAddress('account', payload(4))
    expect(isValidStellarAddress(address.slice(0, -1))).toBe(false)
    expect(isValidStellarAddress(address + 'A')).toBe(false)
  });

  it('rejects non-base32 characters', () => {
    const address = encodeStellarAddress('account', payload(5))
    expect(isValidStellarAddress('0' + address.slice(1))).toBe(false)
  });

  it('rejects non-string input', () => {
    expect(isValidStellarAddress(undefined)).toBe(false)
    expect(isValidStellarAddress(12345)).toBe(false)
    expect(isValidStellarAddress(null)).toBe(false)
  });
});
