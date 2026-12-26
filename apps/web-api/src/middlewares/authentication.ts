import { NextFunction, Request, Response } from 'express';
import { importSPKI, jwtVerify } from 'jose';
import { getAppConfig } from '../app_config';
import {
  ACCESS_TOKEN_ISSUER,
  ALLOWED_ACCESS_TOKEN_AUDIENCES
} from '../utils/accessTokenClaims';
import logger from '../utils/logger';

/** The contents of an access token. */
export type DecodedAccessToken = {
  id: string;
  audience?: string;
  picture?: string;
};

/**
 * Middleware that checks if the access token is valid.
 * @returns an Express middleware.
 */
export async function verifyAuthentication() {
  const publicKey = await importSPKI(
    getAppConfig().accessTokenJwtPublicKey,
    'EdDSA'
  );

  return async (req: Request, res: Response, next: NextFunction) => {
    const accessToken = req.headers.authorization?.split(' ')[1];
    if (!accessToken) {
      logger.debug('No access token');
      return res.status(401).json({ error: 'Missing access token' });
    }

    try {
      // Enforce issuer + audience so non-access JWTs signed with the same key
      // (such as CLI login state or exchange tokens) can never be used here.
      const decodedToken = await jwtVerify(accessToken, publicKey, {
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ALLOWED_ACCESS_TOKEN_AUDIENCES
      });
      const audience = Array.isArray(decodedToken.payload.aud)
        ? decodedToken.payload.aud[0]
        : decodedToken.payload.aud;
      const picture =
        typeof decodedToken.payload.picture === 'string'
          ? decodedToken.payload.picture
          : undefined;
      req.decodedAccessToken = {
        id: decodedToken.payload.sub ?? '',
        audience,
        picture
      };
      next();
    } catch (e) {
      logger.debug(`Error verifying token: ${e}`);

      return res.status(401).json({ error: 'Invalid access token' });
    }
  };
}
