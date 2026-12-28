jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('hashed-password'),
}));

import { DevBootstrapSeedService } from './dev-bootstrap-seed.service';

describe('DevBootstrapSeedService', () => {
  const originalEnv = { ...process.env };
  let prisma: any;
  let service: DevBootstrapSeedService;

  beforeEach(() => {
    process.env = { ...originalEnv };
    prisma = {
      company: {
        upsert: jest
          .fn()
          .mockResolvedValue({ id: 'seed-dev-company', name: 'Acme Corp' }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    service = new DevBootstrapSeedService(prisma);
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  it.each([
    ['development', 'true', true],
    ['development', 'false', false],
    ['development', undefined, false],
    ['test', 'true', true],
    ['test', 'false', false],
    ['test', undefined, false],
    ['production', 'true', false],
    ['production', 'false', false],
    ['production', undefined, false],
    ['staging', 'true', false],
    ['staging', 'false', false],
    ['staging', undefined, false],
    [undefined, 'true', false],
    [undefined, 'false', false],
    [undefined, undefined, false],
  ])(
    'guard matrix: NODE_ENV=%s DEV_SEED_ENABLED=%s',
    (nodeEnv, enabled, expected) => {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
      if (enabled === undefined) delete process.env.DEV_SEED_ENABLED;
      else process.env.DEV_SEED_ENABLED = enabled;

      expect((service as any).shouldSeed()).toBe(expected);
    },
  );

  it('does not reset an existing password by default', async () => {
    process.env.NODE_ENV = 'development';
    process.env.DEV_SEED_ENABLED = 'true';
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/db';
    delete process.env.DEV_SEED_RESET_PASSWORD;
    prisma.user.findUnique.mockResolvedValue({ id: 'existing-user' });

    await service.onApplicationBootstrap();

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ password: expect.anything() }),
      }),
    );
  });

  it('refuses a non-local database and does not seed', async () => {
    process.env.NODE_ENV = 'development';
    process.env.DEV_SEED_ENABLED = 'true';
    process.env.DATABASE_URL = 'postgresql://user:pass@db.example.com:5432/db';

    await service.onApplicationBootstrap();

    expect(prisma.company.upsert).not.toHaveBeenCalled();
  });

  it('allows an explicitly approved non-local database', async () => {
    process.env.NODE_ENV = 'development';
    process.env.DEV_SEED_ENABLED = 'true';
    process.env.DATABASE_URL = 'postgresql://user:pass@db.example.com:5432/db';
    process.env.DEV_SEED_ALLOW_NON_LOCAL_DATABASE = 'true';

    await service.onApplicationBootstrap();

    expect(prisma.company.upsert).toHaveBeenCalled();
  });
});
