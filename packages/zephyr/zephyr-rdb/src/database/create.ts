import type { Catalog, ColumnDef, TableDef } from "../defs.ts";
import { createDialect, type Dialect, type DialectName } from "../dialect.ts";
import { render, type Fragment } from "../fragment.ts";
import { isRecord } from "../record.ts";
import { normalizeValue } from "../table/normalize.ts";
import { indexCatalog, type CatalogIndex } from "../catalog.ts";
import { createTableHandle, type TableHandle } from "../table/handle.ts";
import { canceledError, classifyError } from "../error.ts";
import { explain, objectNames, setSqlitePragma, sqlitePragma, vacuum } from "./capabilities.ts";
import { applyIdentity, readIdentity, writeIdentity, type LibraryIdentity } from "./identity.ts";
import { openPostgres } from "./postgres.ts";
import { openSqlite } from "./sqlite.ts";
import type {
  Database,
  Executor,
  ExecutorOptions,
  OpenConfigWithCatalog,
  QueryEvent,
  QueryOptions,
} from "./types.ts";

// 打开时的 catalog：按表名建一次索引（之后 `table("名字")` 才解析得到）。
function withCatalog<C extends Catalog>(config: OpenConfigWithCatalog<C>): CatalogIndex {
  return indexCatalog(config.catalog ?? []);
}

// 打开一个库；这是连接创建的唯一入口（实际 connect 在 `sqlite.ts` / `postgres.ts`，业务只拿 `Database`）。
export async function openDatabase<const C extends Catalog = Catalog>(
  config: OpenConfigWithCatalog<C>,
): Promise<Database<C>> {
  const catalog = withCatalog(config);
  const executor = config.dialect === "sqlite" ? openSqlite(config) : openPostgres(config);
  // PostgreSQL 的目标 schema 只在这里定一次（缺省 public）；SQLite 没有 schema 概念。
  const database = createDatabase<C>(createDialect(config.dialect), executor, catalog, {
    schema: config.dialect === "postgres" ? config.schema : undefined,
    onQuery: config.onQuery,
  });
  if (config.identity !== undefined) {
    try {
      await applyIdentity(database, config.identity);
    } catch (error) {
      // 身份不符时不给调用方一个半开的库：这里的句柄没人能拿去关。
      await database.close().catch(() => undefined);
      throw error;
    }
  }
  return database;
}

async function* iterateWrapped<T>(
  rows: AsyncIterable<T>,
  dialect: DialectName,
): AsyncIterable<T> {
  try {
    yield* rows;
  } catch (error) {
    throw classifyError(error, dialect);
  }
}

// 取消检查：语句前后与流式读的每一行之间（SQLite 的同步语句无法中途打断，这是它的上限）。
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw canceledError(signal.reason);
}

// 读路径唯一的类型边界：驱动给的是 `unknown`，`T` 是**调用方声明的行类型**（由片段带的列声明决定）。
// `T` 在运行期不存在，能核的是「这一行确实带着投影声明的每一列」；片段没带列声明（聚合 / 原始片段）时
// 只剩声明可依。核不过就 fail loud —— 半个行比报错更难查。
function isRowOf<T>(
  row: unknown,
  columns: Readonly<Record<string, ColumnDef>> | undefined,
): row is T {
  if (row === undefined) return false;
  if (columns === undefined) return true;
  if (!isRecord(row)) return false;
  return Object.keys(columns).every((alias) => alias in row);
}

// `RETURNING` 的行（写入行数决定，不会是大结果集）：逐行核一遍再交出去，核不过就报错并带上语句。
function rowsOf<T>(
  rows: readonly unknown[],
  columns: Readonly<Record<string, ColumnDef>> | undefined,
  sql: string,
): T[] {
  const declared: T[] = [];
  for (const row of rows) {
    if (!isRowOf<T>(row, columns)) {
      throw new Error(`zephyr-rdb: write 读到不符合声明的行：${sql}`);
    }
    declared.push(row);
  }
  return declared;
}

export function createDatabase<const C extends Catalog = Catalog>(
  dialect: Dialect,
  executor: Executor,
  catalog: CatalogIndex,
  options: {
    schema?: string | undefined;
    onQuery?: ((event: QueryEvent) => void) | undefined;
  } = {},
): Database<C> {
  const { onQuery } = options;
  const schema = dialect.name === "postgres" ? (options.schema ?? "public") : undefined;
  // 片段渲染出的执行提示：BigInt 读取与调用方的取消信号。
  const hintsOf = (
    readBigInts: boolean,
    signal: AbortSignal | undefined,
  ): ExecutorOptions | undefined => {
    if (!readBigInts && signal === undefined) return undefined;
    return { readBigInts, ...(signal === undefined ? {} : { signal }) };
  };
  const observe = async <T>(
    query: Fragment,
    queryOptions: QueryOptions | undefined,
    run: (
      text: string,
      params: readonly unknown[],
      hints: ExecutorOptions | undefined,
    ) => Promise<T>,
  ): Promise<T> => {
    const rendered = render(query, dialect.name);
    const hints = hintsOf(rendered.readBigInts, queryOptions?.signal);
    const started = performance.now();
    try {
      throwIfAborted(queryOptions?.signal);
      const result = await run(rendered.text, rendered.params, hints);
      throwIfAborted(queryOptions?.signal);
      onQuery?.({
        dialect: dialect.name,
        sql: rendered.text,
        params: rendered.params,
        durationMs: performance.now() - started,
      });
      return result;
    } catch (error) {
      onQuery?.({
        dialect: dialect.name,
        sql: rendered.text,
        params: rendered.params,
        durationMs: performance.now() - started,
        error,
      });
      throw classifyError(error, dialect.name);
    }
  };
  // 片段声明了列定义时按声明归一（与 `RETURNING` 同一个 house 的 `normalizeValue`）：
  // 同一列走 `select` / `RETURNING` / `read` 得到同一种 JS 类型，调用方不必知道驱动给了什么。
  const normalizeRow = (columns: Readonly<Record<string, ColumnDef>>, row: unknown): unknown => {
    if (!isRecord(row)) return row;
    for (const [alias, column] of Object.entries(columns)) {
      if (alias in row) row[alias] = normalizeValue(column, row[alias]);
    }
    return row;
  };
  // 流式读的观测：完成、出错或调用方提前 break 都发一条（带实际消费的行数）。
  const observeStream = async function* <T>(
    query: Fragment,
    queryOptions: QueryOptions | undefined,
  ): AsyncIterable<T> {
    const rendered = render(query, dialect.name);
    const columns = query.columns;
    const started = performance.now();
    let rows = 0;
    let failure: unknown;
    try {
      throwIfAborted(queryOptions?.signal);
      const source = executor.iterate(
        rendered.text,
        rendered.params,
        hintsOf(rendered.readBigInts, queryOptions?.signal),
      );
      for await (const row of source) {
        throwIfAborted(queryOptions?.signal);
        rows += 1;
        const normalized = columns === undefined ? row : normalizeRow(columns, row);
        if (!isRowOf<T>(normalized, columns)) {
          throw new Error(`zephyr-rdb: iterate 读到不符合声明的行：${rendered.text}`);
        }
        yield normalized;
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      onQuery?.({
        dialect: dialect.name,
        sql: rendered.text,
        params: rendered.params,
        durationMs: performance.now() - started,
        rows,
        ...(failure === undefined ? {} : { error: failure }),
      });
    }
  };
  // `table` 的行类型来自 catalog 的**声明**（`C`），运行期靠的是 catalog 里那份定义对象。
  // 这条关系由重载签名声明一次，实现只核「名字能解析到定义」；不这样写就得在调用点断言。
  function table<K extends C[number]["name"] & string>(
    name: K,
  ): TableHandle<Extract<C[number], { name: K }>>;
  function table<T extends TableDef>(definition: T): TableHandle<T>;
  // 实现签名只写「能收两种入参」：返回类型由上面两条重载声明（`TableHandle<表定义>` 与 `TableHandle<某个表>`
  // 之间没有子类型关系——列访问器按列名展开，所以两者互不覆盖），实现里不给具体返回类型。
  function table(source: TableDef | string): unknown {
    const definition = typeof source === "string" ? catalog.get(source) : source;
    if (definition === undefined) {
      throw new Error(
        `zephyr-rdb: no table '${typeof source === "string" ? source : "?"}' in catalog`,
      );
    }
    return createTableHandle(database, definition);
  }
  const database: Database<C> = {
    dialect,
    catalog,
    schema,
    table,
    iterate<T>(query: Fragment, queryOptions?: QueryOptions) {
      return iterateWrapped<T>(observeStream<T>(query, queryOptions), dialect.name);
    },
    async read<T>(query: Fragment, queryOptions?: QueryOptions) {
      const rows: T[] = [];
      for await (const row of database.iterate<T>(query, queryOptions)) rows.push(row);
      return rows;
    },
    // 写通道：与 `run` 同一队列（事务外串行、事务内走事务连接），行来自 `RETURNING`。
    write<T>(query: Fragment, queryOptions?: QueryOptions) {
      return observe(query, queryOptions, async (text, params, hints) => {
        const rows = await executor.write(text, params, hints);
        return rowsOf<T>(rows, query.columns, text);
      });
    },
    run(query, queryOptions) {
      return observe(query, queryOptions, (text, params) => executor.run(text, params));
    },
    transaction(fn, queryOptions) {
      // catalog 跟着事务走：事务里按表名取句柄与外面一致。
      // 关闭状态与取消都是同步检查，这里统一转成 rejected：调用方按 `await` / `rejects` 判定一种形状。
      return Promise.resolve().then(() => {
        throwIfAborted(queryOptions?.signal);
        return executor.transaction((scoped) =>
          fn(createDatabase<C>(dialect, scoped, catalog, { schema, onQuery })),
        );
      });
    },
    explain: (query) => explain(database, query),
    readIdentity: () => readIdentity(database),
    writeIdentity: (identity: LibraryIdentity) => writeIdentity(database, identity),
    objectNames: () => objectNames(database),
    vacuum: () => vacuum(database),
    sqlitePragma: (name) => sqlitePragma(database, name),
    setSqlitePragma: (name, value) => setSqlitePragma(database, name, value),
    async close() {
      await executor.close();
    },
  };
  return database;
}
