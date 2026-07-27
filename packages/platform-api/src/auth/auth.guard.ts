import { Injectable, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  canActivate(context: ExecutionContext) {
    if (process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_BYPASS === 'true') {
      const request = context.switchToHttp().getRequest();
      request.user = {
        sub: process.env.DEV_USER_SUB || 'dev-user-001',
        email: process.env.DEV_USER_EMAIL || 'dev@localhost',
        cognitoUsername: process.env.DEV_USER_NAME || 'dev-user',
      };
      return true;
    }
    return super.canActivate(context);
  }
}
