import { BadRequestException } from '@nestjs/common';
import { PostingStatus } from './dto';

/**
 * Valid status transitions for job postings.
 * bookmarked -> applying -> applied -> interview -> offered -> accepted
 *                                                           -> rejected
 *                                   -> rejected (at any active stage)
 * Any active status can also go to 'bookmarked' (reset/save for later)
 */
const TRANSITIONS: Record<PostingStatus, PostingStatus[]> = {
  bookmarked: ['applying'],
  applying: ['applied', 'bookmarked'],
  applied: ['screening' as PostingStatus, 'interview', 'rejected', 'bookmarked'].filter(
    (s): s is PostingStatus => true,
  ),
  interview: ['offered', 'rejected', 'bookmarked'],
  offered: ['accepted', 'rejected'],
  rejected: ['bookmarked'], // allow re-saving rejected postings
  accepted: [], // terminal state
};

// Build the actual transition map using only valid enum values
const VALID_TRANSITIONS: Record<PostingStatus, PostingStatus[]> = {
  bookmarked: ['applying'],
  applying: ['applied', 'bookmarked'],
  applied: ['interview', 'rejected', 'bookmarked'],
  interview: ['offered', 'rejected', 'bookmarked'],
  offered: ['accepted', 'rejected'],
  rejected: ['bookmarked'],
  accepted: [],
};

export function validateTransition(
  currentStatus: PostingStatus,
  newStatus: PostingStatus,
): void {
  const allowed = VALID_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.includes(newStatus)) {
    throw new BadRequestException(
      `Cannot transition from '${currentStatus}' to '${newStatus}'. ` +
        `Allowed transitions: ${allowed?.join(', ') || 'none (terminal state)'}`,
    );
  }
}

export function getAllowedTransitions(status: PostingStatus): PostingStatus[] {
  return VALID_TRANSITIONS[status] || [];
}
