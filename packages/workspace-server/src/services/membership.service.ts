import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { UUID, WorkspaceRole } from '../domain/types.js';
import type { MembershipGrant, InviteMemberCommand, RemoveMemberCommand } from '../domain/commands.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import type { MembershipRepository, MembershipRow } from '../repositories/membership.repository.js';
import type { WorkspaceRepository } from '../repositories/workspace.repository.js';
import type { RevocationSubject } from './revocation.subject.js';
import { logger } from '../infrastructure/logger.js';

export class MembershipService {
  constructor(
    private readonly membershipRepo: MembershipRepository,
    private readonly workspaceRepo: WorkspaceRepository,
    private readonly revocationSubject: RevocationSubject,
  ) {}

  /**
   * Check membership for a user in a workspace.
   * Returns MembershipGrant if the user has ACTIVE membership.
   */
  async check(userId: UUID, workspaceId: UUID): Promise<MembershipGrant> {
    const workspace = await this.workspaceRepo.findById(workspaceId);
    if (!workspace || workspace.status === 'DELETED') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Workspace not found or deleted',
        retryable: false,
        statusCode: 403,
      });
    }

    const membership = await this.membershipRepo.find(workspaceId, userId);
    if (!membership || membership.status !== 'ACTIVE') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Not an active member of this workspace',
        retryable: false,
        statusCode: 403,
      });
    }

    return {
      workspaceId,
      userId,
      role: membership.role,
      workspaceName: workspace.name,
      workspaceStatus: workspace.status,
    };
  }

  async inviteMember(inviterUserId: UUID, command: InviteMemberCommand): Promise<MembershipRow> {
    // Only OWNER can invite
    const inviterMembership = await this.membershipRepo.find(command.workspaceId, inviterUserId);
    if (!inviterMembership || inviterMembership.role !== 'OWNER') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only workspace owner can invite members',
        retryable: false,
        statusCode: 403,
      });
    }

    // Check workspace capacity
    const workspace = await this.workspaceRepo.findById(command.workspaceId);
    if (!workspace) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Workspace not found',
        retryable: false,
        statusCode: 404,
      });
    }

    const activeCount = await this.membershipRepo.countActive(command.workspaceId);
    if (activeCount >= workspace.max_members) {
      throw new AppError({
        code: ErrorCodes.CONFLICT_WORKSPACE_FULL,
        message: `Workspace has reached its maximum capacity of ${workspace.max_members} members`,
        retryable: false,
        statusCode: 409,
      });
    }

    // Generate invite token
    const inviteToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const row = await this.membershipRepo.upsertInvite({
      workspaceId: command.workspaceId,
      userId: command.invitedBy, // invitee user ID
      role: command.role,
      invitedBy: inviterUserId,
      inviteToken,
      expiresAt,
    });

    logger.info({
      event: 'member_invited',
      workspaceId: command.workspaceId,
      inviteeId: command.invitedBy,
      role: command.role,
    });

    return row;
  }

  async acceptInvite(userId: UUID, token: string): Promise<MembershipGrant> {
    const membership = await this.membershipRepo.findByInviteToken(token);
    if (!membership) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Invalid or expired invite token',
        retryable: false,
        statusCode: 404,
      });
    }

    // Verify the invite belongs to this user
    if (membership.user_id !== userId) {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Invite does not belong to this user',
        retryable: false,
        statusCode: 403,
      });
    }

    // Check expiration
    if (membership.invite_expires_at && membership.invite_expires_at < new Date()) {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Invite has expired',
        retryable: false,
        statusCode: 403,
      });
    }

    const activated = await this.membershipRepo.activateInvite({
      workspaceId: membership.workspace_id,
      userId,
    });

    if (!activated) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Could not activate invite',
        retryable: true,
        statusCode: 500,
      });
    }

    const workspace = await this.workspaceRepo.findById(membership.workspace_id);

    return {
      workspaceId: membership.workspace_id,
      userId,
      role: membership.role,
      workspaceName: workspace?.name ?? '',
      workspaceStatus: workspace?.status ?? 'ACTIVE',
    };
  }

  async removeMember(removerId: UUID, command: RemoveMemberCommand): Promise<void> {
    // Cannot remove yourself if you are the sole OWNER
    if (command.userId === removerId) {
      const membership = await this.membershipRepo.find(command.workspaceId, removerId);
      if (membership?.role === 'OWNER') {
        throw new AppError({
          code: ErrorCodes.CONFLICT_WORKSPACE_NO_OWNER,
          message: 'Cannot remove the sole owner. Transfer ownership first.',
          retryable: false,
          statusCode: 409,
        });
      }
    }

    // Only OWNER can remove other members
    const removerMembership = await this.membershipRepo.find(command.workspaceId, removerId);
    if (!removerMembership || removerMembership.role !== 'OWNER') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only workspace owner can remove members',
        retryable: false,
        statusCode: 403,
      });
    }

    const removed = await this.membershipRepo.remove(command.workspaceId, command.userId, {
      reason: command.reason,
    });

    if (!removed) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Member not found or already removed',
        retryable: false,
        statusCode: 404,
      });
    }

    // Emit revocation event for real-time disconnect
    this.revocationSubject.emit({
      workspaceId: command.workspaceId,
      userId: command.userId,
      reason: command.reason ?? 'Removed by owner',
    });

    logger.info({
      event: 'member_removed',
      workspaceId: command.workspaceId,
      removedUserId: command.userId,
      reason: command.reason,
    });
  }

  async transferOwnership(
    currentOwnerId: UUID,
    workspaceId: UUID,
    newOwnerId: UUID,
  ): Promise<void> {
    // Verify current owner
    const currentMembership = await this.membershipRepo.find(workspaceId, currentOwnerId);
    if (!currentMembership || currentMembership.role !== 'OWNER') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only the current owner can transfer ownership',
        retryable: false,
        statusCode: 403,
      });
    }

    // Verify new owner is an active member
    const newOwnerMembership = await this.membershipRepo.find(workspaceId, newOwnerId);
    if (!newOwnerMembership || newOwnerMembership.status !== 'ACTIVE') {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'New owner must be an active member',
        retryable: false,
        statusCode: 404,
      });
    }

    // Atomically transfer: demote current owner, promote new owner
    await this.membershipRepo.updateRole(workspaceId, newOwnerId, 'OWNER');
    await this.membershipRepo.updateRole(workspaceId, currentOwnerId, 'EDITOR');

    logger.info({
      event: 'ownership_transferred',
      workspaceId,
      previousOwner: currentOwnerId,
      newOwner: newOwnerId,
    });
  }
}
