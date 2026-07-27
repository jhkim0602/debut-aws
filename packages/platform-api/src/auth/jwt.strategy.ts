import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { passportJwtSecret } from 'jwks-rsa';

export interface Principal {
  sub: string;
  email: string;
  cognitoUsername: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService) {
    const userPoolId = config.getOrThrow<string>('COGNITO_USER_POOL_ID');
    const region = config.getOrThrow<string>('COGNITO_REGION');
    const clientId = config.getOrThrow<string>('COGNITO_CLIENT_ID');
    const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      issuer,
      algorithms: ['RS256'],
      secretOrKeyProvider: passportJwtSecret({
        cache: true,
        rateLimit: true,
        jwksRequestsPerMinute: 10,
        jwksUri: `${issuer}/.well-known/jwks.json`,
      }),
      audience: clientId,
    });
  }

  validate(payload: Record<string, unknown>): Principal {
    return {
      sub: payload.sub as string,
      email: payload.email as string,
      cognitoUsername: (payload['cognito:username'] as string) ?? (payload.sub as string),
    };
  }
}
