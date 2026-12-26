import { importPKCS8, SignJWT } from 'jose';
import {
  ACCESS_TOKEN_ISSUER,
  WEB_UI_ACCESS_TOKEN_AUDIENCE
} from '../../../src/utils/accessTokenClaims';

export const fakePublicKey =
  '-----BEGIN PUBLIC KEY-----MCowBQYDK2VwAyEADPItlNZv8oKHe/TVm4b04lfw1tvY8dde52zmWzk8hg4=-----END PUBLIC KEY-----%';

export const fakePrivateKey =
  '-----BEGIN PRIVATE KEY-----MC4CAQAwBQYDK2VwBCIEIG2LxwXdQJFmm2E3jNdvVoDzFp1EUisEuzteaAd3Wpw7-----END PRIVATE KEY-----%';

/** The fake required environment variables needed to generate an auth. */
export const fakeAuthEnv = {
  ACCESS_TOKEN_JWT_PUBLIC_KEY: fakePublicKey,
  ACCESS_TOKEN_JWT_PRIVATE_KEY: fakePrivateKey,
  ACCESS_TOKEN_ALLOWED_SUBJECT: '*',
  GOOGLE_CLIENT_ID: 'fake-client-id',
  GOOGLE_CLIENT_SECRET: 'fake-client-secret',
  OAUTH_GOOGLE_CALLBACK_URI:
    'https://api.example.com/auth/v1/oauth/google/callback',
  VAULT_FILE_PATH: '/tmp/vault.json',
  CORS_FRONTEND_ENDPOINT: 'http://localhost:4200'
};

/**
 * Generates a fake test token.
 *
 * @param privateKey a private key, with {@code fakePrivateKey} set as its default
 * @param audience the audience of the token, defaulting to the Web UI
 * @param issuer the issuer of the token, defaulting to the Web API
 * @returns a fake test token, in a promise.
 */
export async function generateTestToken(
  privateKey: string = fakePrivateKey,
  audience: string = WEB_UI_ACCESS_TOKEN_AUDIENCE,
  issuer: string = ACCESS_TOKEN_ISSUER
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');

  const tokenExpiryTime = new Date(Date.now() + 360000);
  return await new SignJWT({ id: '1' })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime(tokenExpiryTime)
    .sign(secretKey);
}
