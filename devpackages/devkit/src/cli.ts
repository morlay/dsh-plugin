#!/usr/bin/env node
// devkit 的命令面：构建、审计，以及 npm 发布线（发布 / 验收 / 版本 / 清理）。
// 这里只做参数翻译与转发；判据、包发现、子进程编排都在对应模块里，justfile 只是 trigger。
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run as cleanRun } from "./build/clean.ts";
import { run as acceptanceRun } from "./release/acceptance.ts";
import { GITHUB_PACKAGES_REGISTRY, run as publishRun } from "./release/publish.ts";
import { run as versionRun } from "./release/version.ts";
import { PACKAGES_FILTER, workspacePackages, type WorkspacePackage } from "./workspace/packages.ts";

const here = dirname(fileURLToPath(import.meta.url));

const USAGE = `devkit <build|audit|publish|verify-release|version|clean> [选项]

  devkit build [--filter <包>]        逐包构建并写回清单（包列表由 pnpm 的递归给出）
  devkit audit [--write] [--assembly] 逐包判据 + 根上汇总（含全仓文档引用）；--write 删未用依赖，
                                      --assembly 出上游装配差集的完整报告（信息，不进退出码）
  devkit publish [--github] [--dry-run] [--force-republish] [--registry <url>]
                                      发布；--github 走 GitHub Packages（只许在 CI 里跑）
  devkit verify-release [--filter <包>] [--keep]
                                      发布前验收（判据 2 / 7 / 8 / 9 / 10）
  devkit version <版本> [--dry-run]   只 bump 发布集合（dsh-oxc-node 走独立版本线）
  devkit clean                        删 target/dts 与各包 dist
`;

/** 等一个子进程结束，返回退出码（信号中断按 1）。 */
function wait(child: ReturnType<typeof spawn>): Promise<number> {
  return new Promise((resolve) => {
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/** `--filter <包>` 从参数里摘出来，其余原样透传。 */
function takeFilter(args: readonly string[]): { filter?: string; rest: string[] } {
  const index = args.indexOf("--filter");
  if (index < 0) return { rest: [...args] };
  const filter = args[index + 1];
  const rest = args.filter((_, position) => position !== index && position !== index + 1);
  return filter === undefined ? { rest } : { filter, rest };
}

/** 逐包构建：每个包在自己的目录里跑一次 `build/one.ts`（包列表由 pnpm 的递归给出）。 */
async function build(args: readonly string[]): Promise<number> {
  const { filter } = takeFilter(args);
  const child = spawn(
    "pnpm",
    ["-r", "--filter", filter ?? PACKAGES_FILTER, "exec", "node", join(here, "build/one.ts")],
    { stdio: "inherit" },
  );
  return await wait(child);
}

/** 逐包扫描的并发度（每个包 ~1s；与 pnpm 默认的 workspace 并发同量级）。 */
const AUDIT_CONCURRENCY = 8;

/**
 * 逐包扫描：每个包在自己的目录里跑一次 `audit/package-audit.ts`，收它的 stdout（一行 JSON）。
 *
 * **不走 `pnpm -r exec`**：那条命令在第一处失败就停（`--no-bail` 对 `exec` 不生效），零容忍的判据一次
 * 只报一个包的红——工作面就不全了。这里自己编排，红了也把剩下的包跑完，命中全列。
 * @param packages 工作区包列表（`workspacePackages`：包的定义仍以 pnpm 的 workspace 配置为准）。
 * @returns 每个包的报告行，以及「有没有包红了」。
 */
async function scanPackages(
  packages: readonly WorkspacePackage[],
): Promise<{ lines: string[]; failed: boolean }> {
  const lines: string[] = [];
  let failed = false;
  let nextIndex = 0;
  /** 取下一个包的下标（并发 worker 之间只共享这一个计数器）。 */
  const takeIndex = (): number => {
    const index = nextIndex;
    nextIndex += 1;
    return index;
  };
  const worker = async (): Promise<void> => {
    for (;;) {
      const pkg = packages[takeIndex()];
      if (pkg === undefined) return;
      // stderr 直通终端：`✗` 行就是判据的命中原文，一个包都不许吞。
      const child = spawn("node", [join(here, "audit/package-audit.ts")], {
        cwd: pkg.dir,
        stdio: ["ignore", "pipe", "inherit"],
      });
      let stdout = "";
      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      const code = await wait(child);
      if (code !== 0) failed = true;
      if (stdout.trim() !== "") lines.push(stdout);
    }
  };
  const workers = Math.min(AUDIT_CONCURRENCY, Math.max(packages.length, 1));
  await Promise.all(Array.from({ length: workers }, worker));
  return { lines, failed };
}

/** 审计：逐包判据 + 根上汇总（含全仓文档引用）；`--write` 原样交给汇总器。 */
async function audit(args: readonly string[]): Promise<number> {
  const scan = await scanPackages(await workspacePackages(process.cwd()));
  const report = spawn("node", [join(here, "audit/summarize.ts"), ...args], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  report.stdin?.on("error", () => {});
  report.stdin?.end(scan.lines.join("\n") + "\n");
  const reportCode = await wait(report);
  // 文档判据、部署值读点判据、目录名一致性、发布包 repository 一致性、测试夹具入库都是**全仓**的（逐包扫描
  // 看不到别的包的 md / 别的层的读点 / 别的包的目录名 / 根清单的 url / 别的包的夹具），所以挂在根汇总这一步，
  // 与逐包结果一起出。几条都要跑完再汇总退出码——只跑第一条会让另一条的红被「前一条没过」挡在报告之外。
  const globalCodes = await Promise.all(
    [
      "audit/docs-scan.ts",
      "audit/deploy-scan.ts",
      "audit/package-dirs-scan.ts",
      "audit/repository-fields-scan.ts",
      "audit/fixture-files-scan.ts",
      "audit/endpoint-names-scan.ts",
    ].map(async (script) => await wait(spawn("node", [join(here, script)], { stdio: "inherit" }))),
  );
  const globalFailed = globalCodes.find((code) => code !== 0);
  if (globalFailed !== undefined) return globalFailed;
  if (reportCode !== 0) return reportCode;
  return scan.failed ? 1 : 0;
}

/** `--github` 翻译成 GitHub Packages 的地址；其余参数原样交给发布器。 */
async function publish(args: readonly string[]): Promise<number> {
  const github = args.includes("--github");
  const rest = args.filter((arg) => arg !== "--github");
  return await publishRun(
    process.cwd(),
    github ? [...rest, "--registry", GITHUB_PACKAGES_REGISTRY] : rest,
  );
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === "build") return await build(rest);
  if (command === "audit") return await audit(rest);
  if (command === "publish") return await publish(rest);
  if (command === "verify-release") return await acceptanceRun(rest);
  if (command === "version") return await versionRun(process.cwd(), rest);
  if (command === "clean") return await cleanRun(process.cwd());
  process.stderr.write(`devkit: 未知子命令 ${command}\n\n${USAGE}`);
  return 1;
}

process.exitCode = await main();
