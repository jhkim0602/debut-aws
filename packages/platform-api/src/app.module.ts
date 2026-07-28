import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CorrelationIdMiddleware } from './common/correlation-id.middleware';
import { DrizzleModule } from './common/drizzle.provider';
import { AuthModule } from './auth/auth.module';
import { IdentityModule } from './identity/identity.module';
import { ProfileModule } from './profile/profile.module';
import { ResumeModule } from './resume/resume.module';
import { CoverLetterModule } from './cover-letter/cover-letter.module';
import { PortfolioModule } from './portfolio/portfolio.module';
import { JobApplicationModule } from './job-application/job-application.module';
import { CommunityModule } from './community/community.module';
import { NotificationModule } from './notification/notification.module';
import { AiJobModule } from './ai-job/ai-job.module';
import { InterviewModule } from './interview/interview.module';
import { ContentCatalogModule } from './content-catalog/content-catalog.module';
import { WorkspaceModule } from './workspace/workspace.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),
    DrizzleModule,
    AuthModule,
    IdentityModule,
    ProfileModule,
    ResumeModule,
    CoverLetterModule,
    PortfolioModule,
    JobApplicationModule,
    CommunityModule,
    NotificationModule,
    AiJobModule,
    InterviewModule,
    ContentCatalogModule,
    WorkspaceModule,
    HealthModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*');
  }
}
