import type { ICollection, IDatabase } from "@cms/core";
import { randomUUID } from "node:crypto";

export interface AuditLogDoc extends Record<string, unknown> {
  id: string;
  event: string;
  actorId?: string;
  actorType?: "user" | "agent" | "system";
  tokenId?: string;
  status?: "success" | "access_denied" | "error";
  data?: Record<string, unknown>;
  createdAt: Date;
}

export interface AuditLogFilterOptions {
  actorId?: string | undefined;
  actorType?: "user" | "agent" | "system" | undefined;
  tokenId?: string | undefined;
  status?: "success" | "access_denied" | "error" | undefined;
  toolName?: string | undefined;
  event?: string | undefined;
}

export interface AuditLogSearchContext {
  matchedActorIds?: Set<string> | undefined;
  matchedTokenIds?: Set<string> | undefined;
  timeZone?: string | undefined;
  dateFormatters?: Intl.DateTimeFormat[] | undefined;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildDbFilter(filter?: AuditLogFilterOptions): Record<string, unknown> {
  if (!filter) return {};
  const dbFilter: Record<string, unknown> = {};
  const orClauses: Record<string, unknown>[] = [];

  if (filter.actorId) {
    dbFilter["actorId"] = filter.actorId;
  }
  if (filter.actorType) {
    dbFilter["actorType"] = filter.actorType;
  }
  if (filter.event) {
    dbFilter["event"] = filter.event;
  }
  if (filter.status) {
    orClauses.push({
      $or: [{ status: filter.status }, { "data.status": filter.status }],
    });
  }
  if (filter.tokenId) {
    const cleanTokenId = filter.tokenId.replace(/^api-token:/, "");
    orClauses.push({
      $or: [{ tokenId: cleanTokenId }, { tokenId: `api-token:${cleanTokenId}` }],
    });
  }
  if (filter.toolName) {
    orClauses.push({
      $or: [{ "data.toolName": filter.toolName }, { "data.tool": filter.toolName }],
    });
  }

  if (orClauses.length === 0) {
    return dbFilter;
  }

  if (Object.keys(dbFilter).length === 0) {
    return orClauses.length === 1 ? orClauses[0]! : { $and: orClauses };
  }

  const andClauses: Record<string, unknown>[] = [
    ...Object.entries(dbFilter).map(([k, v]) => ({ [k]: v })),
    ...orClauses,
  ];
  return { $and: andClauses };
}

export function buildAuditSearchQuery(
  search?: string,
  context?: AuditLogSearchContext,
  filter?: AuditLogFilterOptions,
): Record<string, unknown> {
  const baseFilter = buildDbFilter(filter);
  if (!search || !search.trim()) {
    return baseFilter;
  }

  const q = search.trim();
  const escaped = escapeRegex(q);
  const regexCondition = { $regex: escaped, $options: "i" };

  const searchOrClauses: Record<string, unknown>[] = [
    { event: regexCondition },
    { actorType: regexCondition },
    { actorId: regexCondition },
    { tokenId: regexCondition },
    { status: regexCondition },
    { "data.toolName": regexCondition },
    { "data.tool": regexCondition },
    { "data.tokenName": regexCondition },
    { "data.tokenPrefix": regexCondition },
    { "data.userEmail": regexCondition },
    { "data.email": regexCondition },
    { "data.slug": regexCondition },
    { "data.title": regexCondition },
    { "data.name": regexCondition },
    { "data.error": regexCondition },
    { "data.requiredScope": regexCondition },
    { "data.reason": regexCondition },
  ];

  // Delimiter normalization (":" vs ".") and synthesized MCP badge prefix ("mcp:tool" / "mcp.tool")
  if (q.includes(":")) {
    const dotNormalized = escapeRegex(q.replace(/:/g, "."));
    searchOrClauses.push({ event: { $regex: dotNormalized, $options: "i" } });
  }

  const lowerQ = q.toLowerCase();
  if (lowerQ.startsWith("mcp:") || lowerQ.startsWith("mcp.")) {
    const toolSuffix = q.slice(4).trim();
    if (toolSuffix.length > 0) {
      const escapedSuffix = escapeRegex(toolSuffix);
      searchOrClauses.push({ "data.toolName": { $regex: escapedSuffix, $options: "i" } });
      searchOrClauses.push({ "data.tool": { $regex: escapedSuffix, $options: "i" } });
    }
  }

  // Reverse-lookup context matches
  if (context?.matchedActorIds && context.matchedActorIds.size > 0) {
    searchOrClauses.push({ actorId: { $in: Array.from(context.matchedActorIds) } });
  }
  if (context?.matchedTokenIds && context.matchedTokenIds.size > 0) {
    searchOrClauses.push({ tokenId: { $in: Array.from(context.matchedTokenIds) } });
  }

  // ISO date prefix support (YYYY-MM-DD)
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) {
    const start = new Date(`${q}T00:00:00.000Z`);
    const end = new Date(`${q}T23:59:59.999Z`);
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())) {
      searchOrClauses.push({ createdAt: { $gte: start, $lte: end } });
    }
  }

  if (Object.keys(baseFilter).length === 0) {
    return { $or: searchOrClauses };
  }

  return { $and: [baseFilter, { $or: searchOrClauses }] };
}

export class AuditLogRepository {
  private readonly collection: ICollection<AuditLogDoc>;

  constructor(db: IDatabase) {
    this.collection = db.collection<AuditLogDoc>("cms_audit_log");
  }

  async create(entry: {
    event: string;
    actorId?: string;
    actorType?: "user" | "agent" | "system";
    tokenId?: string;
    status?: "success" | "access_denied" | "error";
    data?: Record<string, unknown>;
  }): Promise<AuditLogDoc> {
    const doc: AuditLogDoc = {
      id: randomUUID(),
      event: entry.event,
      ...(entry.actorId ? { actorId: entry.actorId } : {}),
      ...(entry.actorType ? { actorType: entry.actorType } : {}),
      ...(entry.tokenId ? { tokenId: entry.tokenId } : {}),
      ...(entry.status ? { status: entry.status } : {}),
      ...(entry.data ? { data: entry.data } : {}),
      createdAt: new Date(),
    };
    await this.collection.insertOne(doc);
    return doc;
  }

  async list(
    skip = 0,
    limit = 50,
    search?: string,
    context?: AuditLogSearchContext,
    filter?: AuditLogFilterOptions,
  ): Promise<AuditLogDoc[]> {
    const query = buildAuditSearchQuery(search, context, filter);
    return this.collection.find(query, { sort: { createdAt: -1 }, skip, limit });
  }

  async count(
    search?: string,
    context?: AuditLogSearchContext,
    filter?: AuditLogFilterOptions,
  ): Promise<number> {
    const query = buildAuditSearchQuery(search, context, filter);
    return this.collection.countDocuments(query);
  }
}
