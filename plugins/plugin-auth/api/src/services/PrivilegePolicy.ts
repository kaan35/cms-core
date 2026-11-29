import { ConflictError, ForbiddenError } from "@cms/core";
import {
  WILDCARD_PERMISSION,
  findUncoveredPermissions,
  type PermissionActor,
} from "../domain/privilege.rules.js";
import type { RoleDoc, RolesRepository } from "../repositories/rolesRepository.js";
import type { UsersRepository } from "../repositories/usersRepository.js";

/**
 * Enforces that privileged mutations never raise anyone above the actor performing them
 * and never remove the last active administrator.
 */
export class PrivilegePolicy {
  private readonly usersRepo: UsersRepository;
  private readonly rolesRepo: RolesRepository;

  constructor(usersRepo: UsersRepository, rolesRepo: RolesRepository) {
    this.usersRepo = usersRepo;
    this.rolesRepo = rolesRepo;
  }

  /** The actor may only hand out permissions that it holds itself. */
  assertCanGrant(actor: PermissionActor, permissions: readonly string[]): void {
    const uncovered = findUncoveredPermissions(actor.permissions, permissions);
    if (uncovered.length > 0) {
      throw new ForbiddenError(
        `You cannot grant permissions you do not hold: ${uncovered.join(", ")}`,
      );
    }
  }

  assertCanGrantRoles(actor: PermissionActor, roles: readonly RoleDoc[]): void {
    this.assertCanGrant(
      actor,
      roles.flatMap((role) => role.permissions ?? []),
    );
  }

  /** The actor may only touch a user whose effective privileges it fully covers. */
  assertCanModifyUser(actor: PermissionActor, targetPermissions: readonly string[]): void {
    if (findUncoveredPermissions(actor.permissions, targetPermissions).length > 0) {
      throw new ForbiddenError("You cannot modify a user whose privileges exceed your own");
    }
  }

  /** The actor may only touch a role whose permissions it fully covers. */
  assertCanModifyRole(actor: PermissionActor, role: Pick<RoleDoc, "permissions">): void {
    if (findUncoveredPermissions(actor.permissions, role.permissions ?? []).length > 0) {
      throw new ForbiddenError("You cannot modify a role whose permissions exceed your own");
    }
  }

  /**
   * Throws unless at least one active wildcard holder remains once `excludeUserId`
   * is disregarded and `ignoreRoleId` no longer grants the wildcard.
   */
  async assertAdministratorRemains(options: {
    excludeUserId?: string;
    ignoreRoleId?: string;
  }): Promise<void> {
    const wildcardRoles = (await this.rolesRepo.findByPermission(WILDCARD_PERMISSION)).filter(
      (role) => role.id !== options.ignoreRoleId,
    );
    const roleReferences = wildcardRoles.flatMap((role) => [role.id, role.name]);
    const remaining = await this.usersRepo.countActiveWildcardHolders(
      roleReferences,
      options.excludeUserId,
    );
    if (remaining === 0) {
      throw new ConflictError("At least one active administrator must remain");
    }
  }
}
