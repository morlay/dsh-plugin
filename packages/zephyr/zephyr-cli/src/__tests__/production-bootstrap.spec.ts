// 生产态装配（`bootstrap.mjs`）的**接线**判据：监听端口 / 地址经配置面下发给 `WebStartup`。
//
// 为什么不执行这份源码：它会 `chdir` 并**真起**一个宿主（闭包冒烟 `smokeClosure` 干的就是那件事，
// 而它要在仓外跑）。这里判的是本文件生成的那几行有没有接上——它们是 `--port` ⊕ `PORT` 折叠值的
// 唯一落点，掉了就是「容器里 `PORT=` 改端口无效」，而症状离这一行很远。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { bootstrapSourceOf } from "../build/builder.ts";

describe("生产态装配的接线", () => {
  test("监听值经 `configureWebStartup` 下发，且 `mode` 可以是 undefined", () => {
    const source = bootstrapSourceOf();
    // 期望值来自 `CliModeValues`（`--port` / `--host` ⊕ `PORT` / `HOST` 已在 CLI 折叠过）。
    expect(source).toContain("configureWebStartup({ host: mode?.host, port: mode?.port })");
    // 清单要过一遍那个 feature（只写在旁边、没 apply 等于没接）。
    expect(source).toContain("providers: startup.apply([");
  });

  test("产物不从环境变量兜底端口（折叠只发生在 CLI 那一侧）", () => {
    expect(bootstrapSourceOf()).not.toContain("process.env.PORT");
  });
});
