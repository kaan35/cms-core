import { UnauthorizedError } from "@cms/core";
import type { FastifyRequest } from "fastify";
import type { PermissionActor } from "../domain/privilege.rules.js";

/** Builds the acting identity for a privileged mutation; fails closed without authentication. */
export function requireActor(request: FastifyRequest): PermissionActor {
  const user = request.user;
  if (!user) {
    throw new UnauthorizedError("Authentication required");
  }
  return { id: user.id, permissions: user.permissions };
}
