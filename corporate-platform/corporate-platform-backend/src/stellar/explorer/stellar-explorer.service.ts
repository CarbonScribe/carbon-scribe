import { Injectable } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';

export type StellarExplorerNetwork = 'public' | 'testnet' | 'futurenet';

const NETWORK_BASE_URLS: Record<StellarExplorerNetwork, string> = {
  public: 'https://stellar.expert/explorer/public',
  testnet: 'https://stellar.expert/explorer/testnet',
  futurenet: 'https://stellar.expert/explorer/futurenet',
};

/**
 * Builds Stellar explorer links from configuration instead of a hardcoded
 * network (#916). Base URL is derived from STELLAR_NETWORK, with an optional
 * STELLAR_EXPLORER_BASE_URL override for a self-hosted or alternate explorer.
 */
@Injectable()
export class StellarExplorerService {
  constructor(private readonly configService: ConfigService) {}

  private resolveNetwork(): StellarExplorerNetwork {
    const raw = (
      this.configService.getStellarConfig().network || ''
    ).toLowerCase();
    if (raw === 'testnet') return 'testnet';
    if (raw === 'futurenet') return 'futurenet';
    // 'public', 'mainnet', and unset all resolve to the public explorer —
    // mirrors the networkPassphrase fallback in startup-validator.ts, which
    // treats anything other than the literal 'testnet' as production.
    return 'public';
  }

  private baseUrl(): string {
    const override = process.env.STELLAR_EXPLORER_BASE_URL;
    if (override) return override.replace(/\/+$/, '');
    return NETWORK_BASE_URLS[this.resolveNetwork()];
  }

  /** Returns null when there's no real transaction hash to link to. */
  txUrl(transactionHash?: string | null): string | null {
    if (!transactionHash) return null;
    return `${this.baseUrl()}/tx/${transactionHash}`;
  }

  accountUrl(address?: string | null): string | null {
    if (!address) return null;
    return `${this.baseUrl()}/account/${address}`;
  }

  contractUrl(contractId?: string | null): string | null {
    if (!contractId) return null;
    return `${this.baseUrl()}/contract/${contractId}`;
  }
}
