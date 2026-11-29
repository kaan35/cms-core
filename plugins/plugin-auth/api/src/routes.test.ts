import {
  ConfigService,
  HookManager,
  LogService,
  PERMISSIONS,
  RedirectsService,
  SettingsService,
} from "@cms/core";
import { createInMemoryDb } from "@cms/core/testing";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initAuthMigration, registerAuthPlugin } from "./index.js";

async function setupTestApp(envOverrides: Record<string, string> = {}) {
  const db = createInMemoryDb();
  const config = new ConfigService({
    JWT_SECRET: "test-super-secret-key-32-chars-long",
    TOKEN_ENCRYPTION_SECRET: "test-token-encryption-secret-32-chars-long",
    LOG_LEVEL: "error",
    NODE_ENV: "test",
    ...envOverrides,
  });
  const logger = new LogService("error");
  const hooks = new HookManager();
  const settings = new SettingsService(db, logger);

  const app = Fastify({ logger: false });
  await app.register(cookie);
  await app.register(rateLimit, { max: 100, timeWindow: "1 minute" });

  const dummyCache = {
    get: async () => null,
    getJson: async () => null,
    set: async () => {},
    setJson: async () => {},
    del: async () => {},
    getOrSet: async <T>(_key: string, factory: () => Promise<T>) => factory(),
    isAlive: async () => true,
    quit: async () => {},
  };

  const redirects = new RedirectsService(db, logger);

  const services = {
    config,
    logger,
    db,
    cache: dummyCache,
    hooks,
    redirects,
    settings,
  };

  await initAuthMigration.up(db);
  await registerAuthPlugin(app, services);
  return { app, db, settings, hooks };
}

describe("plugin-auth routes & workflows", () => {
  it("setup wizard: GET /auth/setup returns needsSetup: true on empty db, POST /auth/setup creates admin and locks", async () => {
    const { app } = await setupTestApp();

    // Check status -> needsSetup: true
    const status1 = await app.inject({
      method: "GET",
      url: "/auth/setup",
    });
    assert.equal(status1.statusCode, 200);
    assert.deepEqual(JSON.parse(status1.body), { needsSetup: true, setupEnabled: true });

    // Perform initial setup
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: {
        email: "admin@example.com",
        password: "AdminPassword123",
      },
    });

    assert.equal(setupRes.statusCode, 201);
    const body = JSON.parse(setupRes.body) as {
      user: { email: string; roleIds: string[]; permissions: string[] };
    };
    assert.equal(body.user.email, "admin@example.com");
    assert.equal(body.user.roleIds.length, 1);
    assert.deepEqual(body.user.permissions, ["*"]);
    assert.ok(setupRes.cookies.some((c) => c.name === "token" && c.httpOnly));
    assert.ok(setupRes.cookies.some((c) => c.name === "csrfToken" && !c.httpOnly));

    // Check status -> needsSetup: false
    const status2 = await app.inject({
      method: "GET",
      url: "/auth/setup",
    });
    assert.equal(status2.statusCode, 200);
    assert.deepEqual(JSON.parse(status2.body), { needsSetup: false, setupEnabled: true });

    // Second setup attempt must fail with 403 Forbidden
    const secondSetup = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: {
        email: "hacker@example.com",
        password: "HackerPassword123",
      },
    });
    assert.equal(secondSetup.statusCode, 403);
    assert.match(secondSetup.body, /Setup has already been completed/);

    await app.close();
  });

  it("setup wizard: rejects setup when SETUP_ENABLED is false in environment config", async () => {
    const { app } = await setupTestApp({ SETUP_ENABLED: "false" });

    const status = await app.inject({
      method: "GET",
      url: "/auth/setup",
    });
    assert.equal(status.statusCode, 200);
    assert.deepEqual(JSON.parse(status.body), { needsSetup: false, setupEnabled: false });

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    assert.equal(setupRes.statusCode, 403);
    assert.match(setupRes.body, /Setup is disabled in environment configuration/);

    await app.close();
  });

  it("public registration strictly assigns roleIds: [] and ignores body roleIds", async () => {
    const { app } = await setupTestApp();

    const res = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "regular@example.com",
        password: "UserPassword123",
        roleIds: ["admin", "hacker-role"], // Disallowed role escalation: must be ignored
      },
    });

    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body) as {
      user: { email: string; roleIds: string[]; permissions: string[] };
    };
    assert.equal(body.user.email, "regular@example.com");
    assert.equal(body.user.roleIds.length, 0);
    assert.deepEqual(body.user.permissions, []);
    assert.ok(!res.body.includes("passwordHash")); // passwordHash never exposed

    await app.close();
  });

  it("admin creates new user via POST /users with custom roles", async () => {
    const { app } = await setupTestApp();

    // 1. Setup admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // 2. Admin creates a role
    const roleRes = await app.inject({
      method: "POST",
      url: "/roles",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { name: "content-editor", permissions: ["pages:write", "blog:write"] },
    });
    assert.equal(roleRes.statusCode, 201);
    const roleObj = JSON.parse(roleRes.body) as { role: { id: string; name: string } };

    // 3. Admin creates user with the editor role
    const createUserRes = await app.inject({
      method: "POST",
      url: "/users",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: {
        email: "editor@example.com",
        password: "EditorPassword123",
        roleIds: [roleObj.role.id],
      },
    });
    assert.equal(createUserRes.statusCode, 201);
    const userBody = JSON.parse(createUserRes.body) as {
      user: { email: string; roleIds: string[] };
    };
    assert.equal(userBody.user.email, "editor@example.com");
    assert.deepEqual(userBody.user.roleIds, [roleObj.role.id]);

    await app.close();
  });

  it("login returns token & csrf cookies, and rejects invalid credentials", async () => {
    const { app } = await setupTestApp();

    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "alice@example.com", password: "AlicePassword123" },
    });

    // Valid login
    const validLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "alice@example.com", password: "AlicePassword123" },
    });
    assert.equal(validLogin.statusCode, 200);
    assert.ok(validLogin.cookies.some((c) => c.name === "token" && c.httpOnly));
    assert.ok(validLogin.cookies.some((c) => c.name === "csrfToken" && !c.httpOnly));

    // Invalid password
    const badPass = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "alice@example.com", password: "WrongPassword123" },
    });
    assert.equal(badPass.statusCode, 401);

    // Non-existent user
    const unknownUser = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "nobody@example.com", password: "SomePassword123" },
    });
    assert.equal(unknownUser.statusCode, 401);

    await app.close();
  });

  it("verifyCsrf fails closed when cookie and header mismatch on state-changing requests", async () => {
    const { app } = await setupTestApp();

    const reg = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "csrf-user@example.com", password: "CsrfUserPass123" },
    });
    const tokenCookie = reg.cookies.find((c) => c.name === "token")!;
    const csrfCookie = reg.cookies.find((c) => c.name === "csrfToken")!;

    // Logout with wrong CSRF header -> 403 Forbidden
    const csrfFail = await app.inject({
      method: "POST",
      url: "/auth/logout",
      cookies: { token: tokenCookie.value, csrfToken: csrfCookie.value },
      headers: { "x-csrf-token": "wrong-token" },
    });
    assert.equal(csrfFail.statusCode, 403);

    // Logout with matching CSRF header -> 200 OK
    const csrfPass = await app.inject({
      method: "POST",
      url: "/auth/logout",
      cookies: { token: tokenCookie.value, csrfToken: csrfCookie.value },
      headers: { "x-csrf-token": csrfCookie.value },
    });
    assert.equal(csrfPass.statusCode, 200);

    await app.close();
  });

  it("auth.registrationEnabled toggled to false immediately returns 403 on register without restart", async () => {
    const { app } = await setupTestApp();

    // Setup initial admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const token = setupRes.cookies.find((c) => c.name === "token")!.value;
    const csrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Admin disables registration
    const updateRes = await app.inject({
      method: "PUT",
      url: "/auth/settings",
      cookies: { token, csrfToken: csrf },
      headers: { "x-csrf-token": csrf },
      payload: { registrationEnabled: false },
    });
    assert.equal(updateRes.statusCode, 200);

    // Next user attempts registration -> 403
    const blockedRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "blocked@example.com", password: "Password123" },
    });
    assert.equal(blockedRes.statusCode, 403);
    assert.match(blockedRes.body, /Registration is currently disabled/);

    await app.close();
  });

  it("audit: GET /users/:id/sessions allows admin to view sessions and rejects unauthorized users with 403", async () => {
    const { app } = await setupTestApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;

    // Register regular user Bob (has active session)
    const bobRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "bob@example.com", password: "BobPassword123" },
    });
    const bobObj = JSON.parse(bobRes.body) as { user: { id: string } };

    // Register regular user Alice (unauthorized, permissions: [])
    const aliceRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "alice@example.com", password: "AlicePassword123" },
    });
    const aliceToken = aliceRes.cookies.find((c) => c.name === "token")!.value;

    // 1. Unauthenticated request -> 401 Unauthorized
    const unauthRes = await app.inject({
      method: "GET",
      url: `/users/${bobObj.user.id}/sessions`,
    });
    assert.equal(unauthRes.statusCode, 401);

    // 2. Unauthorized request (Alice lacking users:read) -> 403 Forbidden
    const forbiddenRes = await app.inject({
      method: "GET",
      url: `/users/${bobObj.user.id}/sessions`,
      cookies: { token: aliceToken },
    });
    assert.equal(forbiddenRes.statusCode, 403);
    assert.match(forbiddenRes.body, /missing required permission 'users:read'/);

    // 3. Admin request -> 200 OK with active sessions
    const adminRes = await app.inject({
      method: "GET",
      url: `/users/${bobObj.user.id}/sessions`,
      cookies: { token: adminToken },
    });
    assert.equal(adminRes.statusCode, 200);
    const body = JSON.parse(adminRes.body) as {
      sessions: Array<{ id: string; status: string }>;
    };
    assert.equal(body.sessions.length, 1);
    assert.equal(body.sessions[0]?.status, "active");

    await app.close();
  });

  it("audit: DELETE /users/:id/sessions/:sessionId terminates single session with admin_revoked and rejects unauthorized users with 403", async () => {
    const { app } = await setupTestApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    const bobRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "bob@example.com", password: "BobPassword123" },
    });
    const bobObj = JSON.parse(bobRes.body) as { user: { id: string } };
    const bobToken = bobRes.cookies.find((c) => c.name === "token")!.value;

    const aliceRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "alice@example.com", password: "AlicePassword123" },
    });
    const aliceToken = aliceRes.cookies.find((c) => c.name === "token")!.value;
    const aliceCsrf = aliceRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Bob can authenticate
    const meBefore = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: bobToken },
    });
    assert.equal(meBefore.statusCode, 200);

    // Get Bob's sessionId
    const listRes = await app.inject({
      method: "GET",
      url: `/users/${bobObj.user.id}/sessions`,
      cookies: { token: adminToken },
    });
    const bobSessionId = (JSON.parse(listRes.body) as { sessions: Array<{ id: string }> })
      .sessions[0]!.id;

    // 1. Unauthorized user (Alice lacking users:write) -> 403 Forbidden
    const forbiddenRes = await app.inject({
      method: "DELETE",
      url: `/users/${bobObj.user.id}/sessions/${bobSessionId}`,
      cookies: { token: aliceToken, csrfToken: aliceCsrf },
      headers: { "x-csrf-token": aliceCsrf },
    });
    assert.equal(forbiddenRes.statusCode, 403);
    assert.match(forbiddenRes.body, /missing required permission 'users:write'/);

    // 2. Admin terminates Bob's session -> 200 OK
    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/users/${bobObj.user.id}/sessions/${bobSessionId}`,
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
    });
    assert.equal(deleteRes.statusCode, 200);

    // 3. Bob's terminated token now fails with 401 Unauthorized
    const meAfter = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: bobToken },
    });
    assert.equal(meAfter.statusCode, 401);

    // 4. Admin inspects history: status is "revoked" and revokeReason is "admin_revoked"
    const historyRes = await app.inject({
      method: "GET",
      url: `/users/${bobObj.user.id}/sessions`,
      cookies: { token: adminToken },
    });
    const historyBody = JSON.parse(historyRes.body) as {
      sessions: Array<{ id: string; status: string; revokeReason?: string }>;
    };
    assert.equal(historyBody.sessions.length, 1);
    assert.equal(historyBody.sessions[0]?.id, bobSessionId);
    assert.equal(historyBody.sessions[0]?.status, "revoked");
    assert.equal(historyBody.sessions[0]?.revokeReason, "admin_revoked");

    await app.close();
  });

  it("audit: POST /users/:id/sessions/revoke-all terminates all sessions for user and rejects unauthorized users with 403", async () => {
    const { app } = await setupTestApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Register Bob
    const bobRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "bob@example.com", password: "BobPassword123" },
    });
    const bobObj = JSON.parse(bobRes.body) as { user: { id: string } };
    const bobToken1 = bobRes.cookies.find((c) => c.name === "token")!.value;

    // Bob logs in a second time -> second session
    const bobLogin2 = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "bob@example.com", password: "BobPassword123" },
    });
    const bobToken2 = bobLogin2.cookies.find((c) => c.name === "token")!.value;

    // Register Alice (unauthorized)
    const aliceRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "alice@example.com", password: "AlicePassword123" },
    });
    const aliceToken = aliceRes.cookies.find((c) => c.name === "token")!.value;
    const aliceCsrf = aliceRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Verify Bob's both sessions active
    const me1 = await app.inject({ method: "GET", url: "/auth/me", cookies: { token: bobToken1 } });
    assert.equal(me1.statusCode, 200);
    const me2 = await app.inject({ method: "GET", url: "/auth/me", cookies: { token: bobToken2 } });
    assert.equal(me2.statusCode, 200);

    // 1. Unauthorized caller (Alice lacking users:write) -> 403 Forbidden
    const forbiddenRes = await app.inject({
      method: "POST",
      url: `/users/${bobObj.user.id}/sessions/revoke-all`,
      cookies: { token: aliceToken, csrfToken: aliceCsrf },
      headers: { "x-csrf-token": aliceCsrf },
    });
    assert.equal(forbiddenRes.statusCode, 403);
    assert.match(forbiddenRes.body, /missing required permission 'users:write'/);

    // 2. Admin revokes all of Bob's sessions -> 200 OK
    const revokeAllRes = await app.inject({
      method: "POST",
      url: `/users/${bobObj.user.id}/sessions/revoke-all`,
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
    });
    assert.equal(revokeAllRes.statusCode, 200);

    // 3. Both of Bob's tokens now return 401 Unauthorized
    const me1After = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: bobToken1 },
    });
    assert.equal(me1After.statusCode, 401);

    const me2After = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: bobToken2 },
    });
    assert.equal(me2After.statusCode, 401);

    // 4. Admin's session is unaffected
    const adminCheck = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: adminToken },
    });
    assert.equal(adminCheck.statusCode, 200);

    // 5. Admin lists history: all Bob's sessions are revoked with admin_revoked
    const historyRes = await app.inject({
      method: "GET",
      url: `/users/${bobObj.user.id}/sessions`,
      cookies: { token: adminToken },
    });
    const historyBody = JSON.parse(historyRes.body) as {
      sessions: Array<{ id: string; status: string; revokeReason?: string }>;
    };
    assert.equal(historyBody.sessions.length, 2);
    for (const session of historyBody.sessions) {
      assert.equal(session.status, "revoked");
      assert.equal(session.revokeReason, "admin_revoked");
    }

    await app.close();
  });

  it("POST /auth/sessions/revoke-all revokes all sessions and requires auth:sessions:revoke_all permission", async () => {
    const { app } = await setupTestApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Trigger panic button
    const panicRes = await app.inject({
      method: "POST",
      url: "/auth/sessions/revoke-all",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
    });
    assert.equal(panicRes.statusCode, 200);

    // Even admin's own session is now invalidated
    const meCheck = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: adminToken },
    });
    assert.equal(meCheck.statusCode, 401);

    await app.close();
  });

  it("enforces fail-closed boot when JWT_SECRET is missing or < 32 characters", async () => {
    const originalEnv = process.env["JWT_SECRET"];
    delete process.env["JWT_SECRET"];

    try {
      await assert.rejects(
        async () => setupTestApp({ JWT_SECRET: "" }),
        /JWT_SECRET is required and must be at least 32 characters long\. Boot failed\./,
      );

      await assert.rejects(
        async () => setupTestApp({ JWT_SECRET: "short-secret" }),
        /JWT_SECRET is required and must be at least 32 characters long\. Boot failed\./,
      );
    } finally {
      if (originalEnv !== undefined) {
        process.env["JWT_SECRET"] = originalEnv;
      } else {
        delete process.env["JWT_SECRET"];
      }
    }
  });

  it("audit: schemeless or malformed Authorization header fails closed with 401 Unauthorized", async () => {
    const { app } = await setupTestApp();

    // 1. Basic auth scheme
    const basicRes = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Basic dXNlcjpwYXNz" },
    });
    assert.equal(basicRes.statusCode, 401);

    // 2. Token auth scheme
    const tokenRes = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Token some-opaque-token" },
    });
    assert.equal(tokenRes.statusCode, 401);

    // 3. Bare Bearer without token
    const bareBearerRes = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Bearer" },
    });
    assert.equal(bareBearerRes.statusCode, 401);

    // 4. Bearer with whitespace only
    const whitespaceBearerRes = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Bearer    " },
    });
    assert.equal(whitespaceBearerRes.statusCode, 401);

    // 5. Raw token without scheme prefix
    const rawTokenRes = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "raw-token-without-bearer-prefix" },
    });
    assert.equal(rawTokenRes.statusCode, 401);

    await app.close();
  });

  it("audit: BOLA / IDOR defense: DELETE /auth/sessions/:id blocks regular user from revoking another user's session with 403", async () => {
    const { app } = await setupTestApp();

    // Admin setup
    await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });

    // Register User Bob
    const bobRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "bob@example.com", password: "BobPassword123" },
    });
    const bobToken = bobRes.cookies.find((c) => c.name === "token")!.value;

    // Bob inspects his session ID
    const bobSessionsRes = await app.inject({
      method: "GET",
      url: "/auth/sessions",
      cookies: { token: bobToken },
    });
    const bobSessions = JSON.parse(bobSessionsRes.body) as { sessions: Array<{ id: string }> };
    const bobSessionId = bobSessions.sessions[0]!.id;

    // Register User Alice (attacker)
    const aliceRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "alice@example.com", password: "AlicePassword123" },
    });
    const aliceToken = aliceRes.cookies.find((c) => c.name === "token")!.value;
    const aliceCsrf = aliceRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Alice inspects her own session ID
    const aliceSessionsRes = await app.inject({
      method: "GET",
      url: "/auth/sessions",
      cookies: { token: aliceToken },
    });
    const aliceSessions = JSON.parse(aliceSessionsRes.body) as { sessions: Array<{ id: string }> };
    const aliceSessionId = aliceSessions.sessions[0]!.id;

    // 1. Adversarial BOLA: Alice attempts to DELETE Bob's session via /auth/sessions/:id
    const bolaAttackRes = await app.inject({
      method: "DELETE",
      url: `/auth/sessions/${bobSessionId}`,
      cookies: { token: aliceToken, csrfToken: aliceCsrf },
      headers: { "x-csrf-token": aliceCsrf },
    });
    assert.equal(bolaAttackRes.statusCode, 403);
    assert.match(bolaAttackRes.body, /You can only delete your own sessions/);

    // Bob's session is still active and valid
    const bobMeCheck = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: bobToken },
    });
    assert.equal(bobMeCheck.statusCode, 200);

    // 2. Alice CAN legitimately delete her OWN session
    const aliceSelfDeleteRes = await app.inject({
      method: "DELETE",
      url: `/auth/sessions/${aliceSessionId}`,
      cookies: { token: aliceToken, csrfToken: aliceCsrf },
      headers: { "x-csrf-token": aliceCsrf },
    });
    assert.equal(aliceSelfDeleteRes.statusCode, 200);

    // Alice's token is now revoked
    const aliceMeCheck = await app.inject({
      method: "GET",
      url: "/auth/me",
      cookies: { token: aliceToken },
    });
    assert.equal(aliceMeCheck.statusCode, 401);

    await app.close();
  });

  it("audit: Granular RBAC boundary check: user with pages permissions CANNOT access navigation or user management routes", async () => {
    const { app } = await setupTestApp();

    // Attach dummy navigation route to test RBAC boundary BEFORE first inject
    app.get(
      "/navigation",
      {
        preHandler: [app.authenticate, app.checkPermission(PERMISSIONS.NAVIGATION.READ)],
      },
      async () => ({ items: [] }),
    );

    // Setup admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Create role with only pages:read and pages:write
    const roleRes = await app.inject({
      method: "POST",
      url: "/roles",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { name: "page-author", permissions: ["pages:read", "pages:write"] },
    });
    const roleObj = JSON.parse(roleRes.body) as { role: { id: string } };

    // Create user with page-author role
    await app.inject({
      method: "POST",
      url: "/users",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: {
        email: "author@example.com",
        password: "AuthorPassword123",
        roleIds: [roleObj.role.id],
      },
    });

    // Author logs in
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "author@example.com", password: "AuthorPassword123" },
    });
    const authorToken = loginRes.cookies.find((c) => c.name === "token")!.value;

    // 1. Author attempting GET /navigation -> 403 Forbidden
    const navRes = await app.inject({
      method: "GET",
      url: "/navigation",
      cookies: { token: authorToken },
    });
    assert.equal(navRes.statusCode, 403);
    assert.match(navRes.body, /missing required permission 'navigation:read'/);

    // 2. Author attempting GET /users -> 403 Forbidden
    const usersRes = await app.inject({
      method: "GET",
      url: "/users",
      cookies: { token: authorToken },
    });
    assert.equal(usersRes.statusCode, 403);
    assert.match(usersRes.body, /missing required permission 'users:read'/);

    // 3. Admin attempting GET /navigation -> 200 OK
    const adminNavRes = await app.inject({
      method: "GET",
      url: "/navigation",
      cookies: { token: adminToken },
    });
    assert.equal(adminNavRes.statusCode, 200);

    await app.close();
  });

  it("supports server-side pagination and filtering for /users, /roles, and /auth/tokens", async () => {
    const { app } = await setupTestApp();
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // Create another user
    await app.inject({
      method: "POST",
      url: "/users",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: {
        email: "bob@example.com",
        name: "Bob Builder",
        password: "BobPassword123",
      },
    });

    // 1. GET /users with pagination and search
    const usersRes = await app.inject({
      method: "GET",
      url: "/users?page=1&limit=1&search=bob",
      cookies: { token: adminToken },
    });
    assert.equal(usersRes.statusCode, 200);
    const usersJson = usersRes.json() as {
      data: Array<{ email: string }>;
      meta: { total: number; page: number; limit: number };
    };
    assert.equal(usersJson.data.length, 1);
    assert.equal(usersJson.data[0]?.email, "bob@example.com");
    assert.equal(usersJson.meta.total, 1);

    // 2. GET /roles with pagination
    const rolesRes = await app.inject({
      method: "GET",
      url: "/roles?page=1&limit=5",
      cookies: { token: adminToken },
    });
    assert.equal(rolesRes.statusCode, 200);
    const rolesJson = rolesRes.json() as {
      roles: Array<{ name: string }>;
      meta: { total: number };
    };
    assert.ok(rolesJson.roles.length > 0);
    assert.ok(rolesJson.meta.total > 0);

    // 3. Create a token and GET /auth/tokens with pagination
    await app.inject({
      method: "POST",
      url: "/auth/tokens",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { name: "Agent Alpha", scopes: ["*"] },
    });

    const tokensRes = await app.inject({
      method: "GET",
      url: "/auth/tokens?page=1&limit=10&search=Alpha",
      cookies: { token: adminToken },
    });
    assert.equal(tokensRes.statusCode, 200);
    const tokensJson = tokensRes.json() as {
      tokens: Array<{ name: string }>;
      meta: { total: number };
    };
    assert.equal(tokensJson.tokens.length, 1);
    assert.equal(tokensJson.tokens[0]?.name, "Agent Alpha");
    assert.equal(tokensJson.meta.total, 1);

    await app.close();
  });

  it("adversarial: schema boundary strictly rejects passwords exceeding 72 bytes (bcrypt DoS & truncation protection)", async () => {
    const { app } = await setupTestApp();

    // 1. Setup initial admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    assert.equal(setupRes.statusCode, 201);

    // 2. Attempt registration with 73-byte password (70 'A's + '123' = 73 chars)
    const longPassword = "A".repeat(70) + "123";
    assert.equal(Buffer.byteLength(longPassword, "utf8"), 73);

    const registerRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "attacker@example.com",
        password: longPassword,
      },
    });
    assert.equal(registerRes.statusCode, 400);
    assert.ok(registerRes.body.includes("72"));

    // 3. Attempt login with 73-byte password
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "admin@example.com",
        password: longPassword,
      },
    });
    assert.equal(loginRes.statusCode, 400);
    assert.ok(loginRes.body.includes("72"));

    await app.close();
  });

  it("adversarial: soft-revoked API token fails closed with 401 Unauthorized", async () => {
    const { app } = await setupTestApp();

    // 1. Setup admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // 2. Create API token
    const createTokenRes = await app.inject({
      method: "POST",
      url: "/auth/tokens",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { name: "Audit Token", scopes: ["*"] },
    });
    assert.equal(createTokenRes.statusCode, 201);
    const tokenData = createTokenRes.json() as {
      token: string;
      tokenInfo: { id: string };
    };
    const rawApiToken = tokenData.token;
    const tokenId = tokenData.tokenInfo.id;

    // 3. Active token authenticates successfully -> 200 OK
    const activeReq = await app.inject({
      method: "GET",
      url: "/users",
      headers: {
        authorization: `Bearer ${rawApiToken}`,
      },
    });
    assert.equal(activeReq.statusCode, 200);

    // 4. Soft-revoke the token
    const revokeRes = await app.inject({
      method: "DELETE",
      url: `/auth/tokens/${tokenId}`,
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
    });
    assert.equal(revokeRes.statusCode, 200);

    // 5. Subsequent request with the revoked token fails closed -> 401 Unauthorized
    const revokedReq = await app.inject({
      method: "GET",
      url: "/users",
      headers: {
        authorization: `Bearer ${rawApiToken}`,
      },
    });
    assert.equal(revokedReq.statusCode, 401);

    await app.close();
  });

  it("adversarial: IDOR defense: non-owner cannot reveal another user's API token and API token cannot manage tokens", async () => {
    const { app } = await setupTestApp();

    // 1. Setup admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // 2. Admin creates an API token
    const createTokenRes = await app.inject({
      method: "POST",
      url: "/auth/tokens",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { name: "Admin Secret Token", scopes: ["*"] },
    });
    assert.equal(createTokenRes.statusCode, 201);
    const adminApiTokenData = createTokenRes.json() as {
      token: string;
      tokenInfo: { id: string };
    };
    const adminTokenId = adminApiTokenData.tokenInfo.id;
    const adminRawToken = adminApiTokenData.token;

    // 3. Admin creates regular user 'charlie'
    const createUserRes = await app.inject({
      method: "POST",
      url: "/users",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: {
        email: "charlie@example.com",
        name: "Charlie",
        password: "CharliePassword123",
        role: "user",
      },
    });
    assert.equal(createUserRes.statusCode, 201);

    // 4. Charlie logs in
    const charlieLoginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "charlie@example.com", password: "CharliePassword123" },
    });
    assert.equal(charlieLoginRes.statusCode, 200);
    const charlieToken = charlieLoginRes.cookies.find((c) => c.name === "token")!.value;

    // 5. Charlie attempts to reveal Admin's API token -> 403 Forbidden (BOLA/IDOR protection)
    const revealAttackRes = await app.inject({
      method: "GET",
      url: `/auth/tokens/${adminTokenId}/reveal`,
      cookies: { token: charlieToken },
    });
    assert.equal(revealAttackRes.statusCode, 403);

    // 6. API token attempts to reveal an API token -> 403 Forbidden
    const tokenRevealSelfRes = await app.inject({
      method: "GET",
      url: `/auth/tokens/${adminTokenId}/reveal`,
      headers: {
        authorization: `Bearer ${adminRawToken}`,
      },
    });
    assert.equal(tokenRevealSelfRes.statusCode, 403);

    // 7. API token attempts to create an API token -> 403 Forbidden
    const tokenCreateTokenRes = await app.inject({
      method: "POST",
      url: "/auth/tokens",
      headers: {
        authorization: `Bearer ${adminRawToken}`,
      },
      payload: { name: "Nested Token", scopes: ["*"] },
    });
    assert.equal(tokenCreateTokenRes.statusCode, 403);

    await app.close();
  });

  it("adversarial: registerAuthPlugin fails closed when TOKEN_ENCRYPTION_SECRET is missing, short, or reuses JWT_SECRET", async () => {
    const prevTokenSecret = process.env["TOKEN_ENCRYPTION_SECRET"];
    delete process.env["TOKEN_ENCRYPTION_SECRET"];

    try {
      await assert.rejects(
        () => setupTestApp({ TOKEN_ENCRYPTION_SECRET: "" }),
        /TOKEN_ENCRYPTION_SECRET is required and must be at least 32 characters long/,
      );

      await assert.rejects(
        () => setupTestApp({ TOKEN_ENCRYPTION_SECRET: "too-short-secret" }),
        /TOKEN_ENCRYPTION_SECRET is required and must be at least 32 characters long/,
      );

      await assert.rejects(
        () =>
          setupTestApp({
            JWT_SECRET: "test-super-secret-key-32-chars-long",
            TOKEN_ENCRYPTION_SECRET: "test-super-secret-key-32-chars-long",
          }),
        /TOKEN_ENCRYPTION_SECRET must be cryptographically independent from JWT_SECRET/,
      );
    } finally {
      if (prevTokenSecret !== undefined) {
        process.env["TOKEN_ENCRYPTION_SECRET"] = prevTokenSecret;
      } else {
        delete process.env["TOKEN_ENCRYPTION_SECRET"];
      }
    }
  });

  it("adversarial: downgrading an admin user to an empty-permissions role revokes active sessions and denies previously issued API tokens", async () => {
    const { app } = await setupTestApp();

    // 1. Setup primary admin
    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    assert.equal(setupRes.statusCode, 201);
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // 2. Create a second admin user to downgrade
    const createTargetRes = await app.inject({
      method: "POST",
      url: "/users",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: {
        email: "target-admin@example.com",
        name: "Target Admin",
        password: "TargetPassword123",
        role: "admin",
      },
    });
    assert.equal(createTargetRes.statusCode, 201);
    const targetUserId = (JSON.parse(createTargetRes.body) as { user: { id: string } }).user.id;

    // 3. Target admin logs in
    const targetLoginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "target-admin@example.com", password: "TargetPassword123" },
    });
    assert.equal(targetLoginRes.statusCode, 200);
    const targetJwt = targetLoginRes.cookies.find((c) => c.name === "token")!.value;
    const targetCsrf = targetLoginRes.cookies.find((c) => c.name === "csrfToken")!.value;

    // 4. Target admin creates both a wildcard API token and a scoped API token
    const wildcardTokenRes = await app.inject({
      method: "POST",
      url: "/auth/tokens",
      cookies: { token: targetJwt, csrfToken: targetCsrf },
      headers: { "x-csrf-token": targetCsrf },
      payload: { name: "Wildcard Token", scopes: ["*"] },
    });
    assert.equal(wildcardTokenRes.statusCode, 201);
    const wildcardApiToken = (wildcardTokenRes.json() as { token: string }).token;

    const scopedTokenRes = await app.inject({
      method: "POST",
      url: "/auth/tokens",
      cookies: { token: targetJwt, csrfToken: targetCsrf },
      headers: { "x-csrf-token": targetCsrf },
      payload: { name: "Scoped Token", scopes: [PERMISSIONS.USERS.READ] },
    });
    assert.equal(scopedTokenRes.statusCode, 201);
    const scopedApiToken = (scopedTokenRes.json() as { token: string }).token;

    // Verify all three credentials work before downgrade
    const beforeJwtRes = await app.inject({
      method: "GET",
      url: "/users",
      cookies: { token: targetJwt },
    });
    assert.equal(beforeJwtRes.statusCode, 200);

    const beforeWildcardRes = await app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${wildcardApiToken}` },
    });
    assert.equal(beforeWildcardRes.statusCode, 200);

    const beforeScopedRes = await app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${scopedApiToken}` },
    });
    assert.equal(beforeScopedRes.statusCode, 200);

    // 5. Primary admin creates a minimal role without user-management rights and downgrades target admin
    const emptyRoleRes = await app.inject({
      method: "POST",
      url: "/roles",
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { name: "restricted-guest", permissions: [PERMISSIONS.MEDIA.READ] },
    });
    assert.equal(emptyRoleRes.statusCode, 201);
    const emptyRoleId = (JSON.parse(emptyRoleRes.body) as { role: { id: string } }).role.id;

    const downgradeRes = await app.inject({
      method: "PUT",
      url: `/users/${targetUserId}`,
      cookies: { token: adminToken, csrfToken: adminCsrf },
      headers: { "x-csrf-token": adminCsrf },
      payload: { roleIds: [emptyRoleId], permissions: [] },
    });
    assert.equal(downgradeRes.statusCode, 200);

    // 6. Wildcard API token must immediately receive 403 Forbidden (never retain ["*"])
    const afterWildcardRes = await app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${wildcardApiToken}` },
    });
    assert.equal(afterWildcardRes.statusCode, 403);

    // 7. Scoped API token must immediately receive 403 Forbidden
    const afterScopedRes = await app.inject({
      method: "GET",
      url: "/users",
      headers: { authorization: `Bearer ${scopedApiToken}` },
    });
    assert.equal(afterScopedRes.statusCode, 403);

    // 8. Active JWT session must be immediately revoked (401 Unauthorized)
    const afterJwtRes = await app.inject({
      method: "GET",
      url: "/users",
      cookies: { token: targetJwt },
    });
    assert.equal(afterJwtRes.statusCode, 401);

    await app.close();
  });

  it("adversarial: a non-admin with roles:write and users:write cannot escalate to administrator over HTTP", async () => {
    const { app } = await setupTestApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    assert.equal(setupRes.statusCode, 201);
    const adminToken = setupRes.cookies.find((c) => c.name === "token")!.value;
    const adminCsrf = setupRes.cookies.find((c) => c.name === "csrfToken")!.value;
    const adminHeaders = { "x-csrf-token": adminCsrf };
    const adminCookies = { token: adminToken, csrfToken: adminCsrf };

    const managerRoleRes = await app.inject({
      method: "POST",
      url: "/roles",
      cookies: adminCookies,
      headers: adminHeaders,
      payload: {
        name: "role-manager",
        permissions: [
          PERMISSIONS.USERS.READ,
          PERMISSIONS.USERS.WRITE,
          PERMISSIONS.ROLES.READ,
          PERMISSIONS.ROLES.WRITE,
        ],
      },
    });
    assert.equal(managerRoleRes.statusCode, 201);
    const managerRoleId = (JSON.parse(managerRoleRes.body) as { role: { id: string } }).role.id;

    const managerRes = await app.inject({
      method: "POST",
      url: "/users",
      cookies: adminCookies,
      headers: adminHeaders,
      payload: {
        email: "manager@example.com",
        password: "ManagerPassword123",
        roleIds: [managerRoleId],
      },
    });
    assert.equal(managerRes.statusCode, 201);
    const managerId = (JSON.parse(managerRes.body) as { user: { id: string } }).user.id;

    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "manager@example.com", password: "ManagerPassword123" },
    });
    assert.equal(loginRes.statusCode, 200);
    const managerCookies = {
      token: loginRes.cookies.find((c) => c.name === "token")!.value,
      csrfToken: loginRes.cookies.find((c) => c.name === "csrfToken")!.value,
    };
    const managerHeaders = { "x-csrf-token": managerCookies.csrfToken };

    // The manager cannot add the wildcard to their own role
    const roleEscalation = await app.inject({
      method: "PUT",
      url: `/roles/${managerRoleId}`,
      cookies: managerCookies,
      headers: managerHeaders,
      payload: { permissions: ["*"] },
    });
    assert.equal(roleEscalation.statusCode, 403);

    // The manager cannot grant themselves the wildcard directly
    const selfEscalation = await app.inject({
      method: "PUT",
      url: `/users/${managerId}`,
      cookies: managerCookies,
      headers: managerHeaders,
      payload: { permissions: ["*"] },
    });
    assert.equal(selfEscalation.statusCode, 403);

    // The manager cannot touch the administrator account
    const adminList = await app.inject({
      method: "GET",
      url: "/users",
      cookies: managerCookies,
    });
    const adminId = (
      JSON.parse(adminList.body) as { data: { id: string; email: string }[] }
    ).data.find((u) => u.email === "admin@example.com")!.id;
    const passwordTakeover = await app.inject({
      method: "PUT",
      url: `/users/${adminId}`,
      cookies: managerCookies,
      headers: managerHeaders,
      payload: { password: "TakeoverPassword123" },
    });
    assert.equal(passwordTakeover.statusCode, 403);

    const deleteAdmin = await app.inject({
      method: "DELETE",
      url: `/users/${adminId}`,
      cookies: managerCookies,
      headers: managerHeaders,
    });
    assert.equal(deleteAdmin.statusCode, 403);

    const revokeAdminSessions = await app.inject({
      method: "POST",
      url: `/users/${adminId}/sessions/revoke-all`,
      cookies: managerCookies,
      headers: managerHeaders,
    });
    assert.equal(revokeAdminSessions.statusCode, 403);

    // The manager can neither read nor revoke the administrator's API token
    const adminTokenRes = await app.inject({
      method: "POST",
      url: "/auth/tokens",
      cookies: adminCookies,
      headers: adminHeaders,
      payload: { name: "Admin Token" },
    });
    assert.equal(adminTokenRes.statusCode, 201);
    const adminTokenId = (JSON.parse(adminTokenRes.body) as { tokenInfo: { id: string } }).tokenInfo
      .id;

    const revealAdminToken = await app.inject({
      method: "GET",
      url: `/auth/tokens/${adminTokenId}/reveal`,
      cookies: managerCookies,
    });
    assert.equal(revealAdminToken.statusCode, 403);

    const revokeAdminToken = await app.inject({
      method: "DELETE",
      url: `/auth/tokens/${adminTokenId}`,
      cookies: managerCookies,
      headers: managerHeaders,
    });
    assert.equal(revokeAdminToken.statusCode, 403);

    // The owner can still reveal their own token
    const ownerReveal = await app.inject({
      method: "GET",
      url: `/auth/tokens/${adminTokenId}/reveal`,
      cookies: adminCookies,
    });
    assert.equal(ownerReveal.statusCode, 200);

    // The original administrator is untouched and still works
    const stillAdmin = await app.inject({
      method: "GET",
      url: "/users",
      cookies: { token: adminToken },
    });
    assert.equal(stillAdmin.statusCode, 200);

    await app.close();
  });

  it("admin can revoke all sessions of a compromised user, optionally including API tokens", async () => {
    const { app } = await setupTestApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/auth/setup",
      payload: { email: "admin@example.com", password: "AdminPassword123" },
    });
    const adminCookies = {
      token: setupRes.cookies.find((c) => c.name === "token")!.value,
      csrfToken: setupRes.cookies.find((c) => c.name === "csrfToken")!.value,
    };
    const adminHeaders = { "x-csrf-token": adminCookies.csrfToken };

    const victimRes = await app.inject({
      method: "POST",
      url: "/users",
      cookies: adminCookies,
      headers: adminHeaders,
      payload: { email: "victim@example.com", password: "VictimPassword123" },
    });
    assert.equal(victimRes.statusCode, 201);
    const victimId = (JSON.parse(victimRes.body) as { user: { id: string } }).user.id;

    const loginVictim = async () => {
      const res = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: "victim@example.com", password: "VictimPassword123" },
      });
      assert.equal(res.statusCode, 200);
      return {
        token: res.cookies.find((c) => c.name === "token")!.value,
        csrfToken: res.cookies.find((c) => c.name === "csrfToken")!.value,
      };
    };
    const issueApiToken = async (cookies: { token: string; csrfToken: string }) => {
      const res = await app.inject({
        method: "POST",
        url: "/auth/tokens",
        cookies,
        headers: { "x-csrf-token": cookies.csrfToken },
        payload: { name: "Attacker Token" },
      });
      assert.equal(res.statusCode, 201);
      return (JSON.parse(res.body) as { token: string }).token;
    };
    const meStatus = async (bearer: string) =>
      (
        await app.inject({
          method: "GET",
          url: "/auth/me",
          headers: { authorization: `Bearer ${bearer}` },
        })
      ).statusCode;

    // Sessions only: the cookie session dies, the API token keeps working
    let victimCookies = await loginVictim();
    let apiToken = await issueApiToken(victimCookies);
    assert.equal(await meStatus(apiToken), 200);

    const sessionsOnly = await app.inject({
      method: "POST",
      url: `/users/${victimId}/sessions/revoke-all`,
      cookies: adminCookies,
      headers: adminHeaders,
    });
    assert.equal(sessionsOnly.statusCode, 200);
    assert.equal(
      (await app.inject({ method: "GET", url: "/auth/me", cookies: victimCookies })).statusCode,
      401,
    );
    assert.equal(await meStatus(apiToken), 200);

    // With revokeApiTokens the token dies as well
    victimCookies = await loginVictim();
    apiToken = await issueApiToken(victimCookies);
    const withTokens = await app.inject({
      method: "POST",
      url: `/users/${victimId}/sessions/revoke-all`,
      cookies: adminCookies,
      headers: adminHeaders,
      payload: { revokeApiTokens: true },
    });
    assert.equal(withTokens.statusCode, 200);
    assert.ok((JSON.parse(withTokens.body) as { apiTokensRevoked: number }).apiTokensRevoked >= 1);
    assert.equal(await meStatus(apiToken), 401);

    // The flag must be a boolean
    const invalid = await app.inject({
      method: "POST",
      url: `/users/${victimId}/sessions/revoke-all`,
      cookies: adminCookies,
      headers: adminHeaders,
      payload: { revokeApiTokens: "yes" },
    });
    assert.equal(invalid.statusCode, 400);

    await app.close();
  });
});
