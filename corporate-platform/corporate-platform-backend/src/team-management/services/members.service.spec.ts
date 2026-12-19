import { ConflictException, NotFoundException } from '@nestjs/common';
import { MembersService } from './members.service';

describe('MembersService.assignRole', () => {
  let prisma: any;
  let rolesService: any;
  let service: MembersService;

  const ADMIN = { id: 'role-admin', name: 'ADMIN' };
  const VIEWER = { id: 'role-viewer', name: 'VIEWER' };

  function buildMember(overrides: Record<string, unknown> = {}) {
    return {
      id: 'member-1',
      companyId: 'company-1',
      roleId: ADMIN.id,
      status: 'ACTIVE',
      role: ADMIN,
      ...overrides,
    };
  }

  beforeEach(() => {
    prisma = {
      teamMember: {
        findFirst: jest.fn(),
        count: jest.fn(),
        update: jest.fn(async ({ data }: any) => ({ ...data, role: VIEWER })),
      },
      role: {
        findFirst: jest.fn(),
      },
      auditLog: { create: jest.fn() },
      $transaction: jest.fn(async (fn: any) =>
        fn({
          teamMember: prisma.teamMember,
          auditLog: prisma.auditLog,
        }),
      ),
    };

    rolesService = {
      syncMemberCount: jest.fn(),
    };

    service = new MembersService(prisma, rolesService);
  });

  it('blocks demoting the last remaining active admin', async () => {
    prisma.teamMember.findFirst.mockResolvedValue(buildMember());
    prisma.role.findFirst.mockResolvedValue(VIEWER);
    prisma.teamMember.count.mockResolvedValue(1);

    await expect(
      service.assignRole('company-1', 'actor-1', 'member-1', VIEWER.id),
    ).rejects.toThrow(ConflictException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('allows demoting an admin when another active admin remains', async () => {
    prisma.teamMember.findFirst.mockResolvedValue(buildMember());
    prisma.role.findFirst.mockResolvedValue(VIEWER);
    prisma.teamMember.count.mockResolvedValue(2);

    await expect(
      service.assignRole('company-1', 'actor-1', 'member-1', VIEWER.id),
    ).resolves.toBeDefined();
  });

  it('does not count an inactive admin as the last remaining one', async () => {
    prisma.teamMember.findFirst.mockResolvedValue(
      buildMember({ status: 'INACTIVE' }),
    );
    prisma.role.findFirst.mockResolvedValue(VIEWER);

    await expect(
      service.assignRole('company-1', 'actor-1', 'member-1', VIEWER.id),
    ).resolves.toBeDefined();
    expect(prisma.teamMember.count).not.toHaveBeenCalled();
  });

  it('allows promoting a member to admin without the last-admin check', async () => {
    prisma.teamMember.findFirst.mockResolvedValue(
      buildMember({ roleId: VIEWER.id, role: VIEWER }),
    );
    prisma.role.findFirst.mockResolvedValue(ADMIN);

    await expect(
      service.assignRole('company-1', 'actor-1', 'member-1', ADMIN.id),
    ).resolves.toBeDefined();
    expect(prisma.teamMember.count).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when the target role does not exist', async () => {
    prisma.teamMember.findFirst.mockResolvedValue(buildMember());
    prisma.role.findFirst.mockResolvedValue(null);

    await expect(
      service.assignRole('company-1', 'actor-1', 'member-1', 'missing-role'),
    ).rejects.toThrow(NotFoundException);
  });
});
