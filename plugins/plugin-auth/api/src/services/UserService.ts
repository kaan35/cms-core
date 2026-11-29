import type { ICache, IHookManager, ILogger } from "@cms/core";
import {
  ConflictError,
  EVENTS,
  NotFoundError,
  ValidationError,
  buildPaginatedResult,
} from "@cms/core";
import type { CreateUserInput, UpdateUserInput } from "../domain/auth.rules.js";
import { hashPassword, validatePasswordStrength } from "../domain/password.rules.js";
import {
  holdsWildcard,
  mergeEffectivePermissions,
  type PermissionActor,
} from "../domain/privilege.rules.js";
import type { ApiTokensRepository } from "../repositories/apiTokensRepository.js";
import type { RoleDoc, RolesRepository } from "../repositories/rolesRepository.js";
import type { SessionsRepository } from "../repositories/sessionsRepository.js";
import type { UserDoc, UsersRepository } from "../repositories/usersRepository.js";
import { PrivilegePolicy } from "./PrivilegePolicy.js";

export class UserService {
  private readonly usersRepo: UsersRepository;
  private readonly rolesRepo: RolesRepository;
  private readonly sessionsRepo: SessionsRepository;
  private readonly hooks: IHookManager;
  private readonly logger: ILogger;
  private readonly saltRounds: number;
  private readonly apiTokensRepo?: ApiTokensRepository | undefined;
  private readonly cache?: ICache | undefined;
  private readonly policy: PrivilegePolicy;

  constructor(
    usersRepo: UsersRepository,
    rolesRepo: RolesRepository,
    sessionsRepo: SessionsRepository,
    hooks: IHookManager,
    logger: ILogger,
    saltRounds = 12,
    apiTokensRepo?: ApiTokensRepository,
    cache?: ICache,
  ) {
    this.usersRepo = usersRepo;
    this.rolesRepo = rolesRepo;
    this.sessionsRepo = sessionsRepo;
    this.hooks = hooks;
    this.logger = logger;
    this.saltRounds = saltRounds;
    this.apiTokensRepo = apiTokensRepo;
    this.cache = cache;
    this.policy = new PrivilegePolicy(usersRepo, rolesRepo);
  }

  /**
   * Resolves the target's effective permissions and rejects the actor when they
   * exceed its own. Used for every operation that acts on another account.
   */
  async assertActorCanManage(targetId: string, actor: PermissionActor): Promise<void> {
    const user = await this.usersRepo.findById(targetId);
    if (!user) {
      throw new NotFoundError("User not found");
    }
    const roles = await this.rolesRepo.findByIds(user.roleIds ?? []);
    this.policy.assertCanModifyUser(actor, this.effectivePermissions(user.permissions, roles));
  }

  /**
   * Revokes every active API token of `userId` and purges their auth cache entries.
   * Returns how many tokens were active.
   */
  private async revokeActiveApiTokens(userId: string, reason: string): Promise<number> {
    if (!this.apiTokensRepo) {
      return 0;
    }
    const tokens = await this.apiTokensRepo.findByUserId(userId);
    const active = tokens.filter((token) => !token.revokedAt);
    await this.apiTokensRepo.revokeByUserId(userId, reason);
    if (this.cache) {
      const keys = tokens.filter((t) => t.tokenHash).map((t) => `cms:auth:token:${t.tokenHash}`);
      if (keys.length > 0) {
        await this.cache.del(...keys);
      }
    }
    return active.length;
  }

  /** Admin action for compromised accounts: revokes all of a user's API tokens. */
  async revokeUserApiTokens(id: string, actor: PermissionActor): Promise<number> {
    await this.assertActorCanManage(id, actor);
    if (!this.apiTokensRepo) {
      throw new Error("API token revocation is not configured");
    }
    const count = await this.revokeActiveApiTokens(id, "admin_revoked");
    await this.hooks.emit(EVENTS.AUTH.API_TOKENS_REVOKED, {
      userId: id,
      actorId: actor.id,
      count,
      reason: "admin_revoked",
    });
    this.logger.info("Admin revoked API tokens for user", { userId: id, actorId: actor.id, count });
    return count;
  }

  private effectivePermissions(
    directPermissions: readonly string[] | undefined,
    roles: readonly RoleDoc[],
  ): string[] {
    return mergeEffectivePermissions(
      directPermissions,
      roles.map((role) => role.permissions ?? []),
    );
  }

  async listUsers(
    page = 1,
    limit = 20,
    filter?:
      | {
          search?: string | undefined;
          status?: "active" | "suspended" | undefined;
          roleId?: string | undefined;
          role?: string | undefined;
        }
      | undefined,
  ) {
    let roleId = filter?.roleId;
    if (!roleId && filter?.role && filter.role !== "all") {
      const roleDoc = await this.rolesRepo.findByName(filter.role);
      if (roleDoc) {
        roleId = roleDoc.id;
      }
    }
    const repoFilter = {
      search: filter?.search,
      status: filter?.status,
      roleId,
    };
    const [paginated, allRoles] = await Promise.all([
      this.usersRepo.findPaginated(page, limit, repoFilter),
      this.rolesRepo.findAll(),
    ]);
    const { items, total } = paginated;
    const adminRole = allRoles.find((r) => r.name === "admin");
    const stats = await this.usersRepo.getStats(adminRole?.id);

    const roleMap = new Map(allRoles.map((r) => [r.id, r.name]));

    const sanitized = items.map((u) => {
      const roleNames = (u.roleIds || []).map((id) => roleMap.get(id)).filter(Boolean) as string[];
      const role = roleNames[0] || (u.permissions?.includes("*") ? "admin" : "user");
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        role,
        roleIds: u.roleIds,
        permissions: u.permissions || [],
        status: u.status || "active",
        createdAt: u.createdAt,
      };
    });

    return buildPaginatedResult(sanitized, total, page, limit, stats);
  }

  async getUserById(id: string) {
    const user = await this.usersRepo.findById(id);
    if (!user) {
      throw new NotFoundError("User not found");
    }
    const roles = await this.rolesRepo.findByIds(user.roleIds || []);
    const roleNames = roles.map((r) => r.name);
    const primaryRole = roleNames[0] || (user.permissions?.includes("*") ? "admin" : "user");
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: primaryRole,
      roleIds: user.roleIds,
      roles: roles.map((r) => ({ id: r.id, name: r.name })),
      permissions: user.permissions || [],
      status: user.status || "active",
      createdAt: user.createdAt,
    };
  }

  async createUser(validated: CreateUserInput, actor: PermissionActor) {
    const actorId = actor.id;
    const email = validated.email;
    const pwdVal = validatePasswordStrength(validated.password);
    if (!pwdVal.valid) {
      throw new ValidationError(pwdVal.error ?? "Invalid password");
    }

    const existing = await this.usersRepo.findByEmail(email);
    if (existing) {
      throw new ConflictError("A user with this email address already exists");
    }

    let roleIds = validated.roleIds || [];
    let assignedRoles: RoleDoc[] = [];
    if (roleIds.length > 0) {
      assignedRoles = await this.rolesRepo.findByIds(roleIds);
      if (assignedRoles.length !== roleIds.length) {
        throw new ValidationError("One or more assigned role IDs do not exist");
      }
      roleIds = assignedRoles.map((r) => r.id);
    } else if (validated.role) {
      const matched = await this.rolesRepo.findByName(validated.role);
      if (matched) {
        assignedRoles = [matched];
        roleIds = [matched.id];
      }
    }

    this.policy.assertCanGrantRoles(actor, assignedRoles);
    this.policy.assertCanGrant(actor, validated.permissions ?? []);

    const passwordHash = await hashPassword(validated.password, this.saltRounds);
    const user = await this.usersRepo.create({
      email,
      passwordHash,
      name: validated.name,
      roleIds,
      permissions: validated.permissions,
      status: validated.status || "active",
    });

    await this.hooks.emit(EVENTS.AUTH.USER_CREATED, {
      userId: user.id,
      email: user.email,
      actorId,
    });
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: validated.role || "user",
      roleIds: user.roleIds,
      permissions: user.permissions || [],
      status: user.status || "active",
      createdAt: user.createdAt,
    };
  }

  async updateUser(id: string, validated: UpdateUserInput, actor: PermissionActor) {
    const actorId = actor.id;
    const user = await this.usersRepo.findById(id);
    if (!user) {
      throw new NotFoundError("User not found");
    }

    const currentRoles = await this.rolesRepo.findByIds(user.roleIds ?? []);
    const currentPermissions = this.effectivePermissions(user.permissions, currentRoles);
    this.policy.assertCanModifyUser(actor, currentPermissions);

    const patch: Partial<UserDoc> = {};
    let assignedRoles: RoleDoc[] | undefined;

    if (validated.email && validated.email !== user.email) {
      const existing = await this.usersRepo.findByEmail(validated.email);
      if (existing && existing.id !== id) {
        throw new ConflictError("A user with this email address already exists");
      }
      patch.email = validated.email;
    }

    if (validated.name !== undefined) {
      patch.name = validated.name;
    }

    if (validated.roleIds !== undefined) {
      if (validated.roleIds.length > 0) {
        const roles = await this.rolesRepo.findByIds(validated.roleIds);
        if (roles.length !== validated.roleIds.length) {
          throw new ValidationError("One or more assigned role IDs do not exist");
        }
        assignedRoles = roles;
        patch.roleIds = roles.map((r) => r.id);
      } else {
        assignedRoles = [];
        patch.roleIds = [];
      }
    } else if (validated.role !== undefined) {
      const matched =
        (await this.rolesRepo.findByName(validated.role)) ??
        (await this.rolesRepo.findById(validated.role));
      if (matched) {
        assignedRoles = [matched];
        patch.roleIds = [matched.id];
      }
    }

    if (validated.permissions !== undefined) {
      patch.permissions = validated.permissions;
    }

    if (assignedRoles) {
      this.policy.assertCanGrantRoles(actor, assignedRoles);
    }
    if (validated.permissions !== undefined) {
      this.policy.assertCanGrant(actor, validated.permissions);
    }

    const nextStatus = validated.status ?? user.status;
    const nextPermissions = this.effectivePermissions(
      patch.permissions ?? user.permissions,
      assignedRoles ?? currentRoles,
    );
    const wasActiveAdministrator = user.status !== "suspended" && holdsWildcard(currentPermissions);
    const staysActiveAdministrator = nextStatus !== "suspended" && holdsWildcard(nextPermissions);
    if (wasActiveAdministrator && !staysActiveAdministrator) {
      await this.policy.assertAdministratorRemains({ excludeUserId: user.id });
    }

    if (validated.status !== undefined) {
      patch.status = validated.status;
    }

    if (validated.password) {
      const pwdVal = validatePasswordStrength(validated.password);
      if (!pwdVal.valid) {
        throw new ValidationError(pwdVal.error ?? "Invalid password");
      }
      patch.passwordHash = await hashPassword(validated.password, this.saltRounds);
    }

    const prevRoleIds = [...(user.roleIds || [])].sort();
    const prevPermissions = [...(user.permissions || [])].sort();
    const roleIdsChanged =
      patch.roleIds !== undefined &&
      (() => {
        const nextRoleIds = [...patch.roleIds].sort();
        return (
          prevRoleIds.length !== nextRoleIds.length ||
          prevRoleIds.some((roleId, idx) => roleId !== nextRoleIds[idx])
        );
      })();
    const permissionsChanged =
      patch.permissions !== undefined &&
      (() => {
        const nextPermissions = [...patch.permissions].sort();
        return (
          prevPermissions.length !== nextPermissions.length ||
          prevPermissions.some((perm, idx) => perm !== nextPermissions[idx])
        );
      })();
    const rolesOrPermissionsChanged = roleIdsChanged || permissionsChanged;

    const updated = await this.usersRepo.update(id, patch);
    if (!updated) {
      throw new NotFoundError("User not found");
    }

    if (validated.password) {
      await this.sessionsRepo.revokeByUserId(id, actorId, "password_changed");
      await this.hooks.emit(EVENTS.AUTH.SESSION_REVOKED, {
        userId: id,
        actorId,
        reason: "password_changed",
      });
      this.logger.info("Revoked all sessions for user after password update", {
        userId: id,
        actorId,
      });
    }

    if (validated.status === "suspended") {
      await this.sessionsRepo.revokeByUserId(user.id, actorId, "user_suspended");
      await this.revokeActiveApiTokens(user.id, "user_suspended");
      await this.hooks.emit(EVENTS.AUTH.SESSION_REVOKED, {
        userId: user.id,
        actorId,
        reason: "user_suspended",
      });
      await this.hooks.emit(EVENTS.AUTH.USER_SUSPENDED, {
        userId: user.id,
        actorId,
      });
      this.logger.info("Revoked all sessions for user after suspension", {
        userId: user.id,
        actorId,
      });
    } else if (validated.status === "active" && user.status === "suspended") {
      await this.hooks.emit(EVENTS.AUTH.USER_ACTIVATED, {
        userId: user.id,
        actorId,
      });
    }

    if (rolesOrPermissionsChanged && validated.status !== "suspended") {
      if (!validated.password) {
        await this.sessionsRepo.revokeByUserId(id, actorId, "role_changed");
        await this.hooks.emit(EVENTS.AUTH.SESSION_REVOKED, {
          userId: id,
          actorId,
          reason: "role_changed",
        });
        this.logger.info("Revoked all sessions for user after role or permission change", {
          userId: id,
          actorId,
        });
      }

      if (this.apiTokensRepo && this.cache) {
        const userTokens = await this.apiTokensRepo.findByUserId(id);
        if (userTokens.length > 0) {
          const keys = userTokens
            .filter((t) => t.tokenHash)
            .map((t) => `cms:auth:token:${t.tokenHash}`);
          if (keys.length > 0) {
            await this.cache.del(...keys);
          }
        }
      }
    }

    if (validated.status === "suspended") {
      await this.hooks.emit(EVENTS.AUTH.USER_UPDATED, { userId: user.id, status: "suspended" });
    } else {
      await this.hooks.emit(EVENTS.AUTH.USER_UPDATED, { userId: id, actorId });
    }

    const roles = await this.rolesRepo.findByIds(updated.roleIds || []);
    const roleNames = roles.map((r) => r.name);
    const primaryRole = roleNames[0] || (updated.permissions?.includes("*") ? "admin" : "user");

    return {
      id: updated.id,
      email: updated.email,
      name: updated.name,
      role: primaryRole,
      roleIds: updated.roleIds,
      roles: roles.map((r) => ({ id: r.id, name: r.name })),
      permissions: updated.permissions || [],
      status: updated.status || "active",
      createdAt: updated.createdAt,
    };
  }

  async deleteUser(id: string, actor: PermissionActor) {
    const actorId = actor.id;
    if (id === actor.id) {
      throw new ValidationError("You cannot delete your own account");
    }
    const user = await this.usersRepo.findById(id);
    if (!user) {
      throw new NotFoundError("User not found");
    }

    const roles = await this.rolesRepo.findByIds(user.roleIds ?? []);
    const targetPermissions = this.effectivePermissions(user.permissions, roles);
    this.policy.assertCanModifyUser(actor, targetPermissions);
    if (user.status !== "suspended" && holdsWildcard(targetPermissions)) {
      await this.policy.assertAdministratorRemains({ excludeUserId: user.id });
    }

    await this.usersRepo.delete(id);
    await this.sessionsRepo.revokeByUserId(id, actorId, "admin_revoked");
    await this.revokeActiveApiTokens(id, "user_deleted");
    await this.hooks.emit(EVENTS.AUTH.SESSION_REVOKED, {
      userId: id,
      actorId,
      reason: "admin_revoked",
    });

    await this.hooks.emit(EVENTS.AUTH.USER_DELETED, {
      userId: id,
      email: user.email,
      actorId,
    });
    this.logger.info("User deleted", { userId: id });
  }
}
