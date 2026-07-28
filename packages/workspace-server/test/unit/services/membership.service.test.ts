import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MembershipService } from '../../../src/services/membership.service.js';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';
import type { UUID } from '../../../src/domain/types.js';
import type { MembershipRow } from '../../../src/repositories/membership.repository.js';
import type { WorkspaceRow } from '../../../src/repositories/workspace.repository.js';

const asUUID = (v: string) => v as unknown as UUID;

const OWNER_ID = asUUID('owner-111');
const USER_ID = asUUID('user-222');
const WORKSPACE_ID = asUUID('ws-333');

function makeMembershipRow(overrides: Partial<MembershipRow> = {}): MembershipRow {
  return {
    workspace_id: WORKSPACE_ID,
    user_id: USER_ID,
    role: 'EDITOR',
    status: 'ACTIVE',
    invited_by: null,
    invite_token: null,
    invite_expires_at: null,
    joined_at: new Date(),
    removed_at: null,
    revocation_reason: null,
    created_at: new Date(),
    updated_at: null,
    ...overrides,
  };
}

function makeWorkspaceRow(overrides: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
    id: WORKSPACE_ID,
    owner_id: OWNER_ID,
    name: 'Test Workspace',
    description: null,
    status: 'ACTIVE',
    max_members: 10,
    settings: {},
    created_at: new Date(),
    updated_at: null,
    archived_at: null,
    deleted_at: null,
    ...overrides,
  };
}

describe('MembershipService', () => {
  let membershipRepo: {
    find: ReturnType<typeof vi.fn>;
    findByInviteToken: ReturnType<typeof vi.fn>;
    countActive: ReturnType<typeof vi.fn>;
    upsertInvite: ReturnType<typeof vi.fn>;
    activateInvite: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    updateRole: ReturnType<typeof vi.fn>;
  };
  let workspaceRepo: {
    findById: ReturnType<typeof vi.fn>;
  };
  let revocationSubject: {
    emit: ReturnType<typeof vi.fn>;
  };
  let service: MembershipService;

  beforeEach(() => {
    membershipRepo = {
      find: vi.fn(),
      findByInviteToken: vi.fn(),
      countActive: vi.fn(),
      upsertInvite: vi.fn(),
      activateInvite: vi.fn(),
      remove: vi.fn(),
      updateRole: vi.fn(),
    };
    workspaceRepo = {
      findById: vi.fn(),
    };
    revocationSubject = {
      emit: vi.fn(),
    };
    service = new MembershipService(
      membershipRepo as any,
      workspaceRepo as any,
      revocationSubject as any,
    );
  });

  describe('check()', () => {
    it('returns grant for active membership', async () => {
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow());
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ role: 'EDITOR' }));

      const grant = await service.check(USER_ID, WORKSPACE_ID);

      expect(grant).toEqual({
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        role: 'EDITOR',
        workspaceName: 'Test Workspace',
        workspaceStatus: 'ACTIVE',
      });
    });

    it('rejects for INVITED membership status', async () => {
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow());
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ status: 'INVITED' }));

      await expect(service.check(USER_ID, WORKSPACE_ID)).rejects.toThrow(AppError);
      await expect(service.check(USER_ID, WORKSPACE_ID)).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
      });
    });

    it('rejects for REMOVED membership status', async () => {
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow());
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ status: 'REMOVED' }));

      await expect(service.check(USER_ID, WORKSPACE_ID)).rejects.toThrow(AppError);
    });

    it('rejects for nonexistent membership', async () => {
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow());
      membershipRepo.find.mockResolvedValue(null);

      await expect(service.check(USER_ID, WORKSPACE_ID)).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Not an active member of this workspace',
      });
    });

    it('rejects for deleted workspace', async () => {
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow({ status: 'DELETED' }));

      await expect(service.check(USER_ID, WORKSPACE_ID)).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Workspace not found or deleted',
      });
    });

    it('rejects when workspace not found', async () => {
      workspaceRepo.findById.mockResolvedValue(null);

      await expect(service.check(USER_ID, WORKSPACE_ID)).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
      });
    });
  });

  describe('inviteMember()', () => {
    it('enforces OWNER-only permission', async () => {
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: OWNER_ID, role: 'EDITOR' }));

      await expect(
        service.inviteMember(OWNER_ID, {
          workspaceId: WORKSPACE_ID,
          inviteeEmail: 'new@test.com',
          role: 'EDITOR',
          invitedBy: USER_ID,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only workspace owner can invite members',
      });
    });

    it('rejects when at capacity', async () => {
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER' }));
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow({ max_members: 5 }));
      membershipRepo.countActive.mockResolvedValue(5);

      await expect(
        service.inviteMember(OWNER_ID, {
          workspaceId: WORKSPACE_ID,
          inviteeEmail: 'new@test.com',
          role: 'EDITOR',
          invitedBy: USER_ID,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.CONFLICT_WORKSPACE_FULL,
      });
    });

    it('creates invite when owner and capacity available', async () => {
      const inviteRow = makeMembershipRow({ status: 'INVITED', invite_token: 'abc' });
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER' }));
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow({ max_members: 10 }));
      membershipRepo.countActive.mockResolvedValue(3);
      membershipRepo.upsertInvite.mockResolvedValue(inviteRow);

      const result = await service.inviteMember(OWNER_ID, {
        workspaceId: WORKSPACE_ID,
        inviteeEmail: 'new@test.com',
        role: 'EDITOR',
        invitedBy: USER_ID,
      });

      expect(result).toEqual(inviteRow);
      expect(membershipRepo.upsertInvite).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: WORKSPACE_ID,
          role: 'EDITOR',
        }),
      );
    });
  });

  describe('acceptInvite()', () => {
    it('activates with valid token', async () => {
      const membership = makeMembershipRow({
        user_id: USER_ID,
        status: 'INVITED',
        invite_token: 'valid-token',
        invite_expires_at: new Date(Date.now() + 86400000),
      });
      membershipRepo.findByInviteToken.mockResolvedValue(membership);
      membershipRepo.activateInvite.mockResolvedValue(makeMembershipRow({ status: 'ACTIVE' }));
      workspaceRepo.findById.mockResolvedValue(makeWorkspaceRow());

      const grant = await service.acceptInvite(USER_ID, 'valid-token');

      expect(grant.role).toBe('EDITOR');
      expect(grant.workspaceId).toBe(WORKSPACE_ID);
      expect(membershipRepo.activateInvite).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
      });
    });

    it('rejects expired token', async () => {
      const membership = makeMembershipRow({
        user_id: USER_ID,
        status: 'INVITED',
        invite_token: 'expired-token',
        invite_expires_at: new Date(Date.now() - 86400000),
      });
      membershipRepo.findByInviteToken.mockResolvedValue(membership);

      await expect(service.acceptInvite(USER_ID, 'expired-token')).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Invite has expired',
      });
    });

    it('rejects wrong user', async () => {
      const otherUserId = asUUID('other-user-999');
      const membership = makeMembershipRow({
        user_id: otherUserId,
        status: 'INVITED',
        invite_token: 'token-for-other',
        invite_expires_at: new Date(Date.now() + 86400000),
      });
      membershipRepo.findByInviteToken.mockResolvedValue(membership);

      await expect(service.acceptInvite(USER_ID, 'token-for-other')).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Invite does not belong to this user',
      });
    });

    it('rejects invalid token (not found)', async () => {
      membershipRepo.findByInviteToken.mockResolvedValue(null);

      await expect(service.acceptInvite(USER_ID, 'invalid')).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
      });
    });
  });

  describe('removeMember()', () => {
    it('prevents owner self-removal', async () => {
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER' }));

      await expect(
        service.removeMember(OWNER_ID, {
          workspaceId: WORKSPACE_ID,
          userId: OWNER_ID,
          removedBy: OWNER_ID,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.CONFLICT_WORKSPACE_NO_OWNER,
        message: 'Cannot remove the sole owner. Transfer ownership first.',
      });
    });

    it('only allows OWNER to remove members', async () => {
      // Editor trying to remove someone
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: USER_ID, role: 'EDITOR' }));

      await expect(
        service.removeMember(USER_ID, {
          workspaceId: WORKSPACE_ID,
          userId: asUUID('target-user'),
          removedBy: USER_ID,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only workspace owner can remove members',
      });
    });

    it('emits revocation event on successful removal', async () => {
      // First call for self-check (target is not the remover), second for permission check
      membershipRepo.find
        .mockResolvedValueOnce(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER' }))
        .mockResolvedValueOnce(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER' }));
      membershipRepo.remove.mockResolvedValue(makeMembershipRow({ status: 'REMOVED' }));

      await service.removeMember(OWNER_ID, {
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        removedBy: OWNER_ID,
        reason: 'Policy violation',
      });

      expect(revocationSubject.emit).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        reason: 'Policy violation',
      });
    });

    it('throws when target member not found', async () => {
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER' }));
      membershipRepo.remove.mockResolvedValue(null);

      await expect(
        service.removeMember(OWNER_ID, {
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          removedBy: OWNER_ID,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
      });
    });
  });

  describe('transferOwnership()', () => {
    it('transfers ownership atomically (demotes current, promotes new)', async () => {
      membershipRepo.find
        .mockResolvedValueOnce(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER', status: 'ACTIVE' }))
        .mockResolvedValueOnce(makeMembershipRow({ user_id: USER_ID, role: 'EDITOR', status: 'ACTIVE' }));
      membershipRepo.updateRole.mockResolvedValue(makeMembershipRow());

      await service.transferOwnership(OWNER_ID, WORKSPACE_ID, USER_ID);

      expect(membershipRepo.updateRole).toHaveBeenCalledWith(WORKSPACE_ID, USER_ID, 'OWNER');
      expect(membershipRepo.updateRole).toHaveBeenCalledWith(WORKSPACE_ID, OWNER_ID, 'EDITOR');
      expect(membershipRepo.updateRole).toHaveBeenCalledTimes(2);
    });

    it('rejects when current user is not owner', async () => {
      membershipRepo.find.mockResolvedValue(makeMembershipRow({ user_id: USER_ID, role: 'EDITOR' }));

      await expect(
        service.transferOwnership(USER_ID, WORKSPACE_ID, OWNER_ID),
      ).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only the current owner can transfer ownership',
      });
    });

    it('rejects when new owner is not active member', async () => {
      membershipRepo.find
        .mockResolvedValueOnce(makeMembershipRow({ user_id: OWNER_ID, role: 'OWNER', status: 'ACTIVE' }))
        .mockResolvedValueOnce(makeMembershipRow({ user_id: USER_ID, role: 'EDITOR', status: 'INVITED' }));

      await expect(
        service.transferOwnership(OWNER_ID, WORKSPACE_ID, USER_ID),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'New owner must be an active member',
      });
    });
  });
});
