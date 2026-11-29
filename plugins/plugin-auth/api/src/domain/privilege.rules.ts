import { hasPermission } from "./permission.rules.js";

export const WILDCARD_PERMISSION = "*";

/**
 * The identity performing a privileged mutation. `permissions` are the actor's
 * effective permissions for the current request; for API tokens they are already
 * narrowed to the token's scopes.
 */
export interface PermissionActor {
  readonly id: string;
  readonly permissions: readonly string[];
}

export function findUncoveredPermissions(
  actorPermissions: readonly string[],
  required: readonly string[],
): string[] {
  const held = [...actorPermissions];
  return required.filter((permission) => !hasPermission(held, permission));
}

export function permissionsCover(
  actorPermissions: readonly string[],
  required: readonly string[],
): boolean {
  return findUncoveredPermissions(actorPermissions, required).length === 0;
}

export function mergeEffectivePermissions(
  directPermissions: readonly string[] | undefined,
  rolePermissions: readonly (readonly string[])[],
): string[] {
  return Array.from(new Set([...(directPermissions ?? []), ...rolePermissions.flat()]));
}

export function holdsWildcard(permissions: readonly string[]): boolean {
  return permissions.includes(WILDCARD_PERMISSION);
}

export function samePermissionSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((permission) => right.has(permission));
}
