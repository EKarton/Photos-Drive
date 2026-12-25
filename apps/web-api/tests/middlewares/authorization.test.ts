import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { verifyAuthorization } from '../../src/middlewares/authorization';
import { fakeAuthEnv } from '../routes/utils/auth';

describe('verifyAuthorization()', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = {
      ...originalEnv,
      ...fakeAuthEnv,
      ACCESS_TOKEN_ALLOWED_SUBJECT: '1234'
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should return 200, given correct subject', async () => {
    const mockAuthentication = (
      req: Request,
      _res: Response,
      next: NextFunction
    ) => {
      req.decodedAccessToken = { id: '1234' };
      next();
    };

    const app = express();
    app.get(
      '/api/v1/protected-resource',
      mockAuthentication,
      await verifyAuthorization(),
      (_req, res) => {
        res.send('OK');
      }
    );

    const res = await request(app).get('/api/v1/protected-resource');

    expect(res.statusCode).toEqual(200);
    expect(res.text).toEqual('OK');
  });

  it('should return 200 when ACCESS_TOKEN_ALLOWED_SUBJECT is *, given any subject', async () => {
    process.env.ACCESS_TOKEN_ALLOWED_SUBJECT = '*';
    const mockAuthentication = (
      req: Request,
      _res: Response,
      next: NextFunction
    ) => {
      req.decodedAccessToken = { id: '9999' };
      next();
    };

    const app = express();
    app.get(
      '/api/v1/protected-resource',
      mockAuthentication,
      await verifyAuthorization(),
      (_req, res) => {
        res.send('OK');
      }
    );

    const res = await request(app).get('/api/v1/protected-resource');

    expect(res.statusCode).toEqual(200);
    expect(res.text).toEqual('OK');
  });

  it('should fail closed when ACCESS_TOKEN_ALLOWED_SUBJECT is missing', async () => {
    delete process.env.ACCESS_TOKEN_ALLOWED_SUBJECT;

    await expect(verifyAuthorization()).rejects.toThrow();
  });

  it('should return 403, given incorrect subject', async () => {
    const mockAuthentication = (
      req: Request,
      _res: Response,
      next: NextFunction
    ) => {
      req.decodedAccessToken = { id: 'ABC' };
      next();
    };

    const app = express();
    app.get(
      '/api/v1/protected-resource',
      mockAuthentication,
      await verifyAuthorization(),
      (_req, res) => {
        res.send('OK');
      }
    );

    const res = await request(app).get('/api/v1/protected-resource');

    expect(res.statusCode).toEqual(403);
    expect(res.body).toEqual({
      error: 'User ABC is not authorized to view this request'
    });
  });
});
