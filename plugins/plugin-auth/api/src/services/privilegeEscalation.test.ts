import { ConflictError, ForbiddenError, HookManager, stubLogger } from "@cms/core";
import { createInMemoryDb } from "@cms/core/testing";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CreateUserSchema } from "../domain/auth.rules.js";
import type { PermissionActor } from "../domain/privilege.rules.js";
import { RolesRepository } from "../repositories/rolesRepository.js";
import { SessionsRepository } from "../repositories/sessionsRepository.js";
import { UsersRepository } from "../repositories/usersRepository.js";
import { RoleService } from "./RoleService.js";
import { UserService } from "./UserService.js";

const ROOT: PermissionActor = { id: "root", permissions: ["*"] };

async function setup() {
  const db = createInMemoryDb();
  const usersRepo = new UsersRepository(db);
  const rolesRepo = new RolesRepository(db);
  const sessionsRepo = new SessionsRepository(db);
  const hooks = new HookManager();

  const adminRole = await rolesRepo.create({
    name: "admin",
    permissions: ["*"],
    isSystem: true,
  });
  const editorRole = await rolesRepo.create({
    name: "editor",
    permissions: ["pages:write", "blog:write"],
    isSystem: true,
  });
  const managerRole = await rolesRepo.create({
    name: "manager",
    permissions: [
      "users:read",
      "users:write",
      "roles:read",
      "roles:write",
      "pages:write",
      "blog:write",
    ],
  });

  const userService = new UserService(usersRepo, rolesRepo, sessionsRepo, hooks, stubLogger, 4);
  const roleService = new RoleService(rolesRepo, usersRepo, hooks, stubLogger);

  const createUser = (
    email: string,
    options: { roleIds?: string[]; permissions?: string[]; actor?: PermissionActor } = {},
  ) =>
    userService.createUser(
      CreateUserSchema.parse({
        email,
        password: "Password123",
        roleIds: options.roleIds ?? [],
        ...(options.permissions ? { permissions: options.permissions } : {}),
      }),
      options.actor ?? ROOT,
    );

  const manager = await createUser("manager@example.com", { roleIds: [managerRole.id] });
  const managerActor: PermissionActor = {
    id: manager.id,
    permissions: managerRole.permissions,
  };

  return {
    usersRepo,
    rolesRepo,
    userService,
    roleService,
    adminRole,
    editorRole,
    managerRole,
    manager,
    managerActor,
    createUser,
  };
}

describe("privilege escalation: granting", () => {
  it("rejects creating a user with the wildcard permission when the actor lacks it", async () => {
    const { userService, managerActor } = await setup();
    await assert.rejects(
      userService.createUser(
        CreateUserSchema.parse({
          email: "evil@example.com",
          password: "Password123",
          permissions: ["*"],
        }),
        managerActor,
      ),
      ForbiddenError,
    );
  });

  it("rejects creating a user with a role that exceeds the actor's permissions", async () => {
    const { userService, adminRole, managerActor } = await setup();
    await assert.rejects(
      userService.createUser(
        CreateUserSchema.parse({
          email: "evil@example.com",
          password: "Password123",
          roleIds: [adminRole.id],
        }),
        managerActor,
      ),
      ForbiddenError,
    );
  });

  it("rejects creating a user via the legacy role name when it exceeds the actor", async () => {
    const { userService, managerActor } = await setup();
    await assert.rejects(
      userService.createUser(
        CreateUserSchema.parse({
          email: "evil@example.com",
          password: "Password123",
          role: "admin",
        }),
        managerActor,
      ),
      ForbiddenError,
    );
  });

  it("allows granting permissions and roles the actor fully holds", async () => {
    const { userService, editorRole, managerActor } = await setup();
    const created = await userService.createUser(
      CreateUserSchema.parse({
        email: "writer@example.com",
        password: "Password123",
        roleIds: [editorRole.id],
        permissions: ["pages:write"],
      }),
      managerActor,
    );
    assert.deepEqual(created.roleIds, [editorRole.id]);
  });

  it("rejects a user escalating their own permissions to the wildcard", async () => {
    const { userService, manager, managerActor } = await setup();
    await assert.rejects(
      userService.updateUser(manager.id, { permissions: ["*"] }, managerActor),
      ForbiddenError,
    );
  });

  it("rejects a user assigning themselves the admin role", async () => {
    const { userService, manager, adminRole, managerActor } = await setup();
    await assert.rejects(
      userService.updateUser(manager.id, { roleIds: [adminRole.id] }, managerActor),
      ForbiddenError,
    );
  });

  it("rejects a namespace wildcard grant when the actor only holds specific permissions", async () => {
    const { userService, manager, managerActor } = await setup();
    await assert.rejects(
      userService.updateUser(manager.id, { permissions: ["pages:*"] }, managerActor),
      ForbiddenError,
    );
  });

  it("rejects escalation through the legacy role field and through role names on update", async () => {
    const { userService, manager, managerActor, usersRepo } = await setup();
    await assert.rejects(
      userService.updateUser(manager.id, { role: "admin" }, managerActor),
      ForbiddenError,
    );
    await assert.rejects(
      userService.updateUser(manager.id, { roleIds: ["admin"] }, managerActor),
      ForbiddenError,
    );
    const stored = await usersRepo.findById(manager.id);
    assert.deepEqual(stored?.roleIds, manager.roleIds);
  });

  it("allows a wildcard actor to grant anything", async () => {
    const { userService, manager, adminRole } = await setup();
    const updated = await userService.updateUser(manager.id, { roleIds: [adminRole.id] }, ROOT);
    assert.deepEqual(updated.roleIds, [adminRole.id]);
  });
});

describe("privilege escalation: target dominance over users", () => {
  it("rejects changing the password of a user with higher privileges", async () => {
    const { userService, createUser, adminRole, managerActor } = await setup();
    const admin = await createUser("admin@example.com", { roleIds: [adminRole.id] });
    await assert.rejects(
      userService.updateUser(admin.id, { password: "NewPassword123" }, managerActor),
      ForbiddenError,
    );
  });

  it("rejects changing the email, status or roles of a user with higher privileges", async () => {
    const { userService, createUser, adminRole, managerActor } = await setup();
    const admin = await createUser("admin@example.com", { roleIds: [adminRole.id] });
    for (const patch of [
      { email: "hijack@example.com" },
      { status: "suspended" as const },
      { roleIds: [] as string[] },
    ]) {
      await assert.rejects(userService.updateUser(admin.id, patch, managerActor), ForbiddenError);
    }
  });

  it("rejects deleting a user with higher privileges", async () => {
    const { userService, createUser, adminRole, managerActor } = await setup();
    const admin = await createUser("admin@example.com", { roleIds: [adminRole.id] });
    await assert.rejects(userService.deleteUser(admin.id, managerActor), ForbiddenError);
  });

  it("rejects an API-token actor whose scopes are narrower than its owner's privileges", async () => {
    const { userService, createUser, adminRole } = await setup();
    const owner = await createUser("owner@example.com", { roleIds: [adminRole.id] });
    const scopedTokenActor: PermissionActor = { id: owner.id, permissions: ["users:write"] };
    await assert.rejects(
      userService.updateUser(owner.id, { password: "NewPassword123" }, scopedTokenActor),
      ForbiddenError,
    );
  });

  it("allows managing users whose privileges the actor fully covers", async () => {
    const { userService, createUser, editorRole, managerActor } = await setup();
    const writer = await createUser("writer@example.com", { roleIds: [editorRole.id] });
    const updated = await userService.updateUser(writer.id, { name: "Writer" }, managerActor);
    assert.equal(updated.name, "Writer");
    await userService.deleteUser(writer.id, managerActor);
  });
});

describe("privilege escalation: roles", () => {
  it("rejects creating a role with permissions the actor does not hold", async () => {
    const { roleService, managerActor } = await setup();
    await assert.rejects(
      roleService.createRole({ name: "godmode", permissions: ["*"] }, managerActor),
      ForbiddenError,
    );
    await assert.rejects(
      roleService.createRole({ name: "ops", permissions: ["system:settings:write"] }, managerActor),
      ForbiddenError,
    );
  });

  it("rejects a role manager adding the wildcard to their own role", async () => {
    const { roleService, managerRole, managerActor } = await setup();
    await assert.rejects(
      roleService.updateRole(
        managerRole.id,
        { permissions: [...managerRole.permissions, "*"] },
        managerActor,
      ),
      ForbiddenError,
    );
  });

  it("rejects editing a role whose permissions exceed the actor's", async () => {
    const { roleService, rolesRepo, managerActor } = await setup();
    const powerful = await rolesRepo.create({
      name: "powerful",
      permissions: ["system:settings:write"],
    });
    await assert.rejects(
      roleService.updateRole(powerful.id, { description: "tweak" }, managerActor),
      ForbiddenError,
    );
    await assert.rejects(roleService.deleteRole(powerful.id, managerActor), ForbiddenError);
  });

  it("allows managing roles fully within the actor's permissions", async () => {
    const { roleService, managerActor } = await setup();
    const created = await roleService.createRole(
      { name: "writers", permissions: ["pages:write"] },
      managerActor,
    );
    const updated = await roleService.updateRole(
      created.id,
      { permissions: ["pages:write", "users:read"] },
      managerActor,
    );
    assert.deepEqual(updated.permissions, ["pages:write", "users:read"]);
    await roleService.deleteRole(created.id, managerActor);
  });

  it("locks the permissions of system roles even for a wildcard actor", async () => {
    const { roleService, adminRole, editorRole } = await setup();
    await assert.rejects(
      roleService.updateRole(editorRole.id, { permissions: ["*"] }, ROOT),
      ForbiddenError,
    );
    await assert.rejects(
      roleService.updateRole(adminRole.id, { permissions: ["pages:write"] }, ROOT),
      ForbiddenError,
    );
  });

  it("allows non-permission edits and same-set permission payloads on system roles", async () => {
    const { roleService, editorRole } = await setup();
    const updated = await roleService.updateRole(
      editorRole.id,
      { description: "Editors", permissions: [...editorRole.permissions].reverse() },
      ROOT,
    );
    assert.equal(updated.description, "Editors");
    assert.deepEqual([...updated.permissions].sort(), [...editorRole.permissions].sort());
  });
});

describe("privilege escalation: last administrator", () => {
  it("rejects deleting the only active administrator", async () => {
    const { userService, createUser, adminRole } = await setup();
    const admin = await createUser("admin@example.com", { roleIds: [adminRole.id] });
    await assert.rejects(userService.deleteUser(admin.id, ROOT), ConflictError);
  });

  it("rejects suspending the only active administrator", async () => {
    const { userService, createUser, adminRole } = await setup();
    const admin = await createUser("admin@example.com", { roleIds: [adminRole.id] });
    await assert.rejects(
      userService.updateUser(admin.id, { status: "suspended" }, ROOT),
      ConflictError,
    );
  });

  it("rejects stripping the administrator role or wildcard from the only administrator", async () => {
    const { userService, createUser, adminRole } = await setup();
    const roleAdmin = await createUser("admin@example.com", { roleIds: [adminRole.id] });
    await assert.rejects(
      userService.updateUser(roleAdmin.id, { roleIds: [] }, ROOT),
      ConflictError,
    );

    const { userService: svc2, createUser: create2 } = await setup();
    const directAdmin = await create2("direct@example.com", { permissions: ["*"] });
    await assert.rejects(svc2.updateUser(directAdmin.id, { permissions: [] }, ROOT), ConflictError);
  });

  it("allows removing an administrator while another active administrator remains", async () => {
    const { userService, createUser, adminRole } = await setup();
    const first = await createUser("a1@example.com", { roleIds: [adminRole.id] });
    await createUser("a2@example.com", { roleIds: [adminRole.id] });
    await userService.deleteUser(first.id, ROOT);
  });

  it("does not count suspended administrators as remaining", async () => {
    const { userService, usersRepo, createUser, adminRole } = await setup();
    const active = await createUser("active@example.com", { roleIds: [adminRole.id] });
    const dormant = await createUser("dormant@example.com", { roleIds: [adminRole.id] });
    await usersRepo.update(dormant.id, { status: "suspended" });
    await assert.rejects(userService.deleteUser(active.id, ROOT), ConflictError);
  });

  it("rejects removing the wildcard from a custom role that is the only source of administrators", async () => {
    const { roleService, rolesRepo, createUser } = await setup();
    const custom = await rolesRepo.create({ name: "owners", permissions: ["*"] });
    await createUser("owner@example.com", { roleIds: [custom.id] });
    await assert.rejects(
      roleService.updateRole(custom.id, { permissions: ["pages:write"] }, ROOT),
      ConflictError,
    );
  });
});
