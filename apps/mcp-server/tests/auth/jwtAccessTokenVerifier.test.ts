import { generateKeyPairSync } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { JwtAccessTokenVerifier } from '../../src/auth/jwtAccessTokenVerifier.js';

function createEd25519KeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString()
  };
}

async function signJwt(
  privateKeyPem: string,
  options: {
    sub?: string;
    aud?: string;
    iss?: string;
    expSecondsFromNow?: number;
    nowMs?: number;
  } = {}
): Promise<string> {
  const key = await importPKCS8(privateKeyPem, 'EdDSA');
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const jwt = new SignJWT()
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt(nowSec)
    .setIssuer(options.iss ?? 'Photos-Drive')
    .setAudience(options.aud ?? 'Photos-Drive-Mcp')
    .setExpirationTime(nowSec + (options.expSecondsFromNow ?? 3600));
  if (options.sub !== undefined) {
    jwt.setSubject(options.sub);
  }
  return await jwt.sign(key);
}

describe('JwtAccessTokenVerifier', () => {
  const keys = createEd25519KeyPair();
  const nowMs = 1_700_000_000_000;

  it('verifies a valid Photos-Drive-Mcp EdDSA JWT and returns AuthInfo', async () => {
    const verifier = new JwtAccessTokenVerifier(keys.publicKeyPem, {
      now: () => nowMs
    });
    const token = await signJwt(keys.privateKeyPem, {
      sub: 'google-user-123',
      nowMs
    });

    const authInfo = await verifier.verifyAccessToken(token);
    expect(authInfo).toEqual({
      token,
      clientId: 'photos-drive-mcp',
      scopes: [],
      expiresAt: Math.floor(nowMs / 1000) + 3600,
      extra: { subject: 'google-user-123' }
    });
  });

  it('rejects malformed, wrong-audience, missing-sub, expired, and bad-key tokens', async () => {
    const verifier = new JwtAccessTokenVerifier(keys.publicKeyPem, {
      now: () => nowMs
    });

    await expect(verifier.verifyAccessToken('not-a-jwt')).rejects.toThrow(
      /Invalid or expired/
    );

    const wrongAud = await signJwt(keys.privateKeyPem, {
      sub: 'user1',
      aud: 'Photos-Drive-WebUI',
      nowMs
    });
    await expect(verifier.verifyAccessToken(wrongAud)).rejects.toThrow(
      /Invalid or expired/
    );

    const noSub = await signJwt(keys.privateKeyPem, { nowMs });
    await expect(verifier.verifyAccessToken(noSub)).rejects.toThrow(
      /Invalid or expired/
    );

    const expired = await signJwt(keys.privateKeyPem, {
      sub: 'user1',
      expSecondsFromNow: -10,
      nowMs
    });
    await expect(verifier.verifyAccessToken(expired)).rejects.toThrow(
      /Invalid or expired/
    );

    const badKeyVerifier = new JwtAccessTokenVerifier('not-a-valid-pem', {
      now: () => nowMs
    });
    const valid = await signJwt(keys.privateKeyPem, { sub: 'user1', nowMs });
    await expect(badKeyVerifier.verifyAccessToken(valid)).rejects.toThrow(
      /Invalid or expired/
    );
  });
});
