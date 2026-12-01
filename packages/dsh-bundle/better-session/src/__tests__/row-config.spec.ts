// 判据：profile 里给 `better-session` 行写的 `config` 真的落到会话落盘那一条行上。
//
// 上游 Loader 把行的配置作为 `apply` 的**第二参**传进来（`vendor/deepseek-harness/vendor/loader/src/config/entry.ts`
// 的 `registry.plugin(plugin, options.config)` → `fiber.ts` 的 `runtime.callback(this.ctx, config)`）；
// 上游那一侧还有 `export const Config`，但它是**校验 schema**（`fiber.ts` 的 `runtime.Config['~standard'].validate`），
// 不负责把配置交给行——入口不收第二参时，用户写的 config 静默不生效。这条用例咬的就是这个形态。
//
// 为什么替掉 `bootstrapApplication`：整份清单的其余行要上游宿主服务（`typert` / `sessions` / `storage` …），
// 而 bundle 层不许引 `@deepseek-ai/*`（`packages/dsh-bundle/AGENTS.md` ③），整装配在这里起不来。
// 替的是装配入口（测试环境做不到的那一步），`provide` / `configure` 与行的 `Config` 规范化都照真跑。
import { SessionPersistenceRdb, type RdbConfig } from "@morlay/session-rdb";
import { provideBetterSession, provideSessionBalance } from "@morlay/session-rdb/server";
import * as zephyr from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { AppEnvDefault, RemoteHandlersDefault } from "@morlay/zephyr-app";
import { vi } from "vitest";
import { apply, rows as patchRows } from "../dsh-bundle.ts";

/** 清单条目的运行期形状：实现类（或插件条目）+ 可选的 config。 */
interface Row {
  readonly provide?: unknown;
  readonly config?: unknown;
}

/**
 * 走一遍 `apply`，把交给装配的那份清单截下来。
 * @param config - 传给 `apply` 的行配置。
 * @returns 清单条目。
 */
async function assembledRows(config?: RdbConfig): Promise<readonly Row[]> {
  let captured: readonly Row[] = [];
  const spy = vi.spyOn(zephyr, "bootstrapApplication").mockImplementation(async (options) => {
    captured = options.providers as readonly Row[];
    return { dispose: async () => undefined } as never;
  });
  try {
    // 装配入口被替掉，这个 ctx 一次都不会被读。
    await apply({} as never, config);
  } finally {
    spy.mockRestore();
  }
  return captured;
}

describe("better-session 的行配置", () => {
  test("不给 config：清单与改动前逐项相同", async () => {
    const rows = await assembledRows();
    const [appEnv] = rows;
    expect(appEnv?.provide).toBe(AppEnvDefault);
    // 部署参数仍是 dsh 的 home，两条同值（数据根与 profile 根在 dsh 形态下是同一个）。
    const appEnvConfig = appEnv?.config as { dataDir?: string; profileDir?: string } | undefined;
    expect(Object.keys(appEnvConfig ?? {})).toEqual(["dataDir", "profileDir"]);
    expect(appEnvConfig?.dataDir).toBe(appEnvConfig?.profileDir);
    expect(rows.at(1)).toBe(RemoteHandlersDefault);
    // 扩展那两段与它自己的清单逐项相同：没有多叠任何 feature。
    expect(rows.slice(2)).toEqual([...provideBetterSession(), ...provideSessionBalance()]);
    // rdb 行还是裸的实现类（没有 `config` 条目）= 构造函数走默认值（sqlite）。
    expect(rows.at(2)).toBe(SessionPersistenceRdb);
  });

  test("给 postgres：配置落到 rdb 行，成为它的 rowConfig", async () => {
    const config = {
      type: "postgres",
      connectionString: "postgres://127.0.0.1:5432/sessions",
    } as const satisfies RdbConfig;
    const rows = await assembledRows(config);
    const row = rows.find((entry) => entry.provide === SessionPersistenceRdb);
    expect(row?.config).toEqual(config);
    // 实例化与 zephyr 的 `createRow` 同一条路：行的 `Config` 规范化后交给构造函数。
    const instance = new SessionPersistenceRdb(
      SessionPersistenceRdb.Config(row?.config as RdbConfig),
    );
    expect(instance.rowConfig).toEqual(config);
  });

  // patch 是发布物：那里写的默认值就是 dsh 用户看到的形状，所以它必须与行的默认值一致，
  // 否则「不写 config 时的行为」与「patch 摆出来的默认值」会各说一套。
  test("patch 里写的默认 config 就是行的默认值", () => {
    const inserted = patchRows.flatMap((row) => ("insert" in row ? row.insert : []));
    const row = inserted.find((item) => item.id === "better-session");
    expect(row?.config).toEqual(SessionPersistenceRdb.Config());
    expect(row?.config).toEqual({ type: "sqlite" });
  });
});
