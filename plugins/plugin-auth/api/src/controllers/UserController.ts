import { NotFoundError, parsePaginationQuery } from "@cms/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  AuthIdParam,
  CreateUserInput,
  RevokeUserSessionsInput,
  UpdateUserInput,
  UserSessionParam,
  UsersQuery,
} from "../domain/auth.rules.js";
import type { UserService } from "../services/UserService.js";
import type { ISessionService } from "../sessionService.js";
import { requireActor } from "./actor.js";

export class UserController {
  private readonly userService: UserService;
  private readonly sessionService?: ISessionService | undefined;

  constructor(userService: UserService, sessionService?: ISessionService) {
    this.userService = userService;
    this.sessionService = sessionService;
  }

  async listUsers(
    request: FastifyRequest<{ Querystring: UsersQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { page, limit } = parsePaginationQuery(request.query);
    const search = request.query?.search?.trim();
    const statusVal = request.query?.status;
    const status = statusVal === "active" || statusVal === "suspended" ? statusVal : undefined;
    const role = request.query?.role?.trim();
    const result = await this.userService.listUsers(page, limit, { search, status, role });
    return reply.send(result);
  }

  async getUserById(
    request: FastifyRequest<{ Params: AuthIdParam }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { id } = request.params;
    const user = await this.userService.getUserById(id);
    return reply.send({ user });
  }

  async createUser(
    request: FastifyRequest<{ Body: CreateUserInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const user = await this.userService.createUser(request.body, requireActor(request));
    return reply.status(201).send({ user });
  }

  async updateUser(
    request: FastifyRequest<{ Params: AuthIdParam; Body: UpdateUserInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { id } = request.params;
    const user = await this.userService.updateUser(id, request.body, requireActor(request));
    return reply.send({ user });
  }

  async deleteUser(
    request: FastifyRequest<{ Params: AuthIdParam }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { id } = request.params;
    await this.userService.deleteUser(id, requireActor(request));
    return reply.send({ ok: true });
  }

  async listUserSessions(
    request: FastifyRequest<{ Params: AuthIdParam }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { id } = request.params;
    if (!this.sessionService) {
      return reply.send({ sessions: [] });
    }
    const currentSessionId = request.user?.sessionId;
    const sessions = await this.sessionService.listUserSessions(id, currentSessionId, true);
    return reply.send({ sessions });
  }

  async revokeUserSession(
    request: FastifyRequest<{ Params: UserSessionParam }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { id, sessionId } = request.params;
    const actor = requireActor(request);
    await this.userService.assertActorCanManage(id, actor);
    if (this.sessionService) {
      const session = await this.sessionService.getSession(sessionId);
      if (session && session.userId !== id) {
        throw new NotFoundError("Session not found for this user");
      }
      await this.sessionService.revokeSession(sessionId, actor.id, "admin_revoked");
    }
    return reply.send({ ok: true });
  }

  async revokeAllUserSessions(
    request: FastifyRequest<{ Params: AuthIdParam; Body: RevokeUserSessionsInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { id } = request.params;
    const actor = requireActor(request);
    await this.userService.assertActorCanManage(id, actor);
    if (this.sessionService) {
      await this.sessionService.revokeUserSessions(id, actor.id, "admin_revoked");
    }
    if (request.body.revokeApiTokens) {
      const apiTokensRevoked = await this.userService.revokeUserApiTokens(id, actor);
      return reply.send({ ok: true, apiTokensRevoked });
    }
    return reply.send({ ok: true });
  }
}
