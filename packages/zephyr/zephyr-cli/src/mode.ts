// 运行形态：**CLI 提供的只读值行**。
//
// 应用清单装全了 providers，但它要知道「这一次是 dev 还是 preview、数据目录在哪、端口给没给」。
// 这些是部署参数，只有装配面知道值——所以由 CLI 提供一行值，应用用 `inject(CliMode)` 读，
// 而不是去读环境变量（`AppEnv` 契约里已经写明这条规矩）。
import { InjectionToken } from "@morlay/zephyr";

/** 一次运行的部署参数。 */
export interface CliModeValues {
  /** 命令路径（`['dev']`、`['desktop', 'bundle']`）：形态由命令自己决定，不由一个枚举决定。 */
  readonly command: readonly string[];
  /** 工作区（`zephyr.config.ts` 所在目录，绝对路径）。 */
  readonly workspace: string;
  /** 装配根：dev 是工作区；build/preview 是闭包目录；插件命令自己按需要取。 */
  readonly profileDir: string;
  /** 已解析的数据目录（`$DSH_HOME`），绝对路径。 */
  readonly dataDir: string;
  /**
   * 新会话 / agent 的起始目录（从哪个项目目录开始干活）。
   *
   * **与 `profileDir` 是两件事**：打包形态的 `profileDir` 是只读的 `Resources/runtime`，
   * agent 不该在那儿干活；这个值才是「用户从哪启动的」。省略时由 `AppEnv` 回落到 `profileDir`。
   */
  readonly defaultWorkingDirectory?: string;
  /** 数据目录的原始写法（`workspace` / `xdg` / 绝对路径）。 */
  readonly dataDirSpec: string;
  /** 配置文件绝对路径。 */
  readonly configFile: string;
  /**
   * 监听端口：**启动器折叠后的那一份**（`--port` ⊕ 环境变量 `PORT`）。
   *
   * 环境变量是「启动器给的默认值」，折叠只在 `run.ts` 里做一次——框架层不读环境变量，
   * 装配面只拿这个值去 `configureWebStartup({ port })`。都没有就是 `undefined`（框架缺省 3080）。
   */
  readonly port?: number;
  /** 监听地址：同上（`--host` ⊕ 环境变量 `HOST`），缺省 `127.0.0.1`。 */
  readonly host?: string;
  /**
   * 打包形态（桌面壳的随包产物）：**由启动器判定**，装配面不读环境变量。
   *
   * 它只有一个消费者——`devProviders({ packaged })` 决定「哪些包当文件走 vite」。
   * 从 `command` / `profileDir` / `dataDirSpec` 都推不出来（打包与 dev 的 `command` 都是
   * `["desktop","dev"]`，`dataDirSpec` 两种形态都可以是 `xdg`），所以它是一个独立事实、由知道它的那一方填。
   *
   * **过渡脚手架**：T5 之后打包形态走 `productionProviders()`（静态前端、不起 vite），
   * 那时这个字段与 `devProviders` 的 `packaged` 参数一起删。
   */
  readonly packaged?: boolean;
}

/** 形态值令牌。 */
export const CliMode = InjectionToken<CliModeValues>("cli-mode");
