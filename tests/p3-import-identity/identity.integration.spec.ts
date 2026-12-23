import 'reflect-metadata';
import bcrypt from 'bcryptjs';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import type { Pool } from 'pg';
import request from 'supertest';
import { runSeedIdentity } from '../../scripts/seed-identity.js';
import {
  createIdentityTestPool,
  loadTestEnv,
  startIdentityApp,
  uniqueId,
  type StartedHttpApp,
} from './test-helpers.js';

describe('Identity Service Integration (P3-01: AC-1, AC-2, AC-3)', () => {
  let pool: Pool;
  let identity: StartedHttpApp;
  const createdClientIds: string[] = [];

  beforeAll(async () => {
    loadTestEnv();
    pool = createIdentityTestPool();
    identity = await startIdentityApp();
  });

  afterAll(async () => {
    if (createdClientIds.length > 0) {
      await pool.query('DELETE FROM identity.oauth_clients WHERE client_id = ANY($1::text[])', [
        createdClientIds,
      ]);
    }
    await identity.app.close();
    await pool.end();
  });

  it('AC-1: issues RS256 JWT via form-urlencoded and HTTP Basic Auth verifiable against /.well-known/jwks.json', async () => {
    const jwksRes = await request(identity.app.getHttpServer()).get('/.well-known/jwks.json');
    expect(jwksRes.status).toBe(200);
    expect(Array.isArray(jwksRes.body.keys)).toBe(true);
    expect(jwksRes.body.keys).toHaveLength(1);
    expect(jwksRes.body.keys[0]).toMatchObject({
      kty: 'RSA',
      alg: 'RS256',
      use: 'sig',
      kid: 'bankrec-key-1',
    });

    // 1. Form-urlencoded credentials
    const formRes = await request(identity.app.getHttpServer())
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'client_credentials',
        client_id: 'demo-client',
        client_secret: 'demo-secret-change-me',
        scope: 'imports:write',
      });

    expect(formRes.status).toBe(200);
    expect(formRes.headers['cache-control']).toContain('no-store');
    expect(formRes.body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 300,
      scope: 'imports:write',
    });

    const token = formRes.body.access_token as string;
    const protectedHeader = decodeProtectedHeader(token);
    expect(protectedHeader.alg).toBe('RS256');
    expect(protectedHeader.kid).toBe('bankrec-key-1');

    const jwks = createRemoteJWKSet(new URL(`${identity.baseUrl}/.well-known/jwks.json`));
    const verified = await jwtVerify(token, jwks, {
      algorithms: ['RS256'],
      issuer: 'bankrec-identity',
      audience: 'bankrec-api',
    });
    expect(verified.payload['client_id']).toBe('demo-client');
    expect(verified.payload['scope']).toBe('imports:write');
    expect(verified.payload.sub).toBe('demo-client');
    expect(typeof verified.payload.jti).toBe('string');

    // 2. HTTP Basic Auth credentials (defaulting to all allowed scopes)
    const basicHeader = `Basic ${Buffer.from('demo-client:demo-secret-change-me').toString('base64')}`;
    const basicRes = await request(identity.app.getHttpServer())
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({ grant_type: 'client_credentials' });

    expect(basicRes.status).toBe(200);
    expect(basicRes.body.scope).toBe('imports:write imports:read');
    const basicVerified = await jwtVerify(basicRes.body.access_token as string, jwks, {
      algorithms: ['RS256'],
      issuer: 'bankrec-identity',
      audience: 'bankrec-api',
    });
    expect(basicVerified.payload['client_id']).toBe('demo-client');

    // Health readiness check is green
    const readyRes = await request(identity.app.getHttpServer()).get('/health/ready');
    expect(readyRes.status).toBe(200);
  });

  it('AC-2: rejects invalid/missing/inactive credentials with 401 and bad grant_type/scope with 400 (problem+json)', async () => {
    const inactiveId = uniqueId('inactive-client');
    createdClientIds.push(inactiveId);
    const hash = await bcrypt.hash('secret-123', 4);
    await pool.query(
      `INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes, active)
       VALUES ($1, $2, $3::text[], false)`,
      [inactiveId, hash, ['imports:read']],
    );

    const server = identity.app.getHttpServer();

    // Wrong secret -> 401
    const wrongSecret = await request(server).post('/oauth/token').type('form').send({
      grant_type: 'client_credentials',
      client_id: 'demo-client',
      client_secret: 'wrong-secret',
    });
    expect(wrongSecret.status).toBe(401);
    expect(wrongSecret.headers['content-type']).toContain('application/problem+json');

    // Unknown client -> 401
    const unknownClient = await request(server).post('/oauth/token').type('form').send({
      grant_type: 'client_credentials',
      client_id: 'does-not-exist',
      client_secret: 'any-secret',
    });
    expect(unknownClient.status).toBe(401);
    expect(unknownClient.headers['content-type']).toContain('application/problem+json');

    // Inactive client -> 401
    const inactiveRes = await request(server).post('/oauth/token').type('form').send({
      grant_type: 'client_credentials',
      client_id: inactiveId,
      client_secret: 'secret-123',
    });
    expect(inactiveRes.status).toBe(401);

    // Missing credentials -> 401
    const missingCreds = await request(server)
      .post('/oauth/token')
      .type('form')
      .send({ grant_type: 'client_credentials' });
    expect(missingCreds.status).toBe(401);

    // Malformed Basic auth header -> 401 even if body credentials are present (R-2 regression)
    const malformedBasic = await request(server)
      .post('/oauth/token')
      .set('Authorization', 'Basic not-valid-base64-no-colon')
      .type('form')
      .send({
        grant_type: 'client_credentials',
        client_id: 'demo-client',
        client_secret: 'demo-secret-change-me',
      });
    expect(malformedBasic.status).toBe(401);
    expect(malformedBasic.headers['content-type']).toContain('application/problem+json');

    // Unsupported grant_type -> 400
    const badGrant = await request(server).post('/oauth/token').type('form').send({
      grant_type: 'password',
      client_id: 'demo-client',
      client_secret: 'demo-secret-change-me',
    });
    expect(badGrant.status).toBe(400);
    expect(badGrant.headers['content-type']).toContain('application/problem+json');

    // Unauthorized scope -> 400
    const badScope = await request(server).post('/oauth/token').type('form').send({
      grant_type: 'client_credentials',
      client_id: 'demo-client',
      client_secret: 'demo-secret-change-me',
      scope: 'imports:write admin:super',
    });
    expect(badScope.status).toBe(400);
    expect(badScope.headers['content-type']).toContain('application/problem+json');
  });

  it('AC-3: idempotently seeds a bcrypt-hashed OAuth client via runSeedIdentity and authenticates it', async () => {
    const seededId = uniqueId('seeded-client');
    createdClientIds.push(seededId);

    const seedCfg = {
      POSTGRES_HOST: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
      POSTGRES_PORT: Number(process.env['POSTGRES_PORT'] ?? '5432'),
      POSTGRES_DB: process.env['POSTGRES_DB'] ?? 'bankrec',
      IDENTITY_DB_USER: process.env['IDENTITY_DB_USER'] ?? 'identity_svc',
      IDENTITY_DB_PASSWORD: process.env['IDENTITY_DB_PASSWORD'] ?? 'local_dev_identity_password',
      DEMO_CLIENT_ID: seededId,
      DEMO_CLIENT_SECRET: 'seeded-secret-xyz',
      DEMO_CLIENT_SCOPES: 'imports:write imports:read',
      BCRYPT_COST: 4,
    };

    await runSeedIdentity(seedCfg);
    await runSeedIdentity(seedCfg);

    const rows = await pool.query<{
      client_id: string;
      client_secret_hash: string;
      scopes: string[];
      active: boolean;
    }>(
      'SELECT client_id, client_secret_hash, scopes, active FROM identity.oauth_clients WHERE client_id = $1',
      [seededId],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]?.active).toBe(true);
    expect(rows.rows[0]?.client_secret_hash).toMatch(/^\$2[aby]\$/);
    expect(rows.rows[0]?.scopes).toEqual(['imports:write', 'imports:read']);

    const tokenRes = await request(identity.app.getHttpServer())
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'client_credentials',
        client_id: seededId,
        client_secret: 'seeded-secret-xyz',
      });
    expect(tokenRes.status).toBe(200);
  });
});
