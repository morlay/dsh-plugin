// **生成物路径的唯一 home**：几条判据的事实来源（「这一组的上游有没有 typert 产物」只在上游 `exports` 里）。
//
// 为什么单独一个文件：`rules/base.ts` 与 `index.ts` 都要用它，而「路径写一处」是硬要求——
// 两个文件各写一份就会在改落点时漏掉一处。

/**
 * **上游包 exports 清单的路径**（相对仓库根）。
 *
 * 由 `vendor/just prebuild` 的 `package-exports` 步骤生成（清单与 `exclude` 在 `vendor/steps.ts`）。
 * 插件按「从 cwd 往上找 `pnpm-workspace.yaml`」得到仓库根后拼它——不靠 `__dirname`
 * （oxlint 加载插件的路径口径不稳定）。
 */
export const PACKAGE_EXPORTS_MANIFEST = "vendor/deepseek-harness/package-exports.json";
