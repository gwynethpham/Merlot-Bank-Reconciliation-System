export interface OAuthClient {
  readonly clientId: string;
  readonly clientSecretHash: string;
  readonly scopes: readonly string[];
  readonly active: boolean;
}

export type ScopeResolutionResult =
  | { readonly ok: true; readonly scopes: readonly string[] }
  | { readonly ok: false; readonly invalidScopes: readonly string[] };

export function parseScopeString(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const scopes: string[] = [];
  for (const token of raw.trim().split(/\s+/)) {
    if (token.length > 0 && !seen.has(token)) {
      seen.add(token);
      scopes.push(token);
    }
  }
  return scopes;
}

/**
 * Resolves OAuth2 requested scopes against the client's allowed scopes.
 * If no scope is requested, grants all allowed scopes.
 * If any requested scope is not in allowedScopes, rejects the request.
 */
export function resolveGrantedScopes(
  allowedScopes: readonly string[],
  requestedScopeRaw: string | undefined,
): ScopeResolutionResult {
  if (requestedScopeRaw === undefined || requestedScopeRaw.trim().length === 0) {
    return { ok: true, scopes: [...allowedScopes] };
  }

  const requested = parseScopeString(requestedScopeRaw);
  const allowedSet = new Set(allowedScopes);
  const invalidScopes = requested.filter((scope) => !allowedSet.has(scope));

  if (invalidScopes.length > 0) {
    return { ok: false, invalidScopes };
  }

  return { ok: true, scopes: requested };
}
