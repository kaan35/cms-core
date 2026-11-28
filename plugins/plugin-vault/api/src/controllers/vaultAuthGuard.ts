import { ForbiddenError, UnauthorizedError, type AuthUser } from "@cms/core";
import type { FastifyRequest } from "fastify";

type AuthUserWithTokenFields = AuthUser & {
  tokenPrefix?: unknown;
  tokenName?: unknown;
};

export function requireInteractiveVaultOwner(
  request: FastifyRequest,
  resourceLabel: string,
): string {
  const user = request.user as AuthUserWithTokenFields | undefined;
  if (!user?.id) {
    throw new UnauthorizedError("Authentication required");
  }

  if (
    user.sessionId?.startsWith("api-token:") ||
    Boolean(user.tokenPrefix) ||
    Boolean(user.tokenName)
  ) {
    throw new ForbiddenError(`API tokens cannot access ${resourceLabel}`);
  }

  return user.id;
}
