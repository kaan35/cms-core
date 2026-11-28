export interface FindOptions {
  sort?: Record<string, 1 | -1>;
  limit?: number;
  skip?: number;
}

export interface UpdateOptions {
  upsert?: boolean;
}

export interface CreateIndexOptions {
  unique?: boolean;
  sparse?: boolean;
  expireAfterSeconds?: number;
}

export interface ICollection<T extends Record<string, unknown>> {
  findOne(filter: Record<string, unknown>): Promise<T | null>;
  find(filter?: Record<string, unknown>, options?: FindOptions): Promise<T[]>;
  insertOne(doc: Record<string, unknown>): Promise<void>;
  insertMany(docs: Record<string, unknown>[]): Promise<void>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: UpdateOptions,
  ): Promise<void>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: UpdateOptions,
  ): Promise<{ modifiedCount: number }>;
  deleteOne(filter: Record<string, unknown>): Promise<void>;
  deleteMany(filter: Record<string, unknown>): Promise<{ deletedCount: number }>;
  countDocuments(filter?: Record<string, unknown>): Promise<number>;
  createIndex(spec: Record<string, unknown>, options?: CreateIndexOptions): Promise<void>;
  /** Drops the index defined by `spec`. Resolves without error when the index or collection does not exist. */
  dropIndex(spec: Record<string, unknown>): Promise<void>;
}

export interface IDatabase {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isAlive(): Promise<boolean>;
  collection<T extends Record<string, unknown>>(name: string): ICollection<T>;
}
