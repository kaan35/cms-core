import { ForbiddenError } from "@cms/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVerifyCsrfMiddleware } from "./verifyCsrf.js";

interface MockRequestInit {
  method: string;
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | string[] | undefined>;
}

function createMockRequest(init: MockRequestInit): FastifyRequest {
  return {
    method: init.method,
    cookies: init.cookies,
    headers: init.headers ?? {},
  } as unknown as FastifyRequest;
}

const mockReply = {} as unknown as FastifyReply;

function isForbiddenError(err: unknown): boolean {
  return err instanceof ForbiddenError && err.statusCode === 403;
}

describe("createVerifyCsrfMiddleware", () => {
  it("rejects POST when request.cookies is undefined and header is missing", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({ method: "POST" });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects POST when request.cookies is empty and header is missing", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({ method: "POST", cookies: {} });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects when CSRF cookie is present but x-csrf-token header is missing", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({
      method: "POST",
      cookies: { csrfToken: "valid-token-value" },
    });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects when x-csrf-token header is present but CSRF cookie is missing", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({
      method: "POST",
      cookies: {},
      headers: { "x-csrf-token": "valid-token-value" },
    });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects when cookie and header have different byte lengths", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({
      method: "POST",
      cookies: { csrfToken: "short-token" },
      headers: { "x-csrf-token": "much-longer-token-value" },
    });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects when cookie and header have identical byte length but different values", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({
      method: "POST",
      cookies: { csrfToken: "aaaa-bbbb-cccc-dddd" },
      headers: { "x-csrf-token": "aaaa-bbbb-cccc-ddde" },
    });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects when x-csrf-token header is an array", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const request = createMockRequest({
      method: "POST",
      cookies: { csrfToken: "valid-token-value" },
      headers: { "x-csrf-token": ["valid-token-value", "extra-token"] },
    });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("rejects unprefixed csrfToken cookie when cookiePrefix is configured", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware("atlas_");
    const request = createMockRequest({
      method: "POST",
      cookies: { csrfToken: "valid-token-value" },
      headers: { "x-csrf-token": "valid-token-value" },
    });

    await assert.rejects(() => verifyCsrf(request, mockReply), isForbiddenError);
  });

  it("allows safe methods (GET, HEAD, OPTIONS) without cookie or header", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();

    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const request = createMockRequest({ method });
      await assert.doesNotReject(() => verifyCsrf(request, mockReply));
    }
  });

  it("allows POST, PUT, and DELETE when cookie and x-csrf-token or x-xsrf-token match", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware();
    const token = "matching-csrf-token-1234";

    await assert.doesNotReject(() =>
      verifyCsrf(
        createMockRequest({
          method: "POST",
          cookies: { csrfToken: token },
          headers: { "x-csrf-token": token },
        }),
        mockReply,
      ),
    );

    await assert.doesNotReject(() =>
      verifyCsrf(
        createMockRequest({
          method: "PUT",
          cookies: { csrfToken: token },
          headers: { "x-xsrf-token": token },
        }),
        mockReply,
      ),
    );

    await assert.doesNotReject(() =>
      verifyCsrf(
        createMockRequest({
          method: "DELETE",
          cookies: { csrfToken: token },
          headers: { "x-csrf-token": token },
        }),
        mockReply,
      ),
    );
  });

  it("allows POST when cookiePrefix is configured and the prefixed cookie matches x-csrf-token", async () => {
    const verifyCsrf = createVerifyCsrfMiddleware("atlas_");
    const token = "prefixed-csrf-token-5678";
    const request = createMockRequest({
      method: "POST",
      cookies: { atlas_csrfToken: token },
      headers: { "x-csrf-token": token },
    });

    await assert.doesNotReject(() => verifyCsrf(request, mockReply));
  });
});
