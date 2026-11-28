"use client";

import useSWR from "swr";
import { api, ApiError } from "../lib/api-client";

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  name?: string;
  permissions?: string[];
}

export type LogoutCleanupHandler = () => void | Promise<void>;

const logoutCleanupHandlers = new Set<LogoutCleanupHandler>();
const LOGOUT_CLEANUP_TIMEOUT_MS = 1500;

export function registerLogoutCleanup(handler: LogoutCleanupHandler): () => void {
  logoutCleanupHandlers.add(handler);
  return () => {
    logoutCleanupHandlers.delete(handler);
  };
}

async function runLogoutCleanups(): Promise<void> {
  if (logoutCleanupHandlers.size === 0) return;
  const tasks = Array.from(logoutCleanupHandlers).map((handler) => {
    try {
      return Promise.resolve(handler());
    } catch {
      return Promise.resolve();
    }
  });
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise<void>((resolve) => {
      setTimeout(resolve, LOGOUT_CLEANUP_TIMEOUT_MS);
    }),
  ]);
}

export function useAuth() {
  const { data, error, isLoading, mutate } = useSWR<{ user: AuthUser } | null>(
    "/api/auth/me",
    async (url: string) => {
      try {
        return await api.get<{ user: AuthUser }>(url);
      } catch (err: unknown) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          return null;
        }
        throw err;
      }
    },
    {
      revalidateOnMount: false,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      shouldRetryOnError: false,
      dedupingInterval: 5000,
    },
  );

  const user = data?.user ?? null;
  const isAuthenticated = !!user;

  const logout = async () => {
    try {
      await api.post("/auth/logout");
    } catch {
      // ignore
    } finally {
      await runLogoutCleanups();
      await mutate(null, false);
      if (typeof window !== "undefined") {
        window.location.href = "/login";
      }
    }
  };

  return {
    user,
    isAuthenticated,
    isLoading,
    error,
    mutate,
    logout,
  };
}
