import { DuplicateKeyError } from "../errors/AppError.js";
import type {
  CreateIndexOptions,
  FindOptions,
  ICollection,
  IDatabase,
  UpdateOptions,
} from "../index.js";

export class InMemoryCollection<T extends Record<string, unknown>> implements ICollection<T> {
  private readonly docs: T[] = [];
  private readonly uniqueIndexes: string[][] = [];

  constructor(initialDocs: T[] = []) {
    this.docs = initialDocs.map((d) => structuredClone(d));
  }

  private checkUniqueConstraints(doc: Record<string, unknown>, excludeIndex = -1): void {
    for (const fields of this.uniqueIndexes) {
      const vals = fields.map((field) => this.getProp(doc as T, field));
      if (vals.every((v) => v === undefined || v === null)) continue;
      for (let i = 0; i < this.docs.length; i++) {
        if (i === excludeIndex) continue;
        const allMatch = fields.every((field, idx) => {
          const otherVal = this.getProp(this.docs[i]!, field);
          return otherVal === vals[idx];
        });
        if (allMatch) {
          throw new DuplicateKeyError(fields.join("_"));
        }
      }
    }
  }

  async insertOne(doc: Record<string, unknown>): Promise<void> {
    this.checkUniqueConstraints(doc);
    this.docs.push(structuredClone(doc as T));
  }

  async insertMany(docs: Record<string, unknown>[]): Promise<void> {
    for (const doc of docs) {
      this.checkUniqueConstraints(doc);
      this.docs.push(structuredClone(doc as T));
    }
  }

  async findOne(filter: Record<string, unknown>): Promise<T | null> {
    const match = this.docs.find((d) => this.matchDoc(d, filter));
    return match ? structuredClone(match) : null;
  }

  async find(filter: Record<string, unknown> = {}, options?: FindOptions): Promise<T[]> {
    let res = this.docs.filter((d) => this.matchDoc(d, filter));

    if (options?.sort) {
      const sortEntries = Object.entries(options.sort);
      res.sort((a, b) => {
        for (const [sortKey, sortOrder] of sortEntries) {
          const valA = this.getProp(a, sortKey);
          const valB = this.getProp(b, sortKey);
          if (valA === valB) continue;
          if (valA === undefined || valA === null) return 1;
          if (valB === undefined || valB === null) return -1;
          let cmp: number;
          if (typeof valA === "number" && typeof valB === "number") {
            cmp = valA - valB;
          } else if (valA instanceof Date && valB instanceof Date) {
            cmp = valA.getTime() - valB.getTime();
          } else if (valA instanceof Date || valB instanceof Date) {
            const tA = valA instanceof Date ? valA.getTime() : new Date(valA as string).getTime();
            const tB = valB instanceof Date ? valB.getTime() : new Date(valB as string).getTime();
            cmp = tA - tB;
          } else {
            cmp = String(valA).localeCompare(String(valB));
          }
          if (cmp !== 0) {
            return sortOrder === -1 ? -cmp : cmp;
          }
        }
        return 0;
      });
    }

    if (options?.skip) {
      res = res.slice(options.skip);
    }
    if (options?.limit !== undefined) {
      res = res.slice(0, options.limit);
    }

    return res.map((d) => structuredClone(d));
  }

  private applyUpdate(
    base: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Record<string, unknown> {
    const hasOperators = Object.keys(update).some((k) => k.startsWith("$"));
    const updated: Record<string, unknown> = hasOperators
      ? {
          ...base,
          ...(update["$set"] && typeof update["$set"] === "object"
            ? (update["$set"] as Record<string, unknown>)
            : {}),
        }
      : { ...base, ...update };

    if (update["$unset"] && typeof update["$unset"] === "object") {
      for (const k of Object.keys(update["$unset"] as Record<string, unknown>)) {
        delete updated[k];
      }
    }

    return updated;
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean },
  ): Promise<void> {
    const idx = this.docs.findIndex((d) => this.matchDoc(d, filter));
    if (idx !== -1) {
      const updated = this.applyUpdate(this.docs[idx]!, update);
      this.checkUniqueConstraints(updated, idx);
      this.docs[idx] = updated as T;
    } else if (options?.upsert) {
      const newDoc = this.applyUpdate(filter, update);
      this.checkUniqueConstraints(newDoc);
      this.docs.push(newDoc as T);
    }
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: UpdateOptions,
  ): Promise<{ modifiedCount: number }> {
    let modifiedCount = 0;
    for (let i = 0; i < this.docs.length; i++) {
      if (this.matchDoc(this.docs[i]!, filter)) {
        const updated = this.applyUpdate(this.docs[i]!, update);
        this.checkUniqueConstraints(updated, i);
        this.docs[i] = updated as T;
        modifiedCount++;
      }
    }
    if (modifiedCount === 0 && options?.upsert) {
      const newDoc = this.applyUpdate(filter, update);
      this.checkUniqueConstraints(newDoc);
      this.docs.push(newDoc as T);
      modifiedCount = 1;
    }
    return { modifiedCount };
  }

  async deleteOne(filter: Record<string, unknown>): Promise<void> {
    const idx = this.docs.findIndex((d) => this.matchDoc(d, filter));
    if (idx !== -1) {
      this.docs.splice(idx, 1);
    }
  }

  async deleteMany(filter: Record<string, unknown>): Promise<{ deletedCount: number }> {
    const before = this.docs.length;
    const remaining = this.docs.filter((d) => !this.matchDoc(d, filter));
    this.docs.length = 0;
    this.docs.push(...remaining);
    return { deletedCount: before - this.docs.length };
  }

  async countDocuments(filter: Record<string, unknown> = {}): Promise<number> {
    return this.docs.filter((d) => this.matchDoc(d, filter)).length;
  }

  async createIndex(spec: Record<string, unknown>, options?: CreateIndexOptions): Promise<void> {
    if (options?.unique) {
      const fields = Object.keys(spec);
      if (fields.length > 0) {
        const signature = fields.join("\0");
        const exists = this.uniqueIndexes.some((existing) => existing.join("\0") === signature);
        if (!exists) {
          this.uniqueIndexes.push(fields);
        }
      }
    }
  }

  async dropIndex(spec: Record<string, unknown>): Promise<void> {
    const signature = Object.keys(spec).join("\0");
    const position = this.uniqueIndexes.findIndex((existing) => existing.join("\0") === signature);
    if (position !== -1) {
      this.uniqueIndexes.splice(position, 1);
    }
  }

  private getProp(doc: T, key: string): unknown {
    if (key in doc) return doc[key];
    if (key.includes(".")) {
      const parts = key.split(".");
      let curr: unknown = doc;
      for (const part of parts) {
        if (curr === null || typeof curr !== "object") return undefined;
        curr = (curr as Record<string, unknown>)[part];
      }
      return curr;
    }
    return undefined;
  }

  private matchDoc(doc: T, filter: Record<string, unknown>): boolean {
    if (!filter || Object.keys(filter).length === 0) {
      return true;
    }

    for (const key of Object.keys(filter)) {
      if (key.startsWith("$") && key !== "$and" && key !== "$or" && key !== "$text") {
        throw new Error(`Unsupported operator: ${key}`);
      }
    }

    return Object.entries(filter).every(([key, value]) => {
      if (key === "$and" && Array.isArray(value)) {
        return value.every((subFilter) => this.matchDoc(doc, subFilter as Record<string, unknown>));
      }
      if (key === "$or" && Array.isArray(value)) {
        return value.some((subFilter) => this.matchDoc(doc, subFilter as Record<string, unknown>));
      }
      if (key === "$text" && typeof value === "object" && value !== null) {
        const searchStr = String((value as { $search: string }).$search).toLowerCase();
        return Object.values(doc).some(
          (v) => typeof v === "string" && v.toLowerCase().includes(searchStr),
        );
      }
      if (value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value)) {
        const ops = value as Record<string, unknown>;
        const opKeys = Object.keys(ops);
        const hasDollarKey = opKeys.some((k) => k.startsWith("$"));
        if (hasDollarKey) {
          const knownOps = [
            "$exists",
            "$ne",
            "$gt",
            "$gte",
            "$lt",
            "$lte",
            "$in",
            "$regex",
            "$text",
            "$options",
          ];
          for (const opKey of opKeys) {
            if (opKey.startsWith("$") && !knownOps.includes(opKey)) {
              throw new Error(`Unsupported operator: ${opKey}`);
            }
          }
          if ("$exists" in ops) {
            const existsTarget = Boolean(ops["$exists"]);
            const val = this.getProp(doc, key);
            const doesExist = val !== undefined;
            if (doesExist !== existsTarget) return false;
          }
          if ("$ne" in ops) {
            const neTarget = ops["$ne"];
            const val = this.getProp(doc, key);
            if (neTarget === null) {
              if (val === null || val === undefined) return false;
            } else if (val === neTarget) {
              return false;
            }
          }
          const compareOrdered = (
            val: unknown,
            target: unknown,
            op: "$gt" | "$gte" | "$lt" | "$lte",
          ): boolean => {
            if (val == null) return false;
            if (val instanceof Date || target instanceof Date) {
              const vTime = val instanceof Date ? val.getTime() : new Date(val as string).getTime();
              const tTime =
                target instanceof Date ? target.getTime() : new Date(target as string).getTime();
              if (Number.isNaN(vTime) || Number.isNaN(tTime)) return false;
              if (op === "$gt") return vTime > tTime;
              if (op === "$gte") return vTime >= tTime;
              if (op === "$lt") return vTime < tTime;
              return vTime <= tTime;
            }
            if (op === "$gt") return (val as number) > (target as number);
            if (op === "$gte") return (val as number) >= (target as number);
            if (op === "$lt") return (val as number) < (target as number);
            return (val as number) <= (target as number);
          };
          if ("$gt" in ops && !compareOrdered(this.getProp(doc, key), ops["$gt"], "$gt")) {
            return false;
          }
          if ("$gte" in ops && !compareOrdered(this.getProp(doc, key), ops["$gte"], "$gte")) {
            return false;
          }
          if ("$lt" in ops && !compareOrdered(this.getProp(doc, key), ops["$lt"], "$lt")) {
            return false;
          }
          if ("$lte" in ops && !compareOrdered(this.getProp(doc, key), ops["$lte"], "$lte")) {
            return false;
          }
          if ("$in" in ops && Array.isArray(ops["$in"])) {
            const val = this.getProp(doc, key);
            const inList = ops["$in"] as unknown[];
            if (Array.isArray(val)) {
              if (!val.some((item) => inList.includes(item))) return false;
            } else {
              if (!inList.includes(val)) return false;
            }
          }
          if ("$regex" in ops && typeof ops["$regex"] === "string") {
            const val = this.getProp(doc, key);
            const pattern = ops["$regex"];
            const options = (ops["$options"] as string) || "";
            const reg = new RegExp(pattern, options);
            if (typeof val === "string") {
              if (!reg.test(val)) return false;
            } else if (Array.isArray(val)) {
              if (!val.some((v) => typeof v === "string" && reg.test(v))) return false;
            } else {
              return false;
            }
          }
          return true;
        }
      }
      if (value === null) {
        const val = this.getProp(doc, key);
        return val === null || val === undefined;
      }
      const val = this.getProp(doc, key);
      if (Array.isArray(val) && !Array.isArray(value)) {
        return val.includes(value);
      }
      if (val instanceof Date && value instanceof Date) {
        return val.getTime() === value.getTime();
      }
      return val === value;
    });
  }
}

export class InMemoryDatabase implements IDatabase {
  private readonly store = new Map<string, InMemoryCollection<Record<string, unknown>>>();

  collection<T extends Record<string, unknown>>(name: string): ICollection<T> {
    if (!this.store.has(name)) {
      this.store.set(name, new InMemoryCollection<Record<string, unknown>>());
    }
    return this.store.get(name)! as unknown as ICollection<T>;
  }

  async isAlive(): Promise<boolean> {
    return true;
  }

  async connect(): Promise<void> {}

  async disconnect(): Promise<void> {}
}

export function createInMemoryDb(): IDatabase {
  return new InMemoryDatabase();
}
