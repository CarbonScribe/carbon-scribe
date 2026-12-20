/**
 * Minimal from-scratch implementation of Stellar's StrKey encoding (base32 + CRC16-XMODEM
 * checksum) so address/contract-id shape can be validated client-side without pulling in
 * the full `@stellar/stellar-sdk` dependency just for this check.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

// version byte >> 3 gives the leading StrKey character: 6 -> 'G', 2 -> 'C'
const VERSION_BYTE = {
  account: 6 << 3,
  contract: 2 << 3,
} as const

export type StellarAddressKind = keyof typeof VERSION_BYTE

function base32Decode(input: string): Uint8Array | null {
  if (!/^[A-Z2-7]+$/.test(input)) return null

  let bits = 0
  let value = 0
  const bytes: number[] = []

  for (const char of input) {
    const index = BASE32_ALPHABET.indexOf(char)
    if (index === -1) return null
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }

  return new Uint8Array(bytes)
}

function base32Encode(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let output = ''

  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 0x1f]
      bits -= 5
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f]
  }

  return output
}

function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0x0000
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i += 1) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1
      crc &= 0xffff
    }
  }
  return crc
}

/** Encodes a 32-byte payload under the given StrKey version. Exported for tests (round-trip checks). */
export function encodeStellarAddress(kind: StellarAddressKind, payload: Uint8Array): string {
  if (payload.length !== 32) {
    throw new Error('Stellar StrKey payloads must be 32 bytes')
  }
  const versionByte = VERSION_BYTE[kind]
  const withVersion = new Uint8Array(33)
  withVersion[0] = versionByte
  withVersion.set(payload, 1)

  const checksum = crc16xmodem(withVersion)
  const full = new Uint8Array(35)
  full.set(withVersion)
  full[33] = checksum & 0xff
  full[34] = (checksum >>> 8) & 0xff

  return base32Encode(full)
}

/**
 * Validates that a string is a well-formed Stellar StrKey address: correct length,
 * valid base32 alphabet, correct version byte for the allowed kinds, and a matching
 * CRC16-XMODEM checksum. Does not check that the address exists on-chain.
 */
export function isValidStellarAddress(
  value: unknown,
  kinds: StellarAddressKind[] = ['account'],
): boolean {
  if (typeof value !== 'string' || value.length !== 56) return false

  const decoded = base32Decode(value.toUpperCase())
  if (!decoded || decoded.length !== 35) return false

  const versionByte = decoded[0]
  const withVersion = decoded.slice(0, 33)
  const expectedChecksum = crc16xmodem(withVersion)
  const actualChecksum = decoded[33] | (decoded[34] << 8)

  if (expectedChecksum !== actualChecksum) return false

  return kinds.some((kind) => VERSION_BYTE[kind] === versionByte)
}
