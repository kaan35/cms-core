import type { CoreServices } from "@cms/core";
import type { FastifyInstance } from "fastify";
import { ApiTokenController } from "./controllers/ApiTokenController.js";
import { AuthController } from "./controllers/AuthController.js";
import { RoleController } from "./controllers/RoleController.js";
import { UserController } from "./controllers/UserController.js";
import { createAuthenticateMiddleware } from "./middleware/authenticate.js";
import { createCheckPermissionMiddleware } from "./middleware/checkPermission.js";
import { createVerifyCsrfMiddleware } from "./middleware/verifyCsrf.js";
import { ApiTokensRepository } from "./repositories/apiTokensRepository.js";
import { RolesRepository } from "./repositories/rolesRepository.js";
import { SessionsRepository } from "./repositories/sessionsRepository.js";
import { UsersRepository } from "./repositories/usersRepository.js";
import { ApiTokenService } from "./services/ApiTokenService.js";
import { AuthService } from "./services/AuthService.js";
import { RoleService } from "./services/RoleService.js";
import { UserService } from "./services/UserService.js";
import { deriveTokenKey } from "./services/tokenCipher.js";
import { SessionService } from "./sessionService.js";

// Services & Controllers
export { ApiTokenController } from "./controllers/ApiTokenController.js";
export { AuthController } from "./controllers/AuthController.js";
export { RoleController } from "./controllers/RoleController.js";
export { UserController } from "./controllers/UserController.js";
export { ApiTokenService } from "./services/ApiTokenService.js";
export type { ApiTokenInfo } from "./services/ApiTokenService.js";
export { AuthService } from "./services/AuthService.js";
export type { AuthResult } from "./services/AuthService.js";
export { RoleService } from "./services/RoleService.js";
export { UserService } from "./services/UserService.js";
export { decryptTokenString, deriveTokenKey, encryptTokenString } from "./services/tokenCipher.js";

// Domain & Rules
export {
  ApiTokenInfoSchema,
  ApiTokenListResponseSchema,
  ApiTokensQuerySchema,
  AuthIdParamSchema,
  AuthSessionResponseSchema,
  CreateApiTokenResponseSchema,
  CreateApiTokenSchema,
  CreateRoleSchema,
  CreateUserSchema,
  EmailSchema,
  LoginSchema,
  OkResponseSchema,
  PasswordSchema,
  RegisterSchema,
  RevealApiTokenResponseSchema,
  RevokeCountResponseSchema,
  RoleDocSchema,
  RoleListResponseSchema,
  RoleSingleResponseSchema,
  RolesQuerySchema,
  SessionInfoSchema,
  SessionsListResponseSchema,
  SessionsQuerySchema,
  SetupSchema,
  SetupStatusResponseSchema,
  UpdateAuthSettingsSchema,
  UpdateRoleSchema,
  UpdateUserSchema,
  UserDocSchema,
  UserListResponseSchema,
  UserSessionParamSchema,
  UserSingleResponseSchema,
  UsersQuerySchema,
  validateCreateApiToken,
  validateCreateRole,
  validateCreateUser,
  validateLogin,
  validateRegister,
  validateSetup,
  validateUpdateAuthSettings,
  validateUpdateRole,
  validateUpdateUser,
} from "./domain/auth.rules.js";
export type {
  ApiTokensQuery,
  AuthIdParam,
  CreateApiTokenInput,
  CreateRoleInput,
  CreateUserInput,
  LoginInput,
  RegisterInput,
  RolesQuery,
  SessionsQuery,
  SetupInput,
  UpdateAuthSettingsInput,
  UpdateRoleInput,
  UpdateUserInput,
  UserSessionParam,
  UsersQuery,
  UserStats,
  RoleStats,
  ApiTokenStats,
} from "./domain/auth.rules.js";
export {
  getDefaultPasswordMinLength,
  getDefaultSaltRounds,
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
} from "./domain/password.rules.js";
export { ADMIN_ROLE_NAME, AUTH_PERMISSIONS, hasPermission } from "./domain/permission.rules.js";

// Repositories & Migrations
export { initAuthMigration } from "./migrations/202601010000_init_auth.js";
export { seedDefaultRolesMigration } from "./migrations/202608160001_seed_default_roles.js";
export { ApiTokensRepository } from "./repositories/apiTokensRepository.js";
export type { ApiTokenDoc } from "./repositories/apiTokensRepository.js";
export { RolesRepository } from "./repositories/rolesRepository.js";
export type { RoleDoc } from "./repositories/rolesRepository.js";
export { SessionsRepository } from "./repositories/sessionsRepository.js";
export type { SessionDoc } from "./repositories/sessionsRepository.js";
export { UsersRepository } from "./repositories/usersRepository.js";
export type { UserDoc } from "./repositories/usersRepository.js";
export { SessionService, type ISessionInfo, type ISessionService } from "./sessionService.js";

async function ensureDefaultSystemRoles(rolesRepo: RolesRepository): Promise<void> {
  const defaults = [
    {
      name: "admin",
      description: "Full platform administrative access across all system entities and settings",
      permissions: ["*"],
      isSystem: true,
    },
    {
      name: "editor",
      description: "Content management permissions for pages, blog posts, forms, and media assets",
      permissions: [
        "pages:read:draft",
        "pages:write",
        "blog:read:draft",
        "blog:write",
        "forms:read",
        "forms:write",
        "media:read",
        "media:write",
      ],
      isSystem: true,
    },
    {
      name: "user",
      description: "Standard member profile with basic authenticated member access",
      permissions: [],
      isSystem: true,
    },
  ];

  for (const def of defaults) {
    const existing = await rolesRepo.findByName(def.name);
    if (!existing) {
      await rolesRepo.create(def);
    } else if (!existing.description || existing.isSystem === undefined) {
      await rolesRepo.update(existing.id, {
        description: existing.description || def.description,
        isSystem: true,
      });
    }
  }
}

export async function registerAuthPlugin(
  app: FastifyInstance,
  services: CoreServices,
): Promise<void> {
  const { db, logger, config, hooks, settings } = services;

  const usersRepo = new UsersRepository(db);
  const rolesRepo = new RolesRepository(db);
  const sessionsRepo = new SessionsRepository(db);
  const apiTokensRepo = new ApiTokensRepository(db);

  await ensureDefaultSystemRoles(rolesRepo);

  const jwtSecret = config.getOrDefault("JWT_SECRET", "") || process.env["JWT_SECRET"] || "";

  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("JWT_SECRET is required and must be at least 32 characters long. Boot failed.");
  }
  const isProduction = config.getOrDefault("NODE_ENV", "development") === "production";
  const saltRounds = config.getInt("BCRYPT_SALT_ROUNDS", 12);
  const passwordMinLength = config.getInt("PASSWORD_MIN_LENGTH", 8);
  const sessionTtlHours = config.getInt("SESSION_TTL_HOURS", 24);
  const slideThresholdMinutes = config.getInt("SESSION_SLIDE_THRESHOLD_MINUTES", 15);
  const setupEnabled = config.getBoolean("SETUP_ENABLED", true);
  const cookiePrefix = config.getOrDefault("COOKIE_PREFIX", "");

  const sessionService = new SessionService(
    sessionsRepo,
    jwtSecret,
    logger,
    sessionTtlHours,
    slideThresholdMinutes,
    hooks,
  );

  const tokenSecret =
    config.getOrDefault("TOKEN_ENCRYPTION_SECRET", "") ||
    process.env["TOKEN_ENCRYPTION_SECRET"] ||
    "";
  if (!tokenSecret || tokenSecret.length < 32) {
    throw new Error(
      "TOKEN_ENCRYPTION_SECRET is required and must be at least 32 characters long. Boot failed.",
    );
  }
  const vaultSecret = config.getOrDefault("VAULT_SECRET", "") || process.env["VAULT_SECRET"] || "";
  if (tokenSecret === jwtSecret || (vaultSecret && tokenSecret === vaultSecret)) {
    throw new Error(
      "TOKEN_ENCRYPTION_SECRET must be cryptographically independent from JWT_SECRET and VAULT_SECRET. Boot failed.",
    );
  }
  const tokenEncryptionKey = deriveTokenKey(tokenSecret);
  const apiTokenPrefix = config.getOrDefault("API_TOKEN_PREFIX", "cms_token_");
  const apiTokenService = new ApiTokenService(
    apiTokensRepo,
    tokenEncryptionKey,
    apiTokenPrefix,
    services.cache,
  );

  const authenticate = createAuthenticateMiddleware(
    sessionService,
    usersRepo,
    rolesRepo,
    cookiePrefix,
    apiTokenService,
  );
  const checkPermission = createCheckPermissionMiddleware();
  const verifyCsrf = createVerifyCsrfMiddleware(cookiePrefix);

  const customApp = app as unknown as {
    setAuthMiddlewares?: (middlewares: Record<string, unknown>) => void;
  };
  if (typeof customApp.setAuthMiddlewares === "function") {
    customApp.setAuthMiddlewares({ authenticate, checkPermission, verifyCsrf });
  } else {
    if (app.hasDecorator("authenticate")) {
      app.authenticate = authenticate;
    } else {
      app.decorate("authenticate", authenticate);
    }

    if (app.hasDecorator("checkPermission")) {
      app.checkPermission = checkPermission;
    } else {
      app.decorate("checkPermission", checkPermission);
    }

    if (app.hasDecorator("verifyCsrf")) {
      app.verifyCsrf = verifyCsrf;
    } else {
      app.decorate("verifyCsrf", verifyCsrf);
    }
  }

  const cookieDomain = config.getOrDefault("COOKIE_DOMAIN", "") || undefined;
  const cookieSameSiteRaw = config.getOrDefault("COOKIE_SAME_SITE", "lax");
  const cookieSameSite = (
    ["lax", "strict", "none"].includes(cookieSameSiteRaw) ? cookieSameSiteRaw : "lax"
  ) as "lax" | "strict" | "none";
  const cookieSecure =
    config.getOrDefault("COOKIE_SECURE", "") !== ""
      ? config.getBoolean("COOKIE_SECURE", false)
      : isProduction;

  const authService = new AuthService(
    usersRepo,
    rolesRepo,
    sessionsRepo,
    sessionService,
    settings,
    hooks,
    logger,
    saltRounds,
    passwordMinLength,
    setupEnabled,
  );
  const userService = new UserService(
    usersRepo,
    rolesRepo,
    sessionsRepo,
    hooks,
    logger,
    saltRounds,
    apiTokensRepo,
    services.cache,
  );
  const roleService = new RoleService(rolesRepo, usersRepo, hooks, logger);

  const authController = new AuthController(
    authService,
    isProduction,
    cookieDomain,
    cookieSameSite,
    cookieSecure,
    cookiePrefix,
  );
  const userController = new UserController(userService, sessionService);
  const roleController = new RoleController(roleService);
  const apiTokenController = new ApiTokenController(apiTokenService);

  const registerRateLimitMax = config.getInt("RATE_LIMIT_REGISTER_MAX", 10);
  const registerRateLimitWindow = config.getOrDefault(
    "RATE_LIMIT_REGISTER_TIME_WINDOW",
    "1 minute",
  );
  const loginRateLimitMax = config.getInt("RATE_LIMIT_LOGIN_MAX", 5);
  const loginRateLimitWindow = config.getOrDefault("RATE_LIMIT_LOGIN_TIME_WINDOW", "1 minute");

  const { registerAuthRoutes } = await import("./routes.js");
  registerAuthRoutes(
    app,
    {
      auth: authController,
      user: userController,
      role: roleController,
      apiToken: apiTokenController,
    },
    {
      registerRateLimitMax,
      registerRateLimitWindow,
      loginRateLimitMax,
      loginRateLimitWindow,
    },
  );
}
