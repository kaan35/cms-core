import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PERMISSIONS } from "@cms/core";
import {
  CreateApiTokenSchema,
  CreateRoleSchema,
  CreateUserSchema,
  UpdateUserSchema,
  validateLogin,
  validateRegister,
  validateSetup,
} from "./auth.rules.js";

describe("auth.rules Zod validation", () => {
  it("validates valid login credentials and normalizes email", () => {
    const res = validateLogin({ email: " ADMIN@EXAMPLE.COM ", password: "secretPassword1" });
    assert.equal(res.email, "admin@example.com");
    assert.equal(res.password, "secretPassword1");
  });

  it("rejects invalid email formats in login", () => {
    assert.throws(
      () => validateLogin({ email: "invalid-email", password: "pwd" }),
      /ValidationError/,
    );
  });

  it("validates register payload with strong password", () => {
    const res = validateRegister({
      email: "user@example.com",
      password: "validPassword123",
      name: "John Doe",
    });
    assert.equal(res.name, "John Doe");
  });

  it("rejects weak passwords missing digits or too short", () => {
    assert.throws(
      () =>
        validateRegister({
          email: "user@example.com",
          password: "short",
          name: "John",
        }),
      /ValidationError/,
    );
  });

  it("validates setup payload and optional siteTitle", () => {
    const res = validateSetup({
      email: "admin@test.com",
      password: "password123",
      name: "Super Admin",
      siteTitle: "My CMS Site",
    });
    assert.equal(res.siteTitle, "My CMS Site");
  });

  it("validates create role requiring at least one permission", () => {
    const res = CreateRoleSchema.parse({
      name: "editor",
      description: "Content Editor",
      permissions: ["pages:write", "media:upload"],
    });
    assert.equal(res.permissions.length, 2);

    assert.equal(CreateRoleSchema.safeParse({ name: "empty", permissions: [] }).success, false);
  });

  it("validates create user payload", () => {
    const res = CreateUserSchema.parse({
      email: "newuser@example.com",
      password: "validPassword123",
      roleIds: ["role-1"],
    });
    assert.equal(res.email, "newuser@example.com");
    assert.deepEqual(res.roleIds, ["role-1"]);
  });

  it("rejects unknown status values on user create and update", () => {
    assert.equal(
      CreateUserSchema.safeParse({
        email: "invalid.status@example.com",
        password: "Password123",
        status: "banned",
      }).success,
      false,
    );
    assert.equal(UpdateUserSchema.safeParse({ status: "archived" }).success, false);
  });

  it("validates partial update user", () => {
    const res = UpdateUserSchema.parse({ name: "Updated Name" });
    assert.equal(res.name, "Updated Name");
    assert.equal(res.email, undefined);
  });

  it("rejects oversized (>72 byte / 50000-char) passwords in setup, register, and login schemas", () => {
    const hugePassword = "A1" + "x".repeat(50000);
    assert.throws(
      () => validateSetup({ email: "admin@test.com", password: hugePassword }),
      /ValidationError/,
    );
    assert.throws(
      () => validateRegister({ email: "user@test.com", password: hugePassword }),
      /ValidationError/,
    );
    assert.throws(
      () => validateLogin({ email: "user@test.com", password: hugePassword }),
      /ValidationError/,
    );
  });

  describe("permission format", () => {
    const valid = [
      "*",
      "users:*",
      "users:read",
      "pages:read:draft",
      "auth:sessions:revoke_all",
      "system:audit-log:read",
    ];
    const invalid = [
      "",
      " ",
      "Users:Read",
      "users",
      "users:",
      ":read",
      "users::read",
      "users read",
      "**",
      "*:read",
      "users:*:read",
      "a:b:c:d:e",
      "users:read\n",
      "x".repeat(65),
    ];

    it("accepts every permission defined in the core catalog", () => {
      const catalog = Object.values(PERMISSIONS).flatMap((group) => Object.values(group));
      assert.ok(catalog.length > 0);
      for (const permission of catalog) {
        assert.equal(
          CreateRoleSchema.safeParse({ name: "r", permissions: [permission] }).success,
          true,
          permission,
        );
      }
    });

    it("accepts well-formed permissions in roles, users and token scopes", () => {
      for (const permission of valid) {
        assert.equal(
          CreateRoleSchema.safeParse({ name: "r", permissions: [permission] }).success,
          true,
          permission,
        );
        assert.equal(
          UpdateUserSchema.safeParse({ permissions: [permission] }).success,
          true,
          permission,
        );
        assert.equal(
          CreateApiTokenSchema.safeParse({ name: "t", scopes: [permission] }).success,
          true,
          permission,
        );
      }
    });

    it("rejects malformed permissions in roles, users and token scopes", () => {
      for (const permission of invalid) {
        assert.equal(
          CreateRoleSchema.safeParse({ name: "r", permissions: [permission] }).success,
          false,
          JSON.stringify(permission),
        );
        assert.equal(
          UpdateUserSchema.safeParse({ permissions: [permission] }).success,
          false,
          JSON.stringify(permission),
        );
        assert.equal(
          CreateApiTokenSchema.safeParse({ name: "t", scopes: [permission] }).success,
          false,
          JSON.stringify(permission),
        );
      }
    });
  });
});
