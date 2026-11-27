// 默认启动值：**从配置取**（`configureWebStartup({ host, port })`），缺省 `127.0.0.1:3080`。
//
// 这里不读环境变量：端口 / 地址是部署值，只有启动器知道值（`zephyr dev` 的 `--port` ⊕ `PORT` 在 CLI 那一侧
// 折叠好再交进来，见 `zephyr-cli/src/run.ts` 的 `CliModeValues.port`）。
//
// 配置从**构造参数**进来：`configure(WebStartupDefault, …)` 绑到条目后，zephyr 用 `new impl(Config(config))`
// 建实例（`bootstrap.ts` 的 `createRow`），配置只有落在构造参数上才收得到；写成类字段初值的话装配面的覆盖
// 会被静默丢掉——那正是这一票要修掉的东西（`values` 因此也在这里定，不在字段初值里）。
import { Injectable } from "@morlay/zephyr";
import {
  WebStartup,
  type WebStartupConfig,
  type WebStartupValues,
} from "./web-startup.contract.ts";

/** 缺省监听地址（两处消费方——`WebServer` 与壳——都按这个值打开页面）。 */
const DEFAULT_HOST = "127.0.0.1";

/** 缺省端口：`zephyr dev` 零配置时的地址就是 `http://127.0.0.1:3080/`。 */
const DEFAULT_PORT = 3080;

@Injectable()
export class WebStartupDefault extends WebStartup {
  /**
   * 行配置的归一化：`configure(WebStartupDefault, { port })` 的 patch 要靠它落地，缺省值也只在这里补一份。
   * @param input - 装配面给的补丁。
   * @returns 归一化后的 `host` / `port`（一定都有值）。
   */
  static Config(input?: WebStartupConfig): { readonly host: string; readonly port: number } {
    return { host: input?.host ?? DEFAULT_HOST, port: input?.port ?? DEFAULT_PORT };
  }

  /**
   * 比契约更窄：**本类的 `values` 一定带 `host` / `port`**（`Config` 必然补齐）。
   *
   * 契约上两者是可选的（各包手写的替身只给端口也成立），窄这一层是给这里加守卫：谁把缺省值删了，
   * 编译就报错，而不是让「零配置起来还听得见 3080」这条事实悄悄消失。
   */
  readonly values: WebStartupValues & { readonly host: string; readonly port: number };

  /**
   * @param config - 装配面经 `configure` 绑定的覆盖；缺省项用本类的默认值。
   */
  constructor(config?: WebStartupConfig) {
    super();
    const { host, port } = WebStartupDefault.Config(config);
    this.values = { trustedHosts: [], host, port };
  }
}
