import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { AppLoggerService } from '@bankrec/common';
import bcrypt from 'bcryptjs';
import { resolveGrantedScopes } from '../domain/oauth-client.js';
import { JWT_SIGNER_TOKEN, type JwtSignerPort } from './ports/jwt-signer.port.js';
import {
  OAUTH_CLIENT_REPOSITORY_TOKEN,
  type OAuthClientRepositoryPort,
} from './ports/oauth-client.repository.port.js';

// Precomputed valid 60-char bcrypt hash used to equalize timing when client_id does not exist.
const DUMMY_BCRYPT_HASH = '$2b$10$9GEFCeH42z/qSvImrIdmC.kTZO/41ke3KAxHaklhRZG2rVPH1N0iK';
export const MAX_CLIENT_ID_LENGTH = 128;
export const MAX_CLIENT_SECRET_LENGTH = 256;

export interface IssueTokenCommand {
  readonly grantType: string | undefined;
  readonly clientId: string | undefined;
  readonly clientSecret: string | undefined;
  readonly scope: string | undefined;
}

export interface TokenResponseDto {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number;
  readonly scope: string;
}

@Injectable()
export class IssueTokenUseCase {
  constructor(
    @Inject(OAUTH_CLIENT_REPOSITORY_TOKEN)
    private readonly clients: OAuthClientRepositoryPort,
    @Inject(JWT_SIGNER_TOKEN)
    private readonly signer: JwtSignerPort,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  async execute(command: IssueTokenCommand): Promise<TokenResponseDto> {
    if (command.grantType !== 'client_credentials') {
      throw new BadRequestException({
        title: 'Unsupported Grant Type',
        message: 'Only grant_type=client_credentials is supported',
      });
    }

    const clientId = command.clientId?.trim() ?? '';
    const clientSecret = command.clientSecret ?? '';

    if (clientId.length === 0 || clientSecret.length === 0) {
      throw new UnauthorizedException({
        title: 'Invalid Client',
        message: 'Missing client credentials',
      });
    }

    if (
      clientId.length > MAX_CLIENT_ID_LENGTH ||
      Buffer.byteLength(clientSecret, 'utf8') > MAX_CLIENT_SECRET_LENGTH
    ) {
      throw new UnauthorizedException({
        title: 'Invalid Client',
        message: 'Client credentials exceed maximum allowed length',
      });
    }

    const client = await this.clients.findByClientId(clientId);
    const hashToCompare = client ? client.clientSecretHash : DUMMY_BCRYPT_HASH;
    const secretValid = await bcrypt.compare(clientSecret, hashToCompare);

    if (!client || !client.active || !secretValid) {
      this.logger.warn(
        {
          event: 'oauth_client_auth_failed',
          clientId,
          reason: !client ? 'unknown_client' : !client.active ? 'inactive_client' : 'bad_secret',
        },
        IssueTokenUseCase.name,
      );
      throw new UnauthorizedException({
        title: 'Invalid Client',
        message: 'Invalid client credentials',
      });
    }

    const resolved = resolveGrantedScopes(client.scopes, command.scope);
    if (!resolved.ok) {
      throw new BadRequestException({
        title: 'Invalid Scope',
        message: `Requested scope is not permitted: ${resolved.invalidScopes.join(' ')}`,
      });
    }

    const signed = await this.signer.signAccessToken({
      clientId: client.clientId,
      scopes: resolved.scopes,
    });

    this.logger.log(
      {
        event: 'oauth_token_issued',
        clientId: client.clientId,
        scopes: resolved.scopes,
        expiresIn: signed.expiresIn,
      },
      IssueTokenUseCase.name,
    );

    return {
      access_token: signed.accessToken,
      token_type: 'Bearer',
      expires_in: signed.expiresIn,
      scope: resolved.scopes.join(' '),
    };
  }
}
