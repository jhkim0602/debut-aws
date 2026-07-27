import { onAuthenticatePayload } from '@hocuspocus/server';
import jwt, { JwtHeader, SigningKeyCallback } from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';

export interface Principal {
  sub: string;
  email: string;
  cognitoUsername: string;
}

const COGNITO_USER_POOL_ID = process.env.COGNITO_USER_POOL_ID!;
const COGNITO_REGION = process.env.COGNITO_REGION || 'ap-northeast-2';
const COGNITO_CLIENT_ID = process.env.COGNITO_CLIENT_ID!;

const issuer = `https://cognito-idp.${COGNITO_REGION}.amazonaws.com/${COGNITO_USER_POOL_ID}`;

const jwksClient = jwksRsa({
  cache: true,
  rateLimit: true,
  jwksRequestsPerMinute: 10,
  jwksUri: `${issuer}/.well-known/jwks.json`,
});

function getSigningKey(header: JwtHeader, callback: SigningKeyCallback): void {
  jwksClient.getSigningKey(header.kid, (err, key) => {
    if (err) {
      callback(err);
      return;
    }
    const signingKey = key?.getPublicKey();
    callback(null, signingKey);
  });
}

function verifyToken(token: string): Promise<Principal> {
  return new Promise((resolve, reject) => {
    jwt.verify(
      token,
      getSigningKey,
      {
        issuer,
        audience: COGNITO_CLIENT_ID,
        algorithms: ['RS256'],
      },
      (err, decoded) => {
        if (err) {
          reject(err);
          return;
        }
        const payload = decoded as Record<string, unknown>;
        resolve({
          sub: payload.sub as string,
          email: payload.email as string,
          cognitoUsername:
            (payload['cognito:username'] as string) ?? (payload.sub as string),
        });
      },
    );
  });
}

export async function onAuthenticate(data: onAuthenticatePayload): Promise<Principal> {
  const token = data.token;
  if (!token) {
    throw new Error('Authentication token required');
  }

  const principal = await verifyToken(token);
  return principal;
}
