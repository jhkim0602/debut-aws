import type { Server } from 'socket.io';
import type { DatabasePool } from './infrastructure/database.pool.js';
import type { PrincipalVerifierPort } from './ports/principal-verifier.port.js';
import type { UsersStatusPort } from './ports/users-status.port.js';
import { CircuitBreakerRegistry } from './infrastructure/circuit-breaker.js';
import { WorkspaceRepository } from './repositories/workspace.repository.js';
import { MembershipRepository } from './repositories/membership.repository.js';
import { DocumentRepository } from './repositories/document.repository.js';
import { ChatRepository } from './repositories/chat.repository.js';
import { MembershipService } from './services/membership.service.js';
import { DocumentService } from './services/document.service.js';
import { ChatService } from './services/chat.service.js';
import { PresenceStore } from './services/presence.store.js';
import { RevocationSubject } from './services/revocation.subject.js';
import { CollaborationApplication } from './application/collaboration.application.js';
import { CollaborationGateway } from './gateway/collaboration.gateway.js';
import { createHocuspocusServer } from './gateway/hocuspocus.integration.js';
import { HealthController } from './controllers/health.controller.js';
import { MembershipController } from './controllers/membership.controller.js';
import { SecurityAuditService } from './audit/security-audit.service.js';
import { logger } from './infrastructure/logger.js';

export interface WorkspaceCollaborationModuleConfig {
  pool: DatabasePool;
  verifier: PrincipalVerifierPort;
  usersStatus: UsersStatusPort;
}

/**
 * WorkspaceCollaborationModule assembles all components.
 * Zero cross-unit module imports (enforces BR-WC-11).
 */
export class WorkspaceCollaborationModule {
  public readonly gateway: CollaborationGateway;
  public readonly healthController: HealthController;
  public readonly membershipController: MembershipController;
  public readonly presenceStore: PresenceStore;
  public readonly membershipService: MembershipService;
  public readonly documentService: DocumentService;
  public readonly chatService: ChatService;
  public readonly revocationSubject: RevocationSubject;

  private readonly circuitBreakers: CircuitBreakerRegistry;

  constructor(config: WorkspaceCollaborationModuleConfig) {
    // Infrastructure
    this.circuitBreakers = new CircuitBreakerRegistry();
    const dbBreaker = this.circuitBreakers.getOrCreate('database');

    // Repositories
    const workspaceRepo = new WorkspaceRepository(config.pool, dbBreaker);
    const membershipRepo = new MembershipRepository(config.pool, dbBreaker);
    const documentRepo = new DocumentRepository(config.pool, dbBreaker);
    const chatRepo = new ChatRepository(config.pool, dbBreaker);

    // Services
    this.revocationSubject = new RevocationSubject();
    this.presenceStore = new PresenceStore();
    this.membershipService = new MembershipService(membershipRepo, workspaceRepo, this.revocationSubject);
    this.documentService = new DocumentService(documentRepo);
    this.chatService = new ChatService(chatRepo);

    // Application
    const app = new CollaborationApplication(
      this.documentService,
      this.chatService,
      this.membershipService,
      this.presenceStore,
      documentRepo,
    );

    // Gateway
    this.gateway = new CollaborationGateway(
      app,
      config.verifier,
      config.usersStatus,
      this.revocationSubject,
      this.presenceStore,
    );

    // Controllers
    this.healthController = new HealthController(config.pool, this.circuitBreakers, this.presenceStore);
    this.membershipController = new MembershipController(this.membershipService, config.verifier);

    // Start presence cleanup
    this.presenceStore.startCleanup();

    logger.info({ event: 'module_initialized' });
  }

  /**
   * Initialize the Socket.IO gateway on the given server.
   */
  initializeGateway(io: Server): void {
    this.gateway.initialize(io);
    logger.info({ event: 'gateway_initialized', namespace: '/collaboration' });
  }

  /**
   * Graceful shutdown.
   */
  async destroy(): Promise<void> {
    this.presenceStore.stopCleanup();
    this.revocationSubject.complete();
    logger.info({ event: 'module_destroyed' });
  }
}
