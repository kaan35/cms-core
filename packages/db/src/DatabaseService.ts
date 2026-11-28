import {
  DuplicateKeyError,
  type CreateIndexOptions,
  type FindOptions,
  type ICollection,
  type IDatabase,
  type ILogger,
  type UpdateOptions,
} from "@cms/core";
import {
  MongoClient,
  type Collection,
  type Db,
  type Document,
  type Filter,
  type IndexSpecification,
  type MongoClientOptions,
  type Sort,
} from "mongodb";

const MONGO_NAMESPACE_NOT_FOUND = 26;
const MONGO_INDEX_NOT_FOUND = 27;

class MongoCollectionAdapter<T extends Record<string, unknown>> implements ICollection<T> {
  private readonly col: Collection<Document>;

  constructor(col: Collection<Document>) {
    this.col = col;
  }

  private handleMongoError(err: unknown): never {
    const e = err as { code?: number; keyPattern?: Record<string, unknown> };
    if (e && e.code === 11000) {
      const field = e.keyPattern ? Object.keys(e.keyPattern)[0] : undefined;
      throw new DuplicateKeyError(field);
    }
    throw err;
  }

  async findOne(filter: Record<string, unknown>): Promise<T | null> {
    return (await this.col.findOne(filter as Filter<Document>)) as unknown as T | null;
  }

  async find(filter: Record<string, unknown> = {}, options: FindOptions = {}): Promise<T[]> {
    const cursor = this.col.find(filter as Filter<Document>);
    if (options.sort) {
      cursor.sort(options.sort as Sort);
    }
    if (options.skip !== undefined) {
      cursor.skip(options.skip);
    }
    if (options.limit !== undefined) {
      cursor.limit(options.limit);
    }
    return (await cursor.toArray()) as unknown as T[];
  }

  async insertOne(doc: Record<string, unknown>): Promise<void> {
    try {
      await this.col.insertOne({ ...doc } as Document);
    } catch (err: unknown) {
      this.handleMongoError(err);
    }
  }

  async insertMany(docs: Record<string, unknown>[]): Promise<void> {
    if (docs.length === 0) return;
    try {
      await this.col.insertMany(docs.map((d) => ({ ...d })) as Document[]);
    } catch (err: unknown) {
      this.handleMongoError(err);
    }
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UpdateOptions = {},
  ): Promise<void> {
    try {
      await this.col.updateOne(filter as Filter<Document>, update, {
        upsert: options.upsert ?? false,
      });
    } catch (err: unknown) {
      this.handleMongoError(err);
    }
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UpdateOptions = {},
  ): Promise<{ modifiedCount: number }> {
    try {
      const res = await this.col.updateMany(filter as Filter<Document>, update, {
        upsert: options.upsert ?? false,
      });
      return { modifiedCount: res.modifiedCount };
    } catch (err: unknown) {
      this.handleMongoError(err);
    }
  }

  async deleteOne(filter: Record<string, unknown>): Promise<void> {
    await this.col.deleteOne(filter as Filter<Document>);
  }

  async deleteMany(filter: Record<string, unknown>): Promise<{ deletedCount: number }> {
    const res = await this.col.deleteMany(filter as Filter<Document>);
    return { deletedCount: res.deletedCount };
  }

  async countDocuments(filter: Record<string, unknown> = {}): Promise<number> {
    return this.col.countDocuments(filter as Filter<Document>);
  }

  async createIndex(
    spec: Record<string, unknown>,
    options: CreateIndexOptions = {},
  ): Promise<void> {
    await this.col.createIndex(spec as IndexSpecification, options);
  }

  async dropIndex(spec: Record<string, unknown>): Promise<void> {
    const indexName = Object.entries(spec)
      .map(([field, direction]) => `${field}_${String(direction)}`)
      .join("_");
    try {
      await this.col.dropIndex(indexName);
    } catch (err: unknown) {
      const code = (err as { code?: number }).code;
      if (code !== MONGO_NAMESPACE_NOT_FOUND && code !== MONGO_INDEX_NOT_FOUND) {
        throw err;
      }
    }
  }
}

export class DatabaseService implements IDatabase {
  private readonly uri: string;
  private readonly dbName: string;
  private readonly logger: ILogger;
  private readonly serverSelectionTimeoutMS: number;
  private client: MongoClient | null = null;
  private db: Db | null = null;

  constructor(uri: string, dbName: string, logger: ILogger, serverSelectionTimeoutMS = 5000) {
    this.uri = uri;
    this.dbName = dbName;
    this.logger = logger;
    this.serverSelectionTimeoutMS = serverSelectionTimeoutMS;
  }

  async connect(): Promise<void> {
    this.client = new MongoClient(this.uri, {
      serverSelectionTimeoutMS: this.serverSelectionTimeoutMS,
    } as MongoClientOptions);
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    this.logger.info("Connected to MongoDB", { db: this.dbName });
  }

  async disconnect(): Promise<void> {
    await this.client?.close();
    this.logger.info("Disconnected from MongoDB");
  }

  async isAlive(): Promise<boolean> {
    try {
      if (this.db === null) return false;
      const res = await this.db.command({ ping: 1 });
      return Boolean(res && res["ok"] === 1);
    } catch {
      return false;
    }
  }

  collection<T extends Record<string, unknown>>(name: string): ICollection<T> {
    if (this.db === null) {
      throw new Error("DatabaseService not connected — call connect() first");
    }
    return new MongoCollectionAdapter<T>(this.db.collection(name));
  }
}
