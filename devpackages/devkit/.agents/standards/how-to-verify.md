# 如何验证（devkit）

devkit 是构建期与审计工具的合体：没有运行期产物，判据都不需要起服务。通用证据矩阵见
[仓库根的 how-to-verify](../../../../.agents/standards/how-to-verify.md)，这里只写本包的接缝与命令。

## 判据

| 命令                                                             | 判什么                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| `pnpm exec vitest run devpackages/devkit`                        | 构建侧、审计侧与发布侧的 spec 全绿（分文件条数会漂，不写死）       |
| `pnpm exec devkit audit`                                         | 逐包判据 + 根上汇总（与 `just audit` 同一条命令）                  |
| `pnpm exec devkit build --filter <包>`                           | 单包构建与清单写回（与 `just build` 同一条命令）                   |
| `pnpm exec oxlint devpackages/devkit`                            | 规则与类型（仓库根 `.oxlintrc.json` 的 `typeAware` + `typeCheck`） |
| `pnpm exec oxfmt --check devpackages/devkit`                     | 格式                                                               |
| `pnpm install --lockfile-only` 后看 `pnpm-lock.yaml` 的 importer | 改过 `package.json` 时 lock 认识新依赖                             |

从仓库根跑（测试里有 `process.chdir` 的用例，cwd 由 vitest 的 fork 隔离）。

## 接缝

- **清单写回**（`src/build/package-exports.ts`）：`writeBuildManifest` 直接吃「入口 → 产物文件」
  的表（`entries` / `artifacts` / `clientEntry` / `bin` / `bundle.rows`），用例在临时目录里造一份最小
  `package.json` 喂给它，不跑真构建；判据落在 `src/build/__tests__/package-exports.spec.ts`——
  **产物齐没齐**与 `private` 分档是它的分支，`DEEPSEEK_HARNESS_VERSION` 由用例临时给。
- **patch 的表达式节点**（`src/build/patch-expr.ts`）：`jsExpr` 只剥函数源码外壳、不求值；`renderPatch` 认
  `{ __jsExpr }` 并写 `!!js <表达式>`（嵌在对象 / 数组里也照写），静态值仍是一行 JSON。判据到「产物里出现
  `!!js`、且不出现 `!js`」为止——**求值**是上游 Loader 的事，本层不 import 上游（见 `devpackages/AGENTS.md`
  红线①）。要复核求值就按路径读上游：`vendor/deepseek-harness/vendor/include/src/index.ts` 的
  `parseEntryYaml` + `vendor/deepseek-harness/vendor/loader/src/config/utils.ts` 的 `interpolate`，
  ctx 给 `{ dshHomePath }`（上游 app-boot 就是这么提供的），换一个 `DSH_HOME` 再看结果。
- **入口推导**（`src/build/compile.ts` 的 `planOf`）：用例在临时目录里造包（写 `exports`、
  `src/dsh-bundle.ts` 与 `bin`），断言推导出的 `entries` / `client` / `bundleSource`，不跑 rolldown
  （`src/build/__tests__/plan.spec.ts`）。
- **client 打包**（`src/build/cordis-client.ts`）：真跑 rolldown，产物在 js 运行时里执行一遍再看注入的
  `<style>` 与 class 映射；这一层用 happy-dom，靠**文件名**选环境（`src/build/__tests__/css.spec.dom.ts`，
  不写 `// @vitest-environment` 文件头——环境由 `vitest.config.ts` 的 projects 按后缀分）。
- **样式与资产**（`src/build/css.ts` / `src/build/assets.ts`）：`url()` 的处理用 `@supports` 内层 + `mask` 简写
  的样式文本钉住（正则最容易漏的形状）；资产两条策略各一条用例。
- **转译器注入的 helper**（`src/build/compile.ts` 的 `INJECTED_RUNTIME` / `hostBuildOptions`）：真跑一次
  rolldown 打一份带 legacy 装饰器的 fixture，再用**干净环境的 node 子进程**加载产物。两处坑：fixture 得自带
  `tsconfig.json`（legacy 开关只在 tsconfig 里，`target/**` 被根 tsconfig 排除，别在那儿建）；子进程不能继承
  vitest 的 `NODE_PATH`（指进 `.pnpm/node_modules`，那份 `@oxc-project/runtime` 会让「装不到」判不出来）与
  `NODE_OPTIONS`。对照组（同一注入被外置）必须报 `Cannot find package`——它是上面那条的分母，删了等于没判。
- **审计规则**（`src/audit/rules.ts`）：面边界、声明未用、上游包唯一化、扩展边界、类型纪律基线各一组用例；remote 声明另有 `remote-claims.spec.ts`。汇总器对空输入退出 1。
- **与上游名单对齐**（`src/build/__tests__/client-inline-safe.spec.ts`）：直接读
  `vendor/deepseek-harness/packages/client/tsdown.client.ts` 的 `INLINE_SAFE` 逐项比对。路径按文件位置
  解析，不依赖 cwd；**上游换形状时这条会红**，那是信号，不是噪声。

## 不许

- 不为过验收放宽断言（跳过用例、缩覆盖、改断言迁就实现）。`package-exports` 那条「产物没齐就不写」的
  用例删掉，等于把「清单写一半」放回来。
- 不在用例里手写一份"期望的清单"再喂回生成器：断言对着**行为**（产物齐了写什么、不齐写不写），不对着实现。
