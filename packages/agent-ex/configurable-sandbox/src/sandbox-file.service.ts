// 默认读面：`<AppEnv.dataDir>/sandbox.toml`。
//
// **文件不存在就写一份默认的**：沙箱的规则不是「空着也能用」——一条 `rw` 都没有时只有工作区可写，
// 症状是 agent-browser 起不来、`XDG_CACHE_HOME` 写不进去。第一次启动就把可用集合落到文件里，
// 用户照着改，比让他从空文件猜语法强。
//
// 写失败（只读盘、权限）**不影响启动**：内置那份规则仍然生效（读面返回它），只记一条警告——
// 规则面缺失是产品问题，文件写不进去是环境问题，不该把启动挡住。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppEnv } from "@morlay/zephyr-app";
import { inject, Injectable, Logger } from "@morlay/zephyr";
import { SandboxFile } from "@morlay/configurable-sandbox/contract";
import { defaultSandboxToml } from "./defaults.ts";
import { errnoCodeOf } from "./shape.ts";

@Injectable()
export class SandboxFileDefault extends SandboxFile {
  /**
   * 数据根：`AppEnv` 是**唯一**来源（部署值由装配面给，包内不读进程环境）。
   *
   * 路径必须是 getter：字段初始化那一刻 `inject(AppEnv)` 还是注入占位，把路径在那里算死就永远
   * 拿到占位值（同包 `SandboxRulesDefault` 的惰性状态同一条理由）。
   */
  private readonly appEnv = inject(AppEnv);

  /** 配置文件路径：`<dataDir>/sandbox.toml`。 */
  get path(): string {
    return join(this.appEnv.values.dataDir, "sandbox.toml");
  }

  private readonly logger = inject.optional(Logger);

  /**
   * 诊断：`Logger` 是可选注入（纯规则装配里没有它），缺的时候拿到的是注入占位而不是实例。
   * 这里判一次成员类型，缺了就当没有——诊断丢了不影响规则面正确性。
   */
  private log(level: "info" | "warn", message: string, ...args: unknown[]): void {
    const sink = this.logger as { info?: unknown; warn?: unknown } | undefined;
    const write = sink?.[level];
    if (typeof write === "function") write.call(sink, message, ...args);
  }

  async read(): Promise<string | undefined> {
    try {
      return await readFile(this.path, "utf8");
    } catch (error) {
      if (errnoCodeOf(error) !== "ENOENT") {
        // 权限、路径是目录这类是环境问题：读成「没配规则」会让沙箱静默退回官方行为，比启动失败更难查。
        throw error;
      }
    }
    return await this.createDefault();
  }

  /** 首次启动：把默认规则落盘；写不进去就只在内存里用它，并记一条警告。 */
  private async createDefault(): Promise<string> {
    // 默认文本按**本机**的用户目录现算（`{{ env.* }}` 模板会在规则层展开时整份退化，见 `defaults.ts`）。
    const { text, skipped } = defaultSandboxToml(process.env);
    if (skipped.length > 0) {
      // 不给空规则、也不留依赖未设变量的模板：缺哪几条说清，剩下的照旧可用。
      this.log(
        "warn",
        "默认沙箱规则有 %d 条写不出来（环境变量未设：%s），这份文件会缺那几条：%s",
        skipped.length,
        skipped.join(" / "),
        this.path,
      );
    }
    try {
      await writeFile(this.path, text, { encoding: "utf8", flag: "wx" });
      this.log("info", "已创建默认沙箱规则：%s", this.path);
    } catch (error) {
      // `EEXIST`：并发启动时别人先写了，读回来用他的那份。其它错误：内置那份照样生效。
      if (errnoCodeOf(error) === "EEXIST") {
        return await readFile(this.path, "utf8").catch(() => text);
      }
      this.log("warn", "默认沙箱规则写不进去（%s），本次用内置那份：%s", this.path, String(error));
    }
    return text;
  }
}
