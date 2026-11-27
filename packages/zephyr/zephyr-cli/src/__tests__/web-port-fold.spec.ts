// 启动器把「命令行 flag ⊕ 环境变量」折叠成**一个**部署值（`CliMode.port` / `CliMode.host`），
// 装配面再拿它 `configureWebStartup({ host, port })` 下发。
//
// 这条判据存在的原因：端口曾经由框架层直接读 `process.env.PORT` 兜底，于是 `--port` 永远落不了地，
// 「容器里设 `PORT=` 改端口」与「命令行改端口」变成两条互不相干的路。折叠只在这里做一次。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { runCli } from "../run.ts";
import { memoryStream, tempWorkspace } from "../testing/index.ts";

/**
 * 造一个只装了「打印 mode」那条命令的临时工作区。
 * @returns 工作区绝对路径。
 */
async function workspaceWithMode(): Promise<string> {
  const command = new URL("../testing/mode-command.ts", import.meta.url).pathname;
  return tempWorkspace({
    "zephyr.config.ts": [
      `const { ModeCommand } = await import('${command}');`,
      "export default {",
      "  server: { entry: './src/server.ts' },",
      "  client: { entry: './src/client/index.tsx' },",
      "  plugins: [ModeCommand],",
      "};",
    ].join("\n"),
    "src/server.ts": "export default [];",
    "src/client/index.tsx": "export {};",
  });
}

/**
 * 跑一次 `zephyr mode`，收集它打出来的那一行。
 * @param argv - 实参。
 * @returns 输出行（`mode <port> <host>`）。
 */
async function modeOf(argv: readonly string[]): Promise<string> {
  const workspace = await workspaceWithMode();
  const stdout = memoryStream();
  const code = await runCli(argv, { cwd: workspace, stdout: stdout.write, stderr: () => {} });
  expect(code).toBe(0);
  return stdout.lines.find((line) => line.startsWith("mode ")) ?? "";
}

/**
 * 在给定环境变量下跑一段（跑完还原：`isolate: false` 时环境变量会漏给别的 spec）。
 * @param env - 要设的变量（`undefined` = 删掉）。
 * @param work - 待执行的动作。
 * @returns 动作的结果。
 */
async function withEnv<T>(
  env: Readonly<Record<string, string | undefined>>,
  work: () => Promise<T>,
): Promise<T> {
  const previous = new Map(Object.keys(env).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await work();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("监听端口 / 地址的折叠（启动器唯一读环境变量的地方）", () => {
  test("环境变量 `PORT` / `HOST` 进 `CliMode`（容器里就靠它）", async () => {
    const line = await withEnv(
      { PORT: "5050", HOST: "0.0.0.0" },
      async () => await modeOf(["mode"]),
    );
    expect(line).toBe("mode 5050 0.0.0.0");
  });

  test("命令行 `--port` / `--host` 优先于环境变量", async () => {
    const line = await withEnv(
      { PORT: "5050", HOST: "0.0.0.0" },
      async () => await modeOf(["mode", "--port", "6060", "--host", "127.0.0.1"]),
    );
    expect(line).toBe("mode 6060 127.0.0.1");
  });

  test("都不给：交给框架缺省（`WebStartupDefault` 补 127.0.0.1:3080）", async () => {
    const line = await withEnv(
      { PORT: undefined, HOST: undefined },
      async () => await modeOf(["mode"]),
    );
    expect(line).toBe("mode undefined undefined");
  });
});
