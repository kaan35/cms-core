import type { FastifyReply, FastifyRequest } from "fastify";
import {
  validateCreateVaultSyncItem,
  validateRestoreVaultItem,
  validateRotateDekBatch,
  validateTrashOrDeleteVaultItem,
  validateUpdateVaultSyncItem,
  validateVaultSyncQuery,
  type CreateVaultSyncItemInput,
  type RestoreVaultItemInput,
  type RotateDekBatchInput,
  type TrashOrDeleteVaultItemInput,
  type UpdateVaultSyncItemInput,
  type VaultSyncItemIdParam,
  type VaultSyncQuery,
} from "../domain/vaultSync.rules.js";
import { VaultRevisionConflictError, type VaultSyncService } from "../services/vaultSyncService.js";
import { requireInteractiveVaultOwner } from "./vaultAuthGuard.js";

const requireInteractiveOwnerId = (request: FastifyRequest) =>
  requireInteractiveVaultOwner(request, "vault sync");

export class VaultSyncController {
  private readonly service: VaultSyncService;

  constructor(service: VaultSyncService) {
    this.service = service;
  }

  async sync(
    request: FastifyRequest<{ Querystring: VaultSyncQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const query = validateVaultSyncQuery(request.query);
    const result = await this.service.sync(ownerId, query.cursor, query.limit);
    return reply.status(200).send(result);
  }

  async createItem(
    request: FastifyRequest<{ Body: CreateVaultSyncItemInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateCreateVaultSyncItem(request.body);
    const item = await this.service.createItem(ownerId, validated);
    return reply.status(201).send({ item });
  }

  async updateItem(
    request: FastifyRequest<{ Params: VaultSyncItemIdParam; Body: UpdateVaultSyncItemInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateUpdateVaultSyncItem(request.body);
    try {
      const item = await this.service.updateItem(ownerId, request.params.id, validated);
      return reply.status(200).send({ item });
    } catch (err) {
      if (err instanceof VaultRevisionConflictError) {
        return reply.status(409).send({
          error: err.message,
          code: "CONFLICT",
          currentItem: err.currentItem,
        });
      }
      throw err;
    }
  }

  async trashItem(
    request: FastifyRequest<{ Params: VaultSyncItemIdParam; Body: TrashOrDeleteVaultItemInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateTrashOrDeleteVaultItem(request.body);
    try {
      const item = await this.service.trashItem(ownerId, request.params.id, validated);
      return reply.status(200).send({ item });
    } catch (err) {
      if (err instanceof VaultRevisionConflictError) {
        return reply.status(409).send({
          error: err.message,
          code: "CONFLICT",
          currentItem: err.currentItem,
        });
      }
      throw err;
    }
  }

  async restoreItem(
    request: FastifyRequest<{ Params: VaultSyncItemIdParam; Body: RestoreVaultItemInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateRestoreVaultItem(request.body);
    try {
      const item = await this.service.restoreItem(ownerId, request.params.id, validated);
      return reply.status(200).send({ item });
    } catch (err) {
      if (err instanceof VaultRevisionConflictError) {
        return reply.status(409).send({
          error: err.message,
          code: "CONFLICT",
          currentItem: err.currentItem,
        });
      }
      throw err;
    }
  }

  async permanentlyDeleteItem(
    request: FastifyRequest<{ Params: VaultSyncItemIdParam; Body: TrashOrDeleteVaultItemInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateTrashOrDeleteVaultItem(request.body);
    try {
      const item = await this.service.permanentlyDeleteItem(ownerId, request.params.id, validated);
      return reply.status(200).send({ item });
    } catch (err) {
      if (err instanceof VaultRevisionConflictError) {
        return reply.status(409).send({
          error: err.message,
          code: "CONFLICT",
          currentItem: err.currentItem,
        });
      }
      throw err;
    }
  }

  async rotateDekBatch(
    request: FastifyRequest<{ Body: RotateDekBatchInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveOwnerId(request);
    const validated = validateRotateDekBatch(request.body);
    try {
      const result = await this.service.rotateDekBatch(ownerId, validated);
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof VaultRevisionConflictError) {
        return reply.status(409).send({
          error: err.message,
          code: "CONFLICT",
          currentItem: err.currentItem,
        });
      }
      throw err;
    }
  }
}
