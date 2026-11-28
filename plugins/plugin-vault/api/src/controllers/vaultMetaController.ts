import type { FastifyReply, FastifyRequest } from "fastify";
import {
  validateInitVaultMeta,
  validateUpdateVaultMeta,
  type InitVaultMetaInput,
  type UpdateVaultMetaInput,
} from "../domain/vaultMeta.rules.js";
import type { VaultMetaService } from "../services/vaultMetaService.js";
import { requireInteractiveVaultOwner } from "./vaultAuthGuard.js";

const requireInteractiveOwnerId = (request: FastifyRequest) =>
  requireInteractiveVaultOwner(request, "vault metadata");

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
