// 取消面的两个落点：导入（停写 / 提交之前）与整理（破坏性动作之前）。
//
// 判据是「取消之后一行没动」：导入不调 replace、不建会话；整理不排水、不回收、不重建、不 VACUUM。
// 这两个函数都不认识库，端口由用例给——所以这里断言的是调用面，不是库里的事后状态。
import { createMaintenance } from "../maintenance.ts";
import { RdbBackendTracker } from "../../data/store/handles.ts";
import { createImporter } from "../import-export/index.ts";
import { describe, expect, test } from "@morlay/session-rdb/testing";

function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

describe("导入的取消点", () => {
  test("取消比请求先到：包不用解、会话不建、目标不碰（带 SESSION_IMPORT_CANCELLED）", async () => {
    const touched: string[] = [];
    const importer = createImporter({
      ready: async () => {
        touched.push("ready");
      },
      create: async () => {
        touched.push("create");
        return { append: async () => {}, close: async () => {} };
      },
      hasOpenHandle: () => {
        touched.push("hasOpenHandle");
        return false;
      },
      replace: async () => {
        touched.push("replace");
      },
      liveSession: () => {
        touched.push("liveSession");
        return undefined;
      },
      replaceLiveLog: () => {
        touched.push("replaceLiveLog");
      },
      resetLiveDerivedState: () => {
        touched.push("resetLiveDerivedState");
      },
      stopLoop: async () => {
        touched.push("stopLoop");
      },
    });

    // 包是坏的也无所谓：取消点在最前面，解析根本不该发生。
    await expect(
      importer.importZip(new Uint8Array([1, 2, 3]), "target", abortedSignal()),
    ).rejects.toMatchObject({ code: "SESSION_IMPORT_CANCELLED" });
    expect(touched).toEqual(["ready"]);
  });

  test("批量导入的取消在逐条之间：剩下的一条也不解包，逐条带 SESSION_IMPORT_CANCELLED", async () => {
    const touched: string[] = [];
    const importer = createImporter({
      ready: async () => {},
      create: async () => {
        touched.push("create");
        return { append: async () => {}, close: async () => {} };
      },
      hasOpenHandle: () => false,
      replace: async () => {
        touched.push("replace");
      },
      liveSession: () => undefined,
      replaceLiveLog: () => {},
      resetLiveDerivedState: () => {},
      stopLoop: async () => {
        touched.push("stopLoop");
      },
    });
    // 批量导入是逐条结算的：取消不整批抛，剩余条各自带取消码（已落成的那些仍是 ok）。
    const result = await importer.importMany(
      [new Uint8Array([1]), new Uint8Array([2])],
      abortedSignal(),
    );
    expect(result.items).toEqual([
      { ok: false, code: "SESSION_IMPORT_CANCELLED" },
      { ok: false, code: "SESSION_IMPORT_CANCELLED" },
    ]);
    expect(touched, "取消之后一条都不落成").toEqual([]);
  });
});

/**
 * 用例里不该被读到的一处依赖（取消在这些动作之前就生效）。
 * @param what - 哪一处。
 * @returns 从不返回。
 * @throws 总是抛：被读到就是用例写错了。
 */
function unreadDep(what: string): never {
  throw new Error(`[spec] 取消应该在这些动作之前生效，但读到了 ${what}`);
}

describe("整理的取消点", () => {
  test("取消在破坏性动作之前：排水、回收、重建、VACUUM 一次都没调", async () => {
    const touched: string[] = [];
    const ops = createMaintenance({
      ready: async () => {
        touched.push("ready");
      },
      // 取消在第一个取消点上就生效，所以这几处**一次都不会被读**：
      // 句柄账本是真空的一份（构造函数只要一个名字，成本为零），另外两处写成「调了就是用例写错」。
      backend: () => {
        touched.push("backend");
        return unreadDep("backend");
      },
      tracker: new RdbBackendTracker("cancel-surface"),
      sessions: () => {
        touched.push("sessions");
        return unreadDep("sessions");
      },
      forgetLive: () => {
        touched.push("forgetLive");
      },
      drainLiveWrites: async () => {
        touched.push("drainLiveWrites");
        return [];
      },
      stopAgent: async () => {
        touched.push("stopAgent");
      },
      logger: () => ({ warn: () => {} }),
    });

    await expect(ops.organize(abortedSignal())).rejects.toMatchObject({
      code: "SESSION_ORGANIZE_CANCELLED",
    });
    expect(touched).toEqual([]);
  });
});
