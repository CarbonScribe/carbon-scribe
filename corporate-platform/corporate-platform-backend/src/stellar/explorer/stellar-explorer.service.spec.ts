import { Test } from '@nestjs/testing';
import { StellarExplorerService } from './stellar-explorer.service';
import { ConfigService } from '../../config/config.service';

describe('StellarExplorerService', () => {
  const originalOverride = process.env.STELLAR_EXPLORER_BASE_URL;

  afterEach(() => {
    if (originalOverride === undefined) {
      delete process.env.STELLAR_EXPLORER_BASE_URL;
    } else {
      process.env.STELLAR_EXPLORER_BASE_URL = originalOverride;
    }
  });

  async function build(network: string | undefined) {
    delete process.env.STELLAR_EXPLORER_BASE_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        StellarExplorerService,
        {
          provide: ConfigService,
          useValue: {
            getStellarConfig: () => ({ network }),
          },
        },
      ],
    }).compile();

    return moduleRef.get(StellarExplorerService);
  }

  it('builds a public explorer tx url', async () => {
    const service = await build('public');
    expect(service.txUrl('abc123')).toBe(
      'https://stellar.expert/explorer/public/tx/abc123',
    );
  });

  it('builds a testnet explorer tx url', async () => {
    const service = await build('testnet');
    expect(service.txUrl('abc123')).toBe(
      'https://stellar.expert/explorer/testnet/tx/abc123',
    );
  });

  it('builds a futurenet explorer tx url', async () => {
    const service = await build('futurenet');
    expect(service.txUrl('abc123')).toBe(
      'https://stellar.expert/explorer/futurenet/tx/abc123',
    );
  });

  it('falls back to public for an unset or unrecognized network', async () => {
    const service = await build(undefined);
    expect(service.txUrl('abc123')).toBe(
      'https://stellar.expert/explorer/public/tx/abc123',
    );
  });

  it('returns null when there is no transaction hash', async () => {
    const service = await build('public');
    expect(service.txUrl(undefined)).toBeNull();
    expect(service.txUrl(null)).toBeNull();
  });

  it('honors a STELLAR_EXPLORER_BASE_URL override, trimming trailing slashes', async () => {
    const service = await build('testnet');
    process.env.STELLAR_EXPLORER_BASE_URL =
      'https://my-explorer.example/custom/';
    expect(service.txUrl('abc123')).toBe(
      'https://my-explorer.example/custom/tx/abc123',
    );
  });

  it('builds account and contract urls', async () => {
    const service = await build('public');
    expect(service.accountUrl('GABC')).toBe(
      'https://stellar.expert/explorer/public/account/GABC',
    );
    expect(service.contractUrl('CABC')).toBe(
      'https://stellar.expert/explorer/public/contract/CABC',
    );
    expect(service.accountUrl(undefined)).toBeNull();
    expect(service.contractUrl(undefined)).toBeNull();
  });
});
