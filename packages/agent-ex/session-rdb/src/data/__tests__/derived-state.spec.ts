// 派生状态复位的三条分支：失效成功、服务没挂载、上游字段形状变了（后两条只告警一次）。
//
// 为什么要有这一份：上游的投影 cell 与 token-meter 折叠都按 `Session` 对象记**位置**，整段替换日志之后
// 键还指着同一个对象，缓存不会自己失效。复位是**我们调用点的职责**（不是等上游）——所以它有判据。
import { Logger, bootstrapApplication, Injectable } from "@morlay/zephyr";
import { Session } from "@morlay/dsh-session";
import { SessionId } from "@morlay/dsh-session/contract";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { SessionDerivedStateRdb, resetDerivedState } from "../store/derived-state.ts";
import { createImporter } from "../../admin/import-export/index.ts";
import { implOf } from "../../__tests__/support/impl.ts";

/**
 * 一份会话：复位只读 `id`（两份缓存按对象记，不按 id 查表），但**导入通道要的是真 `Session`**
 * （`liveSession` 的返回类型），所以这里造真的是它——`Session.create` 的成本可忽略，形状却是真的。
 * @param id - 会话 id（裸字符串，这里铸成品牌）。
 * @returns 一份空会话。
 */
function sessionOf(id: string): Session {
  return Session.create(SessionId(id));
}

// 复位读到的注册表形状：每份注册一张 cells。
function projectionRegistryOf(cells: WeakMap<object, unknown>) {
  return { registrations: new Map([["unit", { cells }]]) };
}

/** 日志替身：记下所有 warn（这里断言的就是「告警留痕，且只留一次」）。 */
@Injectable()
class RecordingLogger extends Logger {
  readonly warns: string[] = [];

  error(): void {}

  warn(...args: unknown[]): void {
    this.warns.push(args.map(String).join(" "));
  }

  info(): void {}

  debug(): void {}
}

describe("派生状态复位", () => {
  test("失效成功：两份位置缓存里该会话的条目都删掉，别的会话不动", () => {
    const target = sessionOf("target");
    const other = sessionOf("other");
    const cells = new WeakMap<object, unknown>([
      [target, { fold: 1 }],
      [other, { fold: 2 }],
    ]);
    const states = new WeakMap<object, unknown>([
      [target, { consumedEvents: 12 }],
      [other, { consumedEvents: 3 }],
    ]);
    const warnings: string[] = [];

    resetDerivedState(target, {
      projections: () => projectionRegistryOf(cells),
      tokenMeter: () => ({ states }),
      warnOnce: (key) => {
        warnings.push(key);
      },
    });

    expect(cells.has(target), "投影 cell 的缓存按会话清掉").toBe(false);
    expect(states.has(target), "token-meter 的折叠水位按会话清掉").toBe(false);
    expect(cells.has(other)).toBe(true);
    expect(states.has(other)).toBe(true);
    expect(warnings, "形状对得上时不告警").toEqual([]);
  });

  test("服务没挂载：只告警（键是 tokenMeter），投影那条照常失效", () => {
    const target = sessionOf("target");
    const cells = new WeakMap<object, unknown>([[target, {}]]);
    const warnings: string[] = [];

    resetDerivedState(target, {
      projections: () => projectionRegistryOf(cells),
      tokenMeter: () => undefined,
      warnOnce: (key) => {
        warnings.push(key);
      },
    });

    expect(warnings).toEqual(["tokenMeter"]);
    expect(cells.has(target), "meter 缺席不牵连投影的复位").toBe(false);
  });

  test("上游字段形状变了：按「哪一格变了」给键（注册表 / cells / meter.states）", () => {
    const target = sessionOf("target");
    const warnings: string[] = [];

    resetDerivedState(target, {
      projections: () => ({ registrations: {} }),
      tokenMeter: () => ({ states: {} }),
      warnOnce: (key) => {
        warnings.push(key);
      },
    });
    expect(warnings).toEqual(["sessionProjections.registrations", "tokenMeter.states"]);

    warnings.length = 0;
    resetDerivedState(target, {
      projections: () => ({ registrations: new Map([["unit", { cells: {} }]]) }),
      tokenMeter: () => ({ states: new WeakMap() }),
      warnOnce: (key) => {
        warnings.push(key);
      },
    });
    expect(warnings).toEqual(["sessionProjections.cells"]);
  });
});

describe("复位的调用点与装配面", () => {
  test("覆盖导入换掉整段日志之后，导入通道会请派生状态复位（不是只换日志）", async () => {
    const live = sessionOf("target");
    const touched: string[] = [];
    const importer = createImporter({
      ready: async () => {},
      create: async () => ({ append: async () => {}, close: async () => {} }),
      hasOpenHandle: () => false,
      replace: async () => {
        touched.push("replace");
      },
      liveSession: () => {
        touched.push("liveSession");
        return live;
      },
      replaceLiveLog: () => {
        touched.push("replaceLiveLog");
      },
      resetLiveDerivedState: (session) => {
        // 依赖的入参是 `unknown`（真契约就是这样）：按对象身份判「交回来的正是那个 live 会话」。
        touched.push(session === live ? "resetLiveDerivedState" : "resetLiveDerivedState:other");
      },
      stopLoop: async () => {},
    });
    // 一份真导出件的正文（zip 由用例现打：只为了走到「覆盖导入」那条分支）。
    const { zip, strToU8 } = await import("fflate");
    const { toJsonlArtifact } = await import("../store/log/export.ts");
    const { meta, oneTurnLogStepFirst } = await import("@morlay/dsh-session/testing");
    const content = toJsonlArtifact(meta("source", "/work"), 0, oneTurnLogStepFirst());
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      zip({ "session.jsonl": strToU8(content) }, (error, data) => {
        if (error === null) resolve(data);
        else reject(error);
      });
    });

    await importer.importZip(bytes, "target");
    // 顺序即语义：先提交事务（replace），再把内存 log 换成新的一段，最后请派生状态复位——
    // 少了最后这一步，重放的事件会被当成已处理（token-meter 的水位还指着旧位置）。
    expect(touched).toEqual([
      "replace",
      "liveSession",
      "liveSession",
      "replaceLiveLog",
      "resetLiveDerivedState",
    ]);
  });

  test("同一实例、同一种键只告警一次（哨兵不是刷屏）", async () => {
    // 替身先自己持有：取回来的 `Logger` 是不是它，按 `instanceof` 判，而不是断言成那个类。
    const recording = new RecordingLogger();
    const app = await bootstrapApplication({
      providers: [{ provide: Logger, useValue: recording }, SessionDerivedStateRdb],
      timeoutMs: 8_000,
    });
    onTestFinished(() => app.dispose());
    const logger = implOf(RecordingLogger, app.get(Logger), "logger");
    const row = app.get(SessionDerivedStateRdb);

    // 装配里没有投影注册表、也没有 tokenMeter：两次复位都走「读不到」那条分支。
    row.resetLiveDerivedState(sessionOf("a"));
    const afterFirst = [...logger.warns];
    expect(afterFirst.length).toBeGreaterThan(0);

    row.resetLiveDerivedState(sessionOf("b"));
    expect(logger.warns, "同一实例、同一键不再重复告警").toEqual(afterFirst);
  });
});
