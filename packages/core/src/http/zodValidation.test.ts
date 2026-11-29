import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { z } from "zod";
import { ValidationError } from "../errors/AppError.js";
import { registerZodValidation } from "./zodValidation.js";

const BodySchema = z.object({
  name: z.string().min(1).max(10),
  count: z.coerce.number().int().default(1),
});

function buildApp() {
  const app = Fastify();
  registerZodValidation(app);
  app.setErrorHandler((error: Error, _request, reply) => {
    const status = error instanceof ValidationError ? 400 : 500;
    void reply.status(status).send({ error: error.message });
  });
  app.post("/items", { schema: { body: BodySchema } }, async (request) => ({
    body: request.body,
  }));
  return app;
}

describe("registerZodValidation", () => {
  it("rejects a body that violates the route schema", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/items",
      payload: { name: "way-too-long-name" },
    });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().error, /Invalid body/);
  });

  it("rejects a body with a missing required field", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "POST", url: "/items", payload: {} });
    assert.equal(res.statusCode, 400);
  });

  it("passes the parsed and defaulted body to the handler", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/items",
      payload: { name: "ok", count: "3" },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().body, { name: "ok", count: 3 });
  });

  it("strips fields the schema does not declare", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/items",
      payload: { name: "ok", isAdmin: true },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().body, { name: "ok", count: 1 });
  });
});
