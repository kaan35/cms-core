import { ForbiddenError, UnauthorizedError, type AuthUser } from "@cms/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  validateInitVaultMeta,
  validateUpdateVaultMeta,
  type InitVaultMetaInput,
  type UpdateVaultMetaInput,
} from "../domain/vaultMeta.rules.js";
import type { VaultMetaService } from "../services/vaultMetaService.js";

type AuthUserWithTokenFields = AuthUser & {
  tokenPrefix?: unknown;
  tokenName?: unknown;
};

function requireInteractiveOwnerId(request: FastifyRequest): string {
  const user = request.user as AuthUserWithTokenFields | undefined;
  if (!user?.id) {
    throw new UnauthorizedError("Authentication required");
  }

  if (
    user.sessionId?.startsWith("api-token:") ||
    Boolean(user.tokenPrefix) ||
    Boolean(user.tokenName)
  ) {
    throw new ForbiddenError("API tokens cannot access vault metadata");
  }

  return user.id;
}

export class VaultMetaController {
  private readonly service: VaultMetaService;

  constructor(service: VaultMetaService) {
    this.service = service;
  }

  async getMeta(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const meta = await this.service.getMeta(ownerId);
    if (!meta) {
      return reply.status(200).send({ initialized: false });
    }
    return reply.status(200).send({ initialized: true, meta });
  }

  async initMeta(
    request: FastifyRequest<{ Body: InitVaultMetaInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateInitVaultMeta(request.body);
    const meta = await this.service.initMeta(ownerId, validated);
    return reply.status(201).send({ initialized: true, meta });
  }

  async updateMeta(
    request: FastifyRequest<{ Body: UpdateVaultMetaInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateUpdateVaultMeta(request.body);
    const meta = await this.service.updateMeta(ownerId, validated);
    return reply.status(200).send({ initialized: true, meta });
  }
}
