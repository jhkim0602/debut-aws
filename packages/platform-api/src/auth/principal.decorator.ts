import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Principal as PrincipalType } from './jwt.strategy';

export const Principal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PrincipalType => {
    const request = ctx.switchToHttp().getRequest();
    return request.user as PrincipalType;
  },
);
