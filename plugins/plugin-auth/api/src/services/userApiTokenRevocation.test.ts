import { EVENTS, ForbiddenError, HookManager, NotFoundError, stubLogger } from "@cms/core";
import { createInMemoryCache, createInMemoryDb } from "@cms/core/testing";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PermissionActor } from "../domain/privilege.rules.js";
import { ApiTokensRepository } from "../repositories/apiTokensRepository.js";
import { RolesRepository } from "../repositories/rolesRepository.js";
import { SessionsRepository } from "../repositories/sessionsRepository.js";
import { UsersRepository } from "../repositories/usersRepository.js";
import { ApiTokenService } from "./ApiTokenService.js";
import { UserService } from "./UserService.js";

const ROOT: PermissionActor = { id: "root", permissions: ["*"] };

async function setup() {
  const db = createInMemoryDb();
  const cache = createInMemoryCache();
  const hooks = new HookManager();
  const usersRepo = new UsersRepository(db);
  const rolesRepo = new RolesRepository(db);
  const tokensRepo = new ApiTokensRepository(db);
  const userService = new UserService(
    usersRepo,
    rolesRepo,
    new SessionsRepository(db),
    hooks,
    stubLogger,
    4,
    tokensRepo,
    cache,
  );
  const tokenService = new ApiTokenService(tokensRepo, undefined, "cms_token_", cache);

  const adminRole = await rolesRepo.create({ name: "admin", permissions: ["*"], isSystem: true });
  const victim = await usersRepo.create({
    email: "victim@example.com",
    passwordHash: "hash",
    roleIds: [],
    permissions: ["pages:write"],
  });
  const admin = await usersRepo.create({
    email: "admin@example.com",
    passwordHash: "hash",
    roleIds: [adminRole.id],
  });

  const issue = async (userId: string, name: string) => {
    const { rawToken, token } = await tokenService.createToken(userId, name, ["*"]);
    await tokenService.validateToken(rawToken);
    return { rawToken, token };
  };

  return { cache, hooks, usersRepo, tokensRepo, tokenService, userService, victim, admin, issue };
}

describe("UserService.revokeUserApiTokens", () => {
  it("revokes every active token of the user, purges the auth cache and leaves other users alone", async () => {
    const { userService, tokenService, tokensRepo, victim, admin, issue } = await setup();
    const first = await issue(victim.id, "one");
    const second = await issue(victim.id, "two");
    const other = await issue(admin.id, "admin token");

    const revoked = await userService.revokeUserApiTokens(victim.id, ROOT);

    assert.equal(revoked, 2);
    for (const { token, rawToken } of [first, second]) {
      const stored = await tokensRepo.findById(token.id);
      assert.ok(stored?.revokedAt);
      assert.equal(stored?.revokeReason, "admin_revoked");
      await assert.rejects(() => tokenService.validateToken(rawToken));
    }
    assert.ok(!(await tokensRepo.findById(other.token.id))?.revokedAt);
    await assert.doesNotReject(() => tokenService.validateToken(other.rawToken));
  });

  it("emits an auditable event describing the revocation", async () => {
    const { userService, hooks, victim, issue } = await setup();
    await issue(victim.id, "one");
    const events: Array<Record<string, unknown>> = [];
    hooks.on(EVENTS.AUTH.API_TOKENS_REVOKED, async (payload) => {
      events.push(payload as Record<string, unknown>);
    });

    await userService.revokeUserApiTokens(victim.id, ROOT);

    assert.deepEqual(events, [
      { userId: victim.id, actorId: ROOT.id, count: 1, reason: "admin_revoked" },
    ]);
  });

  it("rejects an actor whose privileges do not cover the target and revokes nothing", async () => {
    const { userService, tokensRepo, admin, issue } = await setup();
    const { token } = await issue(admin.id, "admin token");

    await assert.rejects(
      () => userService.revokeUserApiTokens(admin.id, { id: "mgr", permissions: ["users:write"] }),
      ForbiddenError,
    );
    assert.ok(!(await tokensRepo.findById(token.id))?.revokedAt);
  });

  it("rejects an unknown user", async () => {
    const { userService } = await setup();
    await assert.rejects(() => userService.revokeUserApiTokens("missing", ROOT), NotFoundError);
  });
});
