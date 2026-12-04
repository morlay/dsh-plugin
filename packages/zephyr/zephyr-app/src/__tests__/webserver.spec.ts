/**
 * `WebServer` 的两件事（一套装配跑完）：路由表与 fallback / upgrade、gzip。
 *
 * 这三件原本是三个文件、各起一次服务——它们共享同一份 `WebServer` 装配，分开只是重复支付启动成本，
 * 并不会让失败定位更清楚（每条断言仍然只读自己那条路由）。
 *
 * `ws-probe` 那条守的是**默认 provider 入口**（`WebStartupDefault`），单独一个 app：它验的是
 * 「不写 Startup 也能起来」，不能被自定义 Startup 顶替。
 */
import { createServer } from "node:http";
import { connect } from "node:net";
import { propertyOf } from "../client/shape.ts";
import { addressOf } from "./support/address.ts";
import { bootstrapApplication, Injectable, provide, type App } from "@morlay/zephyr";
import { onTestFinished } from "vitest";
import {
  bootTwoSided,
  configureWebStartup,
  describe,
  expect,
  provideConnection,
  test as baseTest,
  WebServer,
  WebServerDefault,
  WebStartup,
  WebStartupDefault,
} from "@morlay/zephyr-app/testing";

/** 一条前缀路由与一条 upgrade 路由（`WebServer` 的机制，与具体业务前缀无关）。 */
const PREFIX = "/_test/@modules";
const UPGRADE = "/_test/hmr";

@Injectable()
class Startup0 extends WebStartup {
  readonly values = { host: "127.0.0.1", port: 0, trustedHosts: [] };
}

/** gzip 用例的正文（大于阈值，才会被压）。 */
const BODY = `payload-${"x".repeat(2048)}`;

/** 本文件的一份 `WebServer` 装配：路由表随装配建一次，用例结束随之关闭。 */
interface WebFixtures {
  readonly web: { readonly webServer: WebServer; readonly base: string };
}

const test = baseTest.extend<WebFixtures>({
  async web({}, use) {
    // 双端工厂负责收尾：host 侧装配 + `onTestFinished(dispose)`，spec 里没有 beforeAll/afterAll。
    const { host } = await bootTwoSided({ createHost: () => [Startup0, WebServerDefault] });
    const webServer = host.get(WebServer);

    // 路由只在装配后注册一次：各用例读同一份路由表（「注册即记录」见第一条用例）。
    webServer.register({
      kind: "prefix",
      path: PREFIX,
      handler: (_q, s) => {
        s.end("federation");
      },
    });
    webServer.registerFallback((_q, s) => {
      s.end("fallback");
    });
    webServer.registerUpgrade({ path: UPGRADE, handler: () => {} });
    webServer.register({
      kind: "exact",
      path: "/text",
      handler: (_q, s) => {
        s.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        s.end(BODY);
      },
    });
    webServer.register({
      kind: "exact",
      path: "/stream",
      handler: (_q, s) => {
        s.writeHead(200, { "content-type": "application/json" });
        s.write('{"a":');
        s.write("1}");
        s.end();
      },
    });
    webServer.register({
      kind: "exact",
      path: "/bin",
      handler: (_q, s) => {
        s.writeHead(200, { "content-type": "application/octet-stream" });
        s.end("raw");
      },
    });
    await use({ webServer, base: `http://127.0.0.1:${String(webServer.port)}` });
  },
});

describe("auth: required 的路由（上游 0.2.3 的 owner Peer 档）", { timeout: 10_000 }, () => {
  test("没有连接面时拒绝（403），不会把 handler 当公开路由跑", async () => {
    // 这条装配只有 WebServer：`Connection` 缺席 → 准入无从判定，必须拒绝而不是放行。
    const strict = await bootstrapApplication({
      providers: [Startup0, WebServerDefault],
      timeoutMs: 6_000,
    });
    try {
      const server = strict.get(WebServer);
      let called = 0;
      server.register({
        kind: "exact",
        path: "/_test/owner-only",
        auth: "required",
        handler: (_q, s) => {
          called += 1;
          s.end("ok");
        },
      });
      const response = await fetch(`http://127.0.0.1:${String(server.port)}/_test/owner-only`);
      expect(response.status).toBe(403);
      expect(called).toBe(0);
    } finally {
      await strict.dispose();
    }
  });
});

/**
 * 起一份带真 `Connection` 的装配，并按指定顺序排 `Connection` / `WebServer` 两行。
 *
 * **顺序就是这条判据的一半**：两行互为依赖环（`Connection` 必需 `WebServer`、`WebServer` 可选 `Connection`），
 * `orderByDependencies` 对环保持原序 ⇒ 一种顺序下 `WebServerDefault` 捕到的是 mount 完成的上游 face，
 * 另一种捕到的是**壳**（适配行实例）。壳这一路曾经 `connection.admit is not a function` → 500 空正文。
 * @param webFirst - `true` 时把 `WebServerDefault` 排在 `ConnectionDefault` 之前。
 * @returns 应用、基址与 `WebServerDefault` 捕到的那个连接面。
 */
async function bootWithConnection(webFirst: boolean): Promise<{
  readonly app: App;
  readonly base: string;
  /** webServer 捕到的连接面（只用来比身份 / 看有没有 `admit`）。 */
  readonly captured: unknown;
}> {
  const app = await bootstrapApplication({
    providers: webFirst
      ? [Startup0, ...provideConnection(), WebServerDefault]
      : [Startup0, WebServerDefault, ...provideConnection()],
    timeoutMs: 15_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  const server = app.get(WebServer);
  // 读私有字段是为了判「捕到的是谁」——这条用例的价值就在这个身份上（`captured` 只用来比身份）。
  const captured: unknown = propertyOf(server, "connection");
  return { app, base: `http://127.0.0.1:${String(server.port)}`, captured };
}

describe("auth: required 的路由（上游 0.2.3 的 owner Peer 档）", { timeout: 10_000 }, () => {
  test("准入通过（本机 loopback 就是 owner peer）：handler 真的被调到，回 200", async () => {
    // **正向零覆盖**过一轮：以前只有「没有连接面 → 403」那条，于是「连接面在、但拿到的是壳」
    // （`connection.admit is not a function` → 500 空正文）没人咬。
    const { app, base } = await bootWithConnection(false);
    let called = 0;
    app.get(WebServer).register({
      kind: "exact",
      path: "/_test/owner-admitted",
      auth: "required",
      handler: (_q, s) => {
        called += 1;
        s.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        s.end("ok");
      },
    });

    const response = await fetch(`${base}/_test/owner-admitted`);

    expect(response.status, "准入没通过就是 500/403，说明 webServer 拿到的 connection 不可用").toBe(
      200,
    );
    expect(await response.text()).toBe("ok");
    expect(called, "准入通过之后 handler 必须真的跑").toBe(1);
  });

  test("两种装配顺序都成立：捕到壳的那一路也要能准入（壳转发）", async () => {
    // 顺序 (a)：`WebServer` 在后 ⇒ 捕到 mount 完成的上游 face；
    // 顺序 (b)：`WebServer` 在前 ⇒ 捕到**壳**（令牌表里先放的是适配行实例，`bindFace` 还没轮到它）。
    // 真机恰好是 (a)，所以这条路径的缺陷只在「换顺序」时才 500——判据必须两种都跑。
    for (const webFirst of [false, true] as const) {
      const { app, base, captured } = await bootWithConnection(webFirst);
      const label = webFirst ? "WebServer 在前（壳）" : "WebServer 在后（face）";
      expect(typeof propertyOf(captured, "admit"), `${label}：webServer 捕到的连接面没有 admit（壳没转发）`).toBe(
        "function",
      );

      let called = 0;
      app.get(WebServer).register({
        kind: "exact",
        path: `/_test/order-${webFirst ? "web-first" : "face-first"}`,
        auth: "required",
        handler: (_q, s) => {
          called += 1;
          s.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
          s.end("ok");
        },
      });
      const response = await fetch(`${base}/_test/order-${webFirst ? "web-first" : "face-first"}`);
      expect(response.status, `${label}：准入没通过（500 就是捕到了不可用的壳）`).toBe(200);
      expect(called, `${label}：准入通过后 handler 必须真的跑`).toBe(1);
    }
  });
});

describe("路由表与 fallback / upgrade", { timeout: 10_000 }, () => {
  test("注册即记录：prefix / fallback / upgrade 都出现在 routesOf()", ({ web }) => {
    const { webServer } = web;
    expect(webServer.routesOf()).toEqual(
      expect.arrayContaining([
        { kind: "prefix", path: PREFIX },
        { kind: "fallback", path: "*" },
        { kind: "upgrade", path: UPGRADE },
      ]),
    );
  });

  test("prefix 命中", async ({ web }) => {
    const { base } = web;
    const response = await fetch(`${base}${PREFIX}/pkg@1/index.js`);
    expect(await response.text()).toBe("federation");
  });

  test("未注册路径走 fallback", async ({ web }) => {
    const { base } = web;
    const response = await fetch(`${base}/nowhere`);
    expect(await response.text()).toBe("fallback");
  });

  test("未注册的 upgrade 被断开", async ({ web }) => {
    const { webServer } = web;
    // 未注册的升级：socket 被断开（`connect` 后立刻收到 close）。
    const closed = await new Promise<boolean>((resolve) => {
      const socket = connect(webServer.port, "127.0.0.1", () => {
        socket.write(
          `GET /not-registered HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
        );
      });
      socket.on("close", () => resolve(true));
      socket.on("error", () => resolve(true));
    });
    expect(closed).toBe(true);
  });
});

describe("index 改写与 origin", { timeout: 10_000 }, () => {
  test("tapIndex 按注册顺序跑；撤销只摘掉自己那一条", ({ web }) => {
    const { webServer } = web;
    const undoA = webServer.tapIndex((html) => `${html}A`);
    const undoB = webServer.tapIndex((html) => `${html}B`);
    try {
      expect(webServer.applyIndexTaps("<p>")).toBe("<p>AB");
      undoB();
      expect(webServer.applyIndexTaps("<p>"), "撤销 B 不该动 A").toBe("<p>A");
    } finally {
      undoA();
    }
    expect(webServer.applyIndexTaps("<p>"), "全摘掉就是原文").toBe("<p>");
  });

  test("getOrigin 给出可连的根 URL", ({ web }) => {
    const { webServer } = web;
    expect(webServer.getOrigin()).toBe(`http://127.0.0.1:${String(webServer.port)}`);
  });

  test("listen 之前读 getOrigin 抛：不把占位的 0 当端口报出去", () => {
    // 直接构造一个实例（`port` 还是字段初始化的 0）：只验那一句判断，不起服务。
    expect(() => new WebServerDefault().getOrigin()).toThrow(/listen/u);
  });
});

describe("gzip", { timeout: 10_000 }, () => {
  test("文本响应带 gzip：能正常结束，且解压后内容一致", async ({ web }) => {
    const { base } = web;
    const response = await fetch(`${base}/text`, { headers: { "accept-encoding": "gzip" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    // `fetch` 会自动解压 gzip：拿到的就是原文（再 gunzip 会报 `incorrect header check`）。
    expect(await response.text()).toBe(BODY);
  });

  test("流式写（多次 write）同样能正常结束", async ({ web }) => {
    const { base } = web;
    const response = await fetch(`${base}/stream`, { headers: { "accept-encoding": "gzip" } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"a":1}');
  });

  test("不可压缩类型不压（无 content-encoding）", async ({ web }) => {
    const { base } = web;
    const response = await fetch(`${base}/bin`, { headers: { "accept-encoding": "gzip" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe("raw");
  });
});

describe("webserver listen（单 Provider 入口）", { timeout: 10_000 }, () => {
  test("onInit 跑完端口可用", async () => {
    const defaultApp = await bootstrapApplication({
      // 随机端口：`WebStartup` 的端口只从配置面来，并行跑的 web spec 才不会互相抢。
      providers: provide(
        [WebStartupDefault, WebServerDefault],
        [configureWebStartup({ port: 0 })],
      )(),
      timeoutMs: 10_000,
    });
    try {
      expect(defaultApp.get(WebServer).port).toBeGreaterThan(0);
    } finally {
      await defaultApp.dispose();
    }
  });
});

describe("端口协商", () => {
  test("期望端口被占用时顺延到下一个能用的端口，并报出实际地址", async () => {
    // 先占住一个随机端口（不指定具体值：并行跑的用例也在抢端口）。
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const taken = addressOf(blocker).port;
    /** 期望端口 = 刚被占住的那个。 */
    @Injectable()
    class StartupTaken extends WebStartup {
      readonly values = { host: "127.0.0.1", port: taken, trustedHosts: [] };
    }
    const portApp = await bootstrapApplication({
      providers: [StartupTaken, WebServerDefault],
      timeoutMs: 6_000,
    });
    try {
      const portWeb = portApp.get(WebServer);
      // 被占不是启动失败：换一个端口起来，并把实际值交给调用方（它据此拼访问地址）。
      expect(portWeb.port).not.toBe(taken);
      expect(portWeb.port).toBeGreaterThan(taken);
    } finally {
      await portApp.dispose();
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});
