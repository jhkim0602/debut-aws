import { Subject, Observable } from 'rxjs';
import { filter } from 'rxjs/operators';
import type { UUID } from '../domain/types.js';

export interface RevocationEvent {
  workspaceId: UUID;
  userId: UUID;
  reason: string;
}

export class RevocationSubject {
  private readonly subject = new Subject<RevocationEvent>();

  emit(event: RevocationEvent): void {
    this.subject.next(event);
  }

  /**
   * Observe revocation events for a specific user in a specific workspace.
   */
  observe(userId: UUID, workspaceId: UUID): Observable<RevocationEvent> {
    return this.subject.pipe(
      filter((event) => event.userId === userId && event.workspaceId === workspaceId),
    );
  }

  /**
   * Observe all revocation events for a workspace.
   */
  observeWorkspace(workspaceId: UUID): Observable<RevocationEvent> {
    return this.subject.pipe(filter((event) => event.workspaceId === workspaceId));
  }

  complete(): void {
    this.subject.complete();
  }
}
