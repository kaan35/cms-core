import type { FindOptions, ICollection, IDatabase } from "@cms/core";
import { createInMemoryDb } from "@cms/core/testing";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuditLogRepository, buildAuditSearchQuery } from "./auditLogRepository.js";

describe("AuditLogRepository", () => {
  it("creates and paginates audit log entries", async () => {
    const db = createInMemoryDb();
    const repo = new AuditLogRepository(db);

    const doc1 = await repo.create({
      event: "user.created",
      actorId: "admin-1",
      data: { email: "user@example.com" },
    });

    assert.ok(doc1.id);
    assert.equal(doc1.event, "user.created");
    assert.equal(doc1.actorId, "admin-1");

    await repo.create({
      event: "plugin.toggled",
      actorId: "admin-1",
      data: { name: "plugin-media", enabled: false },
    });

    const count = await repo.count();
    assert.equal(count, 2);

    const page1 = await repo.list(0, 1);
    assert.equal(page1.length, 1);

    const page2 = await repo.list(1, 1);
    assert.equal(page2.length, 1);
    assert.notEqual(page1[0]?.id, page2[0]?.id);
  });

  it("pushes search, sort, skip, and limit to the database without full-collection scans", async () => {
    const baseDb = createInMemoryDb();
    const findCalls: Array<{
      filter: Record<string, unknown> | undefined;
      options: FindOptions | undefined;
    }> = [];
    const countCalls: Array<Record<string, unknown> | undefined> = [];

    const spyDb: IDatabase = {
      collection<T extends Record<string, unknown>>(name: string): ICollection<T> {
        const inner = baseDb.collection<T>(name);
        return {
          insertOne: (doc) => inner.insertOne(doc),
          insertMany: (docs) => inner.insertMany(docs),
          findOne: (filter) => inner.findOne(filter),
          find: (filter?: Record<string, unknown>, options?: FindOptions) => {
            findCalls.push({ filter, options });
            return inner.find(filter, options);
          },
          updateOne: (filter, update, options) => inner.updateOne(filter, update, options),
          updateMany: (filter, update, options) => inner.updateMany(filter, update, options),
          deleteOne: (filter) => inner.deleteOne(filter),
          deleteMany: (filter) => inner.deleteMany(filter),
          countDocuments: (filter?: Record<string, unknown>) => {
            countCalls.push(filter);
            return inner.countDocuments(filter);
          },
          createIndex: (spec, options) => inner.createIndex(spec, options),
          dropIndex: (spec) => inner.dropIndex(spec),
        };
      },
      isAlive: () => baseDb.isAlive(),
      connect: () => baseDb.connect(),
      disconnect: () => baseDb.disconnect(),
    };

    const repo = new AuditLogRepository(spyDb);
    await repo.create({
      event: "mcp.tool_executed",
      actorId: "agent-1",
      actorType: "agent",
      data: { toolName: "list_pages", tokenName: "Copilot" },
    });

    const listResults = await repo.list(10, 25, "mcp:list_pages", undefined, {
      actorType: "agent",
    });
    assert.equal(listResults.length, 0);
    assert.equal(findCalls.length, 1);
    assert.ok(findCalls[0]?.filter && Object.keys(findCalls[0].filter).length > 0);
    assert.deepEqual(findCalls[0]?.options, {
      sort: { createdAt: -1 },
      skip: 10,
      limit: 25,
    });

    const total = await repo.count("mcp:list_pages", undefined, { actorType: "agent" });
    assert.equal(total, 1);
    assert.equal(findCalls.length, 1, "count() must never call collection.find()");
    assert.equal(countCalls.length, 1);
    assert.ok(countCalls[0] && Object.keys(countCalls[0]).length > 0);
  });

  it("filters audit logs by query including colon prefixes and synthesized tool badges", async () => {
    const db = createInMemoryDb();
    const repo = new AuditLogRepository(db);

    await repo.create({
      event: "mcp.tool_executed",
      actorId: "agent-1",
      actorType: "agent",
      tokenId: "tok-abc",
      data: {
        tool: "list_pages",
        durationMs: 12,
        status: "success",
        tokenName: "Copilot Agent",
      },
    });

    await repo.create({
      event: "blog.post_created",
      actorId: "user-1",
      actorType: "user",
      data: { title: "Hello World", userEmail: "author@example.com" },
    });

    const mcpSearch = await repo.list(0, 50, "mcp");
    assert.equal(mcpSearch.length, 1);

    const mcpColonSearch = await repo.list(0, 50, "mcp:");
    assert.equal(mcpColonSearch.length, 1);
    assert.equal(mcpColonSearch[0]?.event, "mcp.tool_executed");

    const toolBadgeSearch = await repo.list(0, 50, "mcp:list_pages");
    assert.equal(toolBadgeSearch.length, 1);

    const dotBadgeSearch = await repo.list(0, 50, "mcp.list_pages");
    assert.equal(dotBadgeSearch.length, 1);

    const rawToolSearch = await repo.list(0, 50, "list_pages");
    assert.equal(rawToolSearch.length, 1);

    const actorTypeSearch = await repo.list(0, 50, "agent");
    assert.equal(actorTypeSearch.length, 1);

    const tokenNameSearch = await repo.list(0, 50, "copilot");
    assert.equal(tokenNameSearch.length, 1);

    const userEmailSearch = await repo.list(0, 50, "author@example.com");
    assert.equal(userEmailSearch.length, 1);

    const nonExistent = await repo.list(0, 50, "nonexistent");
    assert.equal(nonExistent.length, 0);

    const countMcpColon = await repo.count("mcp:");
    assert.equal(countMcpColon, 1);
  });

  it("filters audit logs via AuditLogSearchContext for resolved actor IDs and token IDs", async () => {
    const db = createInMemoryDb();
    const repo = new AuditLogRepository(db);

    await repo.create({
      event: "mcp.tool_executed",
      actorId: "user-uuid-1",
      actorType: "agent",
      tokenId: "api-token:tok-uuid-test1",
      data: { tool: "get_form_submissions" },
    });

    await repo.create({
      event: "user.updated",
      actorId: "user-uuid-admin",
      actorType: "user",
    });

    const test1Context = {
      matchedTokenIds: new Set(["tok-uuid-test1", "api-token:tok-uuid-test1"]),
    };
    const test1Results = await repo.list(0, 50, "test 1", test1Context);
    assert.equal(test1Results.length, 1);
    assert.equal(test1Results[0]?.tokenId, "api-token:tok-uuid-test1");

    const test1Count = await repo.count("test 1", test1Context);
    assert.equal(test1Count, 1);

    const adminContext = {
      matchedActorIds: new Set(["user-uuid-admin"]),
    };
    const adminResults = await repo.list(0, 50, "admin@test.com", adminContext);
    assert.equal(adminResults.length, 1);
    assert.equal(adminResults[0]?.actorId, "user-uuid-admin");
  });

  it("filters audit logs by ISO date prefix (YYYY-MM-DD) at the database level", async () => {
    const db = createInMemoryDb();
    const repo = new AuditLogRepository(db);

    const doc = await repo.create({
      event: "blog.updated",
      actorId: "admin-1",
      actorType: "user",
    });

    const knownDate = new Date("2026-10-18T21:44:00.000Z");
    await db
      .collection("cms_audit_log")
      .updateOne({ id: doc.id }, { $set: { createdAt: knownDate } });

    const matched = await repo.list(0, 50, "2026-10-18");
    assert.equal(matched.length, 1);
    assert.equal(matched[0]?.event, "blog.updated");

    const matchedCount = await repo.count("2026-10-18");
    assert.equal(matchedCount, 1);

    const otherDay = await repo.list(0, 50, "2026-10-19");
    assert.equal(otherDay.length, 0);
  });

  it("filters audit logs using DB-level structured filter options and combined search", async () => {
    const db = createInMemoryDb();
    const repo = new AuditLogRepository(db);

    const docUser = await repo.create({
      event: "blog.post_created",
      actorId: "user-1",
      actorType: "user",
      status: "success",
      data: { title: "Hello World" },
    });

    const docAgent1 = await repo.create({
      event: "mcp.tool_executed",
      actorId: "agent-1",
      actorType: "agent",
      tokenId: "api-token:tok-agent-1",
      status: "success",
      data: { toolName: "list_pages" },
    });

    const docAgent2 = await repo.create({
      event: "mcp.tool_executed",
      actorId: "agent-2",
      actorType: "agent",
      tokenId: "tok-agent-2",
      status: "access_denied",
      data: { tool: "delete_page" },
    });

    const docSystem = await repo.create({
      event: "system.backup_failed",
      actorId: "system-cron",
      actorType: "system",
      status: "error",
      data: { reason: "disk full" },
    });

    const byActor = await repo.list(0, 50, undefined, undefined, { actorId: "user-1" });
    assert.equal(byActor.length, 1);
    assert.equal(byActor[0]?.id, docUser.id);

    const byActorType = await repo.list(0, 50, undefined, undefined, { actorType: "agent" });
    assert.equal(byActorType.length, 2);

    const byTokenClean = await repo.list(0, 50, undefined, undefined, { tokenId: "tok-agent-1" });
    assert.equal(byTokenClean.length, 1);
    assert.equal(byTokenClean[0]?.id, docAgent1.id);

    const byTokenPrefixed = await repo.list(0, 50, undefined, undefined, {
      tokenId: "api-token:tok-agent-2",
    });
    assert.equal(byTokenPrefixed.length, 1);
    assert.equal(byTokenPrefixed[0]?.id, docAgent2.id);

    const byStatusDenied = await repo.list(0, 50, undefined, undefined, {
      status: "access_denied",
    });
    assert.equal(byStatusDenied.length, 1);
    assert.equal(byStatusDenied[0]?.id, docAgent2.id);

    const byStatusError = await repo.list(0, 50, undefined, undefined, { status: "error" });
    assert.equal(byStatusError.length, 1);
    assert.equal(byStatusError[0]?.id, docSystem.id);

    const byTool1 = await repo.list(0, 50, undefined, undefined, { toolName: "list_pages" });
    assert.equal(byTool1.length, 1);
    assert.equal(byTool1[0]?.id, docAgent1.id);

    const byTool2 = await repo.list(0, 50, undefined, undefined, { toolName: "delete_page" });
    assert.equal(byTool2.length, 1);
    assert.equal(byTool2[0]?.id, docAgent2.id);

    const byEvent = await repo.list(0, 50, undefined, undefined, { event: "system.backup_failed" });
    assert.equal(byEvent.length, 1);
    assert.equal(byEvent[0]?.id, docSystem.id);

    const countAgents = await repo.count(undefined, undefined, { actorType: "agent" });
    assert.equal(countAgents, 2);

    const countErrors = await repo.count(undefined, undefined, { status: "error" });
    assert.equal(countErrors, 1);

    const searchWithFilter = await repo.list(0, 50, "list_pages", undefined, {
      actorType: "agent",
    });
    assert.equal(searchWithFilter.length, 1);
    assert.equal(searchWithFilter[0]?.id, docAgent1.id);

    const searchCountWithFilter = await repo.count("list_pages", undefined, { actorType: "agent" });
    assert.equal(searchCountWithFilter, 1);

    const compoundResults = await repo.list(0, 50, undefined, undefined, {
      actorId: "agent-2",
      status: "access_denied",
    });
    assert.equal(compoundResults.length, 1);
    assert.equal(compoundResults[0]?.id, docAgent2.id);

    const nonMatchingCompound = await repo.list(0, 50, undefined, undefined, {
      actorId: "user-1",
      status: "access_denied",
    });
    assert.equal(nonMatchingCompound.length, 0);

    // Verify buildAuditSearchQuery returns $and when both baseFilter and search are provided
    const combinedQuery = buildAuditSearchQuery("list_pages", undefined, { actorType: "agent" });
    assert.ok(Array.isArray(combinedQuery["$and"]));
  });
});
