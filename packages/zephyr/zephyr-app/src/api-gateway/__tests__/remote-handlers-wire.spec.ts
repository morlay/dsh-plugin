// `RemoteHandlers` 的 wire 入口**跟着表走**：只装表（dsh 形态里 bundle 给的就是这一行）+ 一个真 `Connection`，
// 自研组的端点就必须被 `/api` 认领。少了这段，线上的表现是 `HTTP 404 /api/sessionAdmin/rows`——
// 而装配期一切正常，所以判据必须走真宿主 + 真请求。
//
// 两层各守一件事：装配级守「表自己把入口挂上了」，实例级守认领范围与结果面的细节。
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import {
  configureWebStartup,
  createTestingAppEnv,
  CredentialsInMemory,
  provideConnection,
  provideWeb,
  WebServer,
} from "@morlay/zephyr-app/testing";
import { AppEnv } from "@morlay/zephyr-app";
import { RemoteHandlers } from "../remote-handlers.contract.ts";
import { RemoteHandlersDefault } from "../remote-handlers.service.ts";

/** 注册项上的处理器（wire 的取消信号与 peer 本 spec 不读）。 */
type CapturedHandler = (
  endpoint: string,
  payload: unknown,
  ...rest: never[]
) => Promise<{ readonly ok: boolean; readonly value?: unknown; readonly error?: unknown }>;

/** 表挂到 `/api` 上的那一条。 */
interface CapturedInterceptor {
  readonly channel: string;
  readonly matches: (endpoint: string) => boolean;
  readonly handler: CapturedHandler;
}

/**
 * 给表装一个假 `Connection`（只用到 `rpc.intercept`），并跑它的 `onInit`。
 * @param handlers - 真路由表。
 * @returns 表注册的那一项与注销次数。
 */
function wireOf(handlers: RemoteHandlersDefault): {
  interceptor: CapturedInterceptor;
  disposals: () => number;
} {
  const registered: CapturedInterceptor[] = [];
  let disposed = 0;
  const connection = {
    rpc: {
      intercept: (
        channel: string,
        matches: CapturedInterceptor["matches"],
        handler: CapturedHandler,
      ) => {
        registered.push({ channel, matches, handler });
        return async (): Promise<void> => {
          disposed += 1;
        };
      },
    },
  };
  Object.assign(handlers, { connection });
  handlers.onInit();
  const interceptor = registered[0];
  if (interceptor === undefined) throw new Error("表没有注册 `/api` 的拦截项");
  return { interceptor, disposals: () => disposed };
}

describe("`RemoteHandlersDefault.has`", () => {
  test("unary / 流式 / 没注册 三种状态", () => {
    const handlers = new RemoteHandlersDefault();
    handlers.register("settings/describe", async () => ({ items: [] }));
    handlers.registerStream("userQuestions/attachWait", async function* () {
      yield { remainingMs: 0 };
    });

    expect(handlers.has("settings/describe"), "unary 注册过就是 true").toBe(true);
    expect(
      handlers.has("userQuestions/attachWait"),
      "流式端点不能算进来：拦截器一次只回一个值",
    ).toBe(false);
    expect(handlers.has("sessionMode/roster"), "没注册就是 false").toBe(false);
  });
});

describe("表的 wire 入口（实例级）", () => {
  test("认领 `/api` 上已注册为 unary 的端点，流式与没注册的不认领", () => {
    const handlers = new RemoteHandlersDefault();
    handlers.register("sessionMode/roster", async () => ({ modes: [] }));
    handlers.registerStream("userQuestions/attachWait", async function* () {
      yield { remainingMs: 0 };
    });
    const { interceptor } = wireOf(handlers);

    expect(interceptor.channel).toBe("/api");
    expect(interceptor.matches("sessionMode/roster")).toBe(true);
    expect(interceptor.matches("userQuestions/attachWait")).toBe(false);
    expect(interceptor.matches("workspace/follow")).toBe(false);
  });

  test("`payload.args` 交给路由表，结果包成 `{ ok: true, value }`", async () => {
    const handlers = new RemoteHandlersDefault();
    const seen: Readonly<Record<string, unknown>>[] = [];
    handlers.register("settings/describe", async (args) => {
      seen.push(args);
      return { items: [{ key: "ui.theme" }] };
    });
    const { interceptor } = wireOf(handlers);

    const outcome = await interceptor.handler("settings/describe", { args: { scope: "ui" } });

    expect(seen, "命名参数原样进处理器").toEqual([{ scope: "ui" }]);
    expect(outcome).toEqual({ ok: true, value: { items: [{ key: "ui.theme" }] } });
  });

  test("处理器抛错时回失败面：`code` 取异常上的 code，没有就 `gateway/invoke-failed`", async () => {
    const handlers = new RemoteHandlersDefault();
    handlers.register("settings/write", async () => {
      throw Object.assign(new Error("设置项只读"), {
        code: "settings/read-only",
        details: { key: "ui.theme" },
      });
    });
    handlers.register("settings/reset", async () => {
      throw new Error("磁盘炸了");
    });
    const { interceptor } = wireOf(handlers);

    expect(await interceptor.handler("settings/write", { args: {} })).toEqual({
      ok: false,
      error: { code: "settings/read-only", message: "设置项只读", details: { key: "ui.theme" } },
    });
    expect(await interceptor.handler("settings/reset", { args: {} })).toEqual({
      ok: false,
      error: { code: "gateway/invoke-failed", message: "磁盘炸了", details: {} },
    });
  });

  test("没有 `Connection`（纯端点装配）就不挂；`onDispose` 也安全", async () => {
    const handlers = new RemoteHandlersDefault();
    Object.assign(handlers, { connection: undefined });

    expect(() => handlers.onInit(), "没有 wire 载体时不该抛").not.toThrow();
    await expect(handlers.onDispose()).resolves.toBeUndefined();
  });

  test("载体一直没就位：注册端点时点名一次（装配期不许静默）", () => {
    const warnings: unknown[][] = [];
    const handlers = new RemoteHandlersDefault();
    Object.assign(handlers, {
      connection: undefined,
      logger: { warn: (...args: unknown[]) => warnings.push(args), info: () => {} },
    });
    handlers.onInit();

    handlers.register("sessionAdmin/rows", async () => ({ rows: [] }));
    handlers.register("sessionAdmin/other", async () => ({ rows: [] }));

    expect(warnings, "每个端点各报一次就是噪声：只报第一条").toHaveLength(1);
    expect(String(warnings[0]?.[0]), "文案要点出「没有 wire 载体」与唯一还能走的路").toMatch(
      /wire 载体.*SRC 标记/u,
    );
    expect(warnings[0], "点名具体端点才知道从哪查").toContain("sessionAdmin/rows");
  });

  test("`Connection` 在但没有 `rpc.intercept`：装不上就是全 404，必须当场抛", () => {
    const handlers = new RemoteHandlersDefault();
    Object.assign(handlers, { connection: {} });

    expect(() => handlers.onInit()).toThrow(/rpc\.intercept/u);
  });

  test("卸载时注销拦截项", async () => {
    const handlers = new RemoteHandlersDefault();
    const { disposals } = wireOf(handlers);

    await handlers.onDispose();

    expect(disposals()).toBe(1);
  });
});

describe("装配级：只装表 + 真 Connection（dsh 形态的形状）", { timeout: 20_000 }, () => {
  test("自研端点经 `/api` 调通，未注册的仍是 404", async () => {
    const host = await bootTableOnly();
    host.app
      .get(RemoteHandlers)
      .register("sessionAdmin/rows", async () => ({ rows: [{ id: "s1" }] }));

    const claimed = await postUnary(host.origin, "sessionAdmin/rows");
    expect(claimed.status, "自研端点必须被 `/api` 认领（否则就是线上那条 404）").toBe(200);
    expect(claimed.body, "处理器返回的值要原样回到 wire 上").toContain("s1");

    const unclaimed = await postUnary(host.origin, "nobody/serves");
    expect(unclaimed.status, "没注册的端点不该被认领").toBe(404);
  });
});

/** 只装表的最小宿主：`provideApiGateway()` 不在这份清单里（dsh 形态里 bundle 给的就是表那一行）。 */
async function bootTableOnly(): Promise<{ readonly app: App; readonly origin: string }> {
  const root = await mkdtemp(join(tmpdir(), "zephyr-handlers-wire-"));
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root }) },
      CredentialsInMemory,
      ...provideWeb(configureWebStartup({ port: 0 })),
      ...provideConnection(),
      RemoteHandlersDefault,
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(async () => {
    await app.dispose().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  return { app, origin: `http://127.0.0.1:${String(app.get(WebServer).port)}` };
}

/**
 * 往 `/api/<endpoint>` 发一条 unary（node 原生请求：`fetch` 会丢掉 `sec-fetch-site` 这类头）。
 * @param origin - 宿主基址。
 * @param endpoint - `<namespace>/<method>`。
 * @returns 状态码与响应正文。
 */
async function postUnary(
  origin: string,
  endpoint: string,
): Promise<{ readonly status: number; readonly body: string }> {
  const url = new URL(`/api/${endpoint}`, origin);
  const body = JSON.stringify({
    type: "client-request",
    rpcId: "r1",
    method: endpoint,
    payload: { args: {} },
  });
  return await new Promise((resolve, reject) => {
    const pending = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    pending.on("error", reject);
    pending.end(body);
  });
}
