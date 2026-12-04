import { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";
import { bootstrapApplication, Injectable, configure, without } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { SessionId } from "@morlay/dsh-session/endpoint";
import { CommandRunner } from "@morlay/dsh-command/contract";
import type { CommandExecuteValue } from "@morlay/dsh-command/endpoint";
import type { CommandEntry } from "@morlay/dsh-command/contract";
import { CommandPaletteStore, RemoteCommandRunner, provideCommandUi } from "@morlay/dsh-command/ui";
import {
  ClientConnectionDefault,
  provideClientConnection,
  provideClientRemote,
} from "@morlay/zephyr-app/client";
import { MockHost, MockHostTransport } from "@morlay/zephyr-app/testing";

const ENTRIES: readonly CommandEntry[] = [
  { name: "model", description: "切换模型" },
  { name: "compact", description: "压缩上下文" },
  { name: "help", description: "帮助" },
];

/**
 * 假执行器：记录被执行的命令。
 *
 * 留在替身里是有理由的：`CommandRunner` 的执行端是**外部进程**（真做要在宿主里跑那条命令），
 * 属白名单（见 `.agents/standards/how-to-verify.md`）。**目录**不在这里替——它走真 wire，见下。
 */
@Injectable()
class FakeRunner extends CommandRunner {
  readonly ran: string[] = [];

  async run(_sessionId: SessionId, name: string): Promise<CommandExecuteValue> {
    this.ran.push(name);
    return { commandId: CommandId(`command-${this.ran.length}`), result: { kind: "success" } };
  }
}

/** 一次 `commands/list` 的 wire 参数（断言「会话 id 有没有传对」用）。 */
interface WireArgs {
  readonly args?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * 把 wire 载荷收成 {@link WireArgs}（`args` 是命名参数表；没有就留空）。
 * @param payload - 传输面交过来的载荷。
 * @returns 判过形状的载荷。
 */
function wireArgsOf(payload: unknown): WireArgs {
  if (typeof payload !== "object" || payload === null || !Object.hasOwn(payload, "args")) return {};
  const args: unknown = Reflect.get(payload, "args");
  if (typeof args !== "object" || args === null) return {};
  return { args: Object.fromEntries(Object.entries(args)) };
}

/**
 * 局部闭环：真浏览器半（`RemoteCommandCatalog` → `remote.commands.list` → wire）+ 假执行器。
 *
 * 以前这里的目录是替身（继承 `CommandCatalog` 的那份）：`list()` 连 `sessionId` 都不接收，
 * 于是「会话 id 有没有传对」「`commands` 组有没有 `$mount`」两件事从来没被验过——
 * 和 `FakeRemote` 同一个形状的遮挡。
 * @returns store、假执行器、`commands/list` 收到的 wire 参数与卸载函数。
 */
async function storeOf(): Promise<{
  store: CommandPaletteStore;
  runner: FakeRunner;
  calls: WireArgs[];
  dispose: () => Promise<void>;
}> {
  const calls: WireArgs[] = [];
  const runner = new FakeRunner();
  const host = new MockHost({
    // 宿主给的目录（wire 上是裸数组：`Remote.invoke` 不包 `{ ok, value }`）。
    "commands/list": (payload) => {
      calls.push(wireArgsOf(payload));
      return ENTRIES.map((entry) => ({ ...entry }));
    },
  });
  const app = await bootstrapApplication({
    providers: [
      // 真 `Remote`（只换传输）：`commands` 组的 `$mount` 由 `CommandEndpointClient.onInit` 挂。
      ...provideClientConnection(
        configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" }),
      ),
      ...provideClientRemote(),
      { provide: MockHost, useValue: host },
      MockHostTransport,
      // 真目录（`RemoteCommandCatalog`）+ 真 store；执行器按白名单留替身。
      ...provideCommandUi(without(RemoteCommandRunner)),
      { provide: CommandRunner, useValue: runner },
    ],
  });
  // 执行器替身也留一个句柄：断言读它自己的记录，不必从 `app.get` 上再收窄一次类型。
  return {
    store: app.get(CommandPaletteStore),
    runner,
    calls,
    dispose: () => app.dispose(),
  };
}

describe("命令弹层 store", () => {
  test("打开后拿到目录，默认全可见、选中第一个", async () => {
    const { store, calls, dispose } = await storeOf();
    try {
      await store.open("s1");
      const state = store.stateOf("s1");
      expect(state.open).toBe(true);
      expect(state.entries).toHaveLength(3);
      expect(store.visibleOf(state).map((entry) => entry.name)).toEqual([
        "model",
        "compact",
        "help",
      ]);
      expect(state.selected).toBe(0);
      // 目录是**经 wire** 来的：会话 id 必须原样出现在 `commands/list` 的参数里
      // （以前 `FakeCatalog.list()` 不接收它，这条协议细节没有任何判据）。
      expect(
        calls.map((call) => call.args?.["sessionId"]),
        "`commands/list` 要带会话 id",
      ).toEqual(["s1"]);
    } finally {
      await dispose();
    }
  });

  test("按名字或说明过滤，过滤后选中项归零", async () => {
    const { store, dispose } = await storeOf();
    try {
      await store.open("s1");
      store.move("s1", 2);
      expect(store.stateOf("s1").selected).toBe(2);
      store.setQuery("s1", "模型");
      const state = store.stateOf("s1");
      expect(store.visibleOf(state).map((entry) => entry.name)).toEqual(["model"]);
      expect(state.selected).toBe(0);
    } finally {
      await dispose();
    }
  });

  test("选中项在可见列表里循环移动", async () => {
    const { store, dispose } = await storeOf();
    try {
      await store.open("s1");
      store.move("s1", -1);
      expect(store.stateOf("s1").selected).toBe(2);
      store.move("s1", 1);
      expect(store.stateOf("s1").selected).toBe(0);
    } finally {
      await dispose();
    }
  });

  test("执行选中项：交给 runner，并关闭弹层", async () => {
    const { store, runner, dispose } = await storeOf();
    try {
      await store.open("s1");
      store.setQuery("s1", "compact");
      await store.run("s1");
      expect(runner.ran).toEqual(["compact"]);
      expect(store.stateOf("s1").open).toBe(false);
    } finally {
      await dispose();
    }
  });

  test("没有可见项时执行只是关闭，不调 runner", async () => {
    const { store, runner, dispose } = await storeOf();
    try {
      await store.open("s1");
      store.setQuery("s1", "不存在的命令");
      await store.run("s1");
      expect(runner.ran).toEqual([]);
      expect(store.stateOf("s1").open).toBe(false);
    } finally {
      await dispose();
    }
  });

  test("订阅者在每次状态变化时被通知", async () => {
    const { store, dispose } = await storeOf();
    try {
      let notified = 0;
      const stop = store.subscribe(() => {
        notified += 1;
      });
      await store.open("s1");
      store.setQuery("s1", "m");
      store.close("s1");
      stop();
      store.close("s1");
      expect(notified).toBe(3);
    } finally {
      await dispose();
    }
  });
});
