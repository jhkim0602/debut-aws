import { BadRequestException } from '@nestjs/common';
import { validateTransition, getAllowedTransitions } from './status-machine';

describe('Status Machine', () => {
  describe('validateTransition', () => {
    // Valid transitions
    it('should allow bookmarked -> applying', () => {
      expect(() => validateTransition('bookmarked', 'applying')).not.toThrow();
    });

    it('should allow applying -> applied', () => {
      expect(() => validateTransition('applying', 'applied')).not.toThrow();
    });

    it('should allow applying -> bookmarked (reset)', () => {
      expect(() => validateTransition('applying', 'bookmarked')).not.toThrow();
    });

    it('should allow applied -> interview', () => {
      expect(() => validateTransition('applied', 'interview')).not.toThrow();
    });

    it('should allow applied -> rejected', () => {
      expect(() => validateTransition('applied', 'rejected')).not.toThrow();
    });

    it('should allow applied -> bookmarked (reset)', () => {
      expect(() => validateTransition('applied', 'bookmarked')).not.toThrow();
    });

    it('should allow interview -> offered', () => {
      expect(() => validateTransition('interview', 'offered')).not.toThrow();
    });

    it('should allow interview -> rejected', () => {
      expect(() => validateTransition('interview', 'rejected')).not.toThrow();
    });

    it('should allow offered -> accepted', () => {
      expect(() => validateTransition('offered', 'accepted')).not.toThrow();
    });

    it('should allow offered -> rejected', () => {
      expect(() => validateTransition('offered', 'rejected')).not.toThrow();
    });

    it('should allow rejected -> bookmarked (re-save)', () => {
      expect(() => validateTransition('rejected', 'bookmarked')).not.toThrow();
    });

    // Invalid transitions
    it('should reject bookmarked -> interview (skip steps)', () => {
      expect(() => validateTransition('bookmarked', 'interview')).toThrow(BadRequestException);
    });

    it('should reject bookmarked -> accepted (skip steps)', () => {
      expect(() => validateTransition('bookmarked', 'accepted')).toThrow(BadRequestException);
    });

    it('should reject accepted -> anything (terminal state)', () => {
      expect(() => validateTransition('accepted', 'bookmarked')).toThrow(BadRequestException);
      expect(() => validateTransition('accepted', 'applying')).toThrow(BadRequestException);
      expect(() => validateTransition('accepted', 'interview')).toThrow(BadRequestException);
    });

    it('should reject applied -> offered (must go through interview)', () => {
      expect(() => validateTransition('applied', 'offered')).toThrow(BadRequestException);
    });

    it('should reject interview -> applied (backward)', () => {
      expect(() => validateTransition('interview', 'applied')).toThrow(BadRequestException);
    });

    it('should include allowed transitions in error message', () => {
      try {
        validateTransition('bookmarked', 'accepted');
        fail('Should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).message).toContain('applying');
      }
    });
  });

  describe('getAllowedTransitions', () => {
    it('should return [applying] for bookmarked', () => {
      expect(getAllowedTransitions('bookmarked')).toEqual(['applying']);
    });

    it('should return [applied, bookmarked] for applying', () => {
      expect(getAllowedTransitions('applying')).toEqual(['applied', 'bookmarked']);
    });

    it('should return [interview, rejected, bookmarked] for applied', () => {
      expect(getAllowedTransitions('applied')).toEqual(['interview', 'rejected', 'bookmarked']);
    });

    it('should return [offered, rejected, bookmarked] for interview', () => {
      expect(getAllowedTransitions('interview')).toEqual(['offered', 'rejected', 'bookmarked']);
    });

    it('should return [accepted, rejected] for offered', () => {
      expect(getAllowedTransitions('offered')).toEqual(['accepted', 'rejected']);
    });

    it('should return [] for accepted (terminal)', () => {
      expect(getAllowedTransitions('accepted')).toEqual([]);
    });

    it('should return [bookmarked] for rejected', () => {
      expect(getAllowedTransitions('rejected')).toEqual(['bookmarked']);
    });
  });
});
