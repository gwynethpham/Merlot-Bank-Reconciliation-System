import { createPrivateKey, createPublicKey, randomUUID, type KeyObject } from 'node:crypto';
import type { PinoLogger } from '@bankrec/common';
import { SignJWT, exportJWK, generateKeyPair, type CryptoKey, type JWK } from 'jose';
import type {
  JwtSignerPort,
  SignAccessTokenInput,
  SignedAccessToken,
} from '../../application/ports/jwt-signer.port.js';

export interface RsaKeyManagerOptions {
  readonly privateKeyPem?: string;
  readonly keyId: string;
  readonly issuer: string;
  readonly audience: string;
  readonly ttlSeconds: number;
  readonly nodeEnv: string;
  readonly logger?: PinoLogger;
}

function normalizePem(pem: string): string {
  return pem.replace(/\\n/g, '\n').trim();
}

export class RsaJwtSigner implements JwtSignerPort {
  private signingKey: KeyObject | CryptoKey | null = null;
  private publicJwk: JWK | null = null;

  constructor(private readonly options: RsaKeyManagerOptions) {}

  async initialize(): Promise<void> {
    if (this.signingKey && this.publicJwk) {
      return;
    }

    const rawPem = this.options.privateKeyPem?.trim() ?? '';
    if (rawPem.length > 0) {
      const normalized = normalizePem(rawPem);
      const privKey = createPrivateKey({ key: normalized, format: 'pem' });
      if (privKey.asymmetricKeyType !== 'rsa') {
        throw new Error('JWT_PRIVATE_KEY_PEM must be an RSA private key');
      }
      const pubKey = createPublicKey(privKey);
      const exported = await exportJWK(pubKey);
      this.signingKey = privKey;
      this.publicJwk = {
        ...exported,
        kid: this.options.keyId,
        use: 'sig',
        alg: 'RS256',
      };
      return;
    }

    if (this.options.nodeEnv.toLowerCase() === 'production') {
      throw new Error('JWT_PRIVATE_KEY_PEM is required when NODE_ENV=production');
    }

    const pair = await generateKeyPair('RS256', {
      modulusLength: 2048,
      extractable: true,
    });
    const exported = await exportJWK(pair.publicKey);
    this.signingKey = pair.privateKey;
    this.publicJwk = {
      ...exported,
      kid: this.options.keyId,
      use: 'sig',
      alg: 'RS256',
    };

    this.options.logger?.warn(
      {
        event: 'ephemeral_rsa_key_generated',
        kid: this.options.keyId,
        nodeEnv: this.options.nodeEnv,
      },
      'JWT_PRIVATE_KEY_PEM is not set; using an ephemeral RSA-2048 keypair (non-production only)',
    );
  }

  async signAccessToken(input: SignAccessTokenInput): Promise<SignedAccessToken> {
    if (!this.signingKey) {
      await this.initialize();
    }
    if (!this.signingKey) {
      throw new Error('JWT signing key is not initialized');
    }

    const accessToken = await new SignJWT({
      client_id: input.clientId,
      scope: input.scopes.join(' '),
    })
      .setProtectedHeader({
        alg: 'RS256',
        kid: this.options.keyId,
        typ: 'JWT',
      })
      .setSubject(input.clientId)
      .setIssuer(this.options.issuer)
      .setAudience(this.options.audience)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${this.options.ttlSeconds}s`)
      .sign(this.signingKey);

    return {
      accessToken,
      expiresIn: this.options.ttlSeconds,
    };
  }

  getJwks(): { readonly keys: readonly JWK[] } {
    if (!this.publicJwk) {
      throw new Error('JWKS is not initialized');
    }
    return {
      keys: [this.publicJwk],
    };
  }
}
