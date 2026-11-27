// `configure` 的配置必须真的到达 `WebStartup`：监听地址与端口是**部署值**，只从配置面来
// （`configureWebStartup({ host, port })`），环境变量由启动器折叠后传进来。
//
// 这条守卫存在的原因：`values` 曾写成类字段初值读 `process.env.PORT`，于是 `configure` 对它静默无效，
// `zephyr dev --port` 永远落不了地（CLI 只能打一条「监听值不是命令行 flag」的告警）——类型不报错，只有行为错。
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { WebServer } from "../web/web-server.contract.ts";
import { WebStartup } from "../web/web-startup.contract.ts";
import { configureWebStartup, provideWeb } from "../web/provide.ts";
import { WebStartupDefault } from "../web/web-startup.service.ts";

describe("WebStartupDefault：装配面的配置真的生效", () => {
  test("`configureWebStartup({ port, host })` 覆盖进 `values`", async () => {
    const app = await bootstrapApplication({
      providers: configureWebStartup({ host: "0.0.0.0", port: 4567 }).apply([...provideWeb()]),
      timeoutMs: 10_000,
    });
    onTestFinished(() => app.dispose().catch(() => {}));

    // 只读值、不判监听：这条测「配置有没有到达实例」，真绑端口留给下一条（4567 可能被别人占）。
    expect(app.get(WebStartup).values).toMatchObject({ host: "0.0.0.0", port: 4567 });
  });

  test("配置的端口就是实际监听的端口（顺延只发生在被占用时）", async () => {
    const port = await freePort();
    const app = await bootstrapApplication({
      providers: configureWebStartup({ port }).apply([...provideWeb()]),
      timeoutMs: 10_000,
    });
    onTestFinished(() => app.dispose().catch(() => {}));

    expect(app.get(WebStartup).values.port).toBe(port);
    expect(app.get(WebServer).port).toBe(port);
  });

  test("不给配置也不设环境变量：缺省仍是 127.0.0.1:3080", () => {
    // 只造实例、不装配：判据是**值**。真绑 3080 会占住端口，和并行跑的 spec 打架。
    expect(new WebStartupDefault().values).toMatchObject({ host: "127.0.0.1", port: 3080 });
    expect(WebStartupDefault.Config()).toEqual({ host: "127.0.0.1", port: 3080 });
    // 只给一半时另一半保留缺省（配置是覆盖，不是整体替换）。
    expect(WebStartupDefault.Config({ port: 4000 })).toEqual({ host: "127.0.0.1", port: 4000 });
    expect(WebStartupDefault.Config({ host: "0.0.0.0" })).toEqual({ host: "0.0.0.0", port: 3080 });
  });

  test("环境变量不参与：`PORT` / `HOST` 给了也不改值", () => {
    // 部署值由**启动器**（`zephyr dev` / `bootstrap.mjs`）折叠后经配置传进来；本层不读环境变量。
    const previous = { port: process.env.PORT, host: process.env.HOST };
    process.env.PORT = "4321";
    process.env.HOST = "10.0.0.1";
    try {
      expect(new WebStartupDefault().values).toMatchObject({ host: "127.0.0.1", port: 3080 });
    } finally {
      restoreEnv("PORT", previous.port);
      restoreEnv("HOST", previous.host);
    }
  });
});

/**
 * 拿一个「刚空出来」的端口：先占住 0 让系统分配，读出来再放掉。
 * @returns 端口号。
 */
async function freePort(): Promise<number> {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const { port } = blocker.address() as AddressInfo;
  await new Promise<void>((resolve) => blocker.close(() => resolve()));
  return port;
}

/**
 * 还原一个环境变量（`undefined` = 原本没有）。
 * @param name - 变量名。
 * @param value - 原值。
 */
function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}
