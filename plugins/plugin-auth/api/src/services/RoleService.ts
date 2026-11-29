import type { IHookManager, ILogger } from "@cms/core";
import {
  ConflictError,
  EVENTS,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  buildPaginatedResult,
} from "@cms/core";
import type { CreateRoleInput, UpdateRoleInput } from "../domain/auth.rules.js";
import { ADMIN_ROLE_NAME } from "../domain/permission.rules.js";
import {
  holdsWildcard,
  samePermissionSet,
  type PermissionActor,
} from "../domain/privilege.rules.js";
import type { RoleDoc, RolesRepository } from "../repositories/rolesRepository.js";
import type { UsersRepository } from "../repositories/usersRepository.js";
import { PrivilegePolicy } from "./PrivilegePolicy.js";

export class RoleService {
  private readonly rolesRepo: RolesRepository;
  private readonly usersRepo: UsersRepository;
  private readonly hooks: IHookManager;
  private readonly logger: ILogger;
  private readonly policy: PrivilegePolicy;

  constructor(
    rolesRepo: RolesRepository,
    usersRepo: UsersRepository,
    hooks: IHookManager,
    logger: ILogger,
  ) {
    this.rolesRepo = rolesRepo;
    this.usersRepo = usersRepo;
    this.hooks = hooks;
    this.logger = logger;
    this.policy = new PrivilegePolicy(usersRepo, rolesRepo);
  }

  async listRoles(): Promise<RoleDoc[]> {
    return this.rolesRepo.findAll();
  }

  async listRolesPaginated(
    page = 1,
    limit = 50,
    filter?: { search?: string | undefined; isSystem?: boolean | undefined } | undefined,
  ) {
    const [{ items, total }, stats] = await Promise.all([
      this.rolesRepo.findPaginated(page, limit, filter),
      this.rolesRepo.getStats(),
    ]);
    return buildPaginatedResult(items, total, page, limit, stats);
  }

  async getRoleById(id: string): Promise<RoleDoc> {
    const role = await this.rolesRepo.findById(id);
    if (!role) {
      throw new NotFoundError("Role not found");
    }
    return role;
  }

  async createRole(input: CreateRoleInput, actor: PermissionActor): Promise<RoleDoc> {
    this.policy.assertCanGrant(actor, input.permissions);

    const existing = await this.rolesRepo.findByName(input.name);
    if (existing) {
      throw new ConflictError("A role with this name already exists");
    }

    const role = await this.rolesRepo.create({
      name: input.name,
      description: input.description,
      permissions: input.permissions,
    });

    await this.hooks.emit(EVENTS.AUTH.ROLE_CREATED, {
      roleId: role.id,
      name: role.name,
      actorId: actor.id,
    });
    return role;
  }

  async updateRole(id: string, input: UpdateRoleInput, actor: PermissionActor): Promise<RoleDoc> {
    const role = await this.rolesRepo.findById(id);
    if (!role) {
      throw new NotFoundError("Role not found");
    }

    this.policy.assertCanModifyRole(actor, role);

    const isSystemRole = role.isSystem || role.name === ADMIN_ROLE_NAME;
    if (isSystemRole && input.name && input.name !== role.name) {
      throw new ForbiddenError(`The system role "${role.name}" cannot be renamed`);
    }

    if (input.permissions) {
      if (isSystemRole && !samePermissionSet(input.permissions, role.permissions)) {
        throw new ForbiddenError(`The permissions of the system role "${role.name}" are locked`);
      }
      this.policy.assertCanGrant(actor, input.permissions);
      if (holdsWildcard(role.permissions) && !holdsWildcard(input.permissions)) {
        await this.policy.assertAdministratorRemains({ ignoreRoleId: role.id });
      }
    }

    if (input.name && input.name !== role.name) {
      const existing = await this.rolesRepo.findByName(input.name);
      if (existing && existing.id !== id) {
        throw new ConflictError("A role with this name already exists");
      }
    }

    const updated = await this.rolesRepo.update(id, {
      ...(input.name ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.permissions ? { permissions: input.permissions } : {}),
    });

    if (!updated) {
      throw new NotFoundError("Role not found");
    }

    await this.hooks.emit(EVENTS.AUTH.ROLE_UPDATED, { roleId: id, actorId: actor.id });
    return updated;
  }

  async deleteRole(id: string, actor: PermissionActor): Promise<void> {
    const role = await this.rolesRepo.findById(id);
    if (!role) {
      throw new NotFoundError("Role not found");
    }

    this.policy.assertCanModifyRole(actor, role);

    if (role.isSystem || role.name === ADMIN_ROLE_NAME) {
      throw new ForbiddenError(`The system role "${role.name}" cannot be deleted`);
    }

    const usersWithRole = await this.usersRepo.findByRoleId(id);
    if (usersWithRole.length > 0) {
      throw new ValidationError(
        `Cannot delete role "${role.name}" because it is assigned to ${usersWithRole.length} user(s)`,
      );
    }

    await this.rolesRepo.delete(id);
    await this.hooks.emit(EVENTS.AUTH.ROLE_DELETED, {
      roleId: id,
      name: role.name,
      actorId: actor.id,
    });
    this.logger.info("Role deleted", { roleId: id });
  }
}
