import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { importSPKI, jwtVerify, type CryptoKey } from 'jose';
import type { Clock } from './clock.js';

const ACCESS_TOKEN_ISSUER = 'Photos-Drive';
const MCP_ACCESS_TOKEN_AUDIENCE = 'Photos-Drive-Mcp';

/**
 * Stateless EdDSA JWT verifier for hosted Streamable HTTP MCP mode.
 *
 * Uses only the non-secret Ed25519 SPKI public key matching `apps/web-api`
 * (`ACCESS_TOKEN_JWT_PUBLIC_KEY`) to verify Bearer tokens locally with zero
 * secrets and zero state.
 */
export class JwtAccessTokenVerifier implements OAuthTokenVerifier {
  private readonly jwtPublicKeyPem: string;
  private readonly clock: Clock;
  private verificationKeyPromise: Promise<CryptoKey> | null = null;

  constructor(jwtPublicKeyPem: string, clock: Clock) {
    this.jwtPublicKeyPem = jwtPublicKeyPem;
    this.clock = clock;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const key = await this.getVerificationKey();
      const { payload } = await jwtVerify(token, key, {
        algorithms: ['EdDSA'],
        issuer: ACCESS_TOKEN_ISSUER,
        audience: MCP_ACCESS_TOKEN_AUDIENCE,
        currentDate: new Date(this.clock.now())
      });

      if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
        throw new Error('Missing subject claim');
      }

      return {
        token,
        clientId: 'photos-drive-mcp',
        scopes: [],
        expiresAt: payload.exp,
        extra: { subject: payload.sub }
      };
    } catch {
      throw new InvalidTokenError('Invalid or expired access token.');
    }
  }

  private getVerificationKey(): Promise<CryptoKey> {
    if (!this.verificationKeyPromise) {
      this.verificationKeyPromise = importSPKI(
        this.jwtPublicKeyPem,
        'EdDSA'
      ).catch((error) => {
        this.verificationKeyPromise = null;
        throw error;
      });
    }
    return this.verificationKeyPromise;
  }
}
