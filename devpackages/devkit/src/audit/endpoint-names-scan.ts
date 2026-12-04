#!/usr/bin/env node
// `just audit` 的**端点三面文件名**与**混合职责**两步：都挂在根汇总（组名沿 `extends` 走，可能跨包——
// 逐包扫描看不见；混合职责要看跨包的同一个类，所以同样在根上跑）。
//
// 判据本身在 `endpoint-file-names.ts` 与 `mixed-row-responsibility.ts`；这里只做报告与退出码。
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { scanEndpointFileNames } from "./endpoint-file-names.ts";
import { findMixedRowViolations, type MixedSource } from "./mixed-row-responsibility.ts";
import { findBindingOwnershipViolations } from "./binding-ownership.ts";
import { findValueFaceViolations, type ValueFaceSource } from "./value-face.ts";
import { findServerWithoutEndpoint } from "./server-needs-endpoint.ts";

const root = process.cwd();
const { files, violations } = await scanEndpointFileNames(root);

// 一份带远程声明的文件都没扫到 = 判据没跑起来：**不能当通过**（与 `docs-scan.ts` / `package-dirs-scan.ts` 同口径）。
if (files === 0) {
  console.error("✗ 端点三面的文件名：一份带 `@RemoteGroup` / `@RemoteClient` 的源文件都没扫到（判据没跑起来，别当通过）");
  process.exit(1);
}

const label = "端点三面的文件名 = 组名 + 面后缀（判 " + String(files) + " 份带远程声明的源文件";
let failed = false;
if (violations.length === 0) {
  console.log("✓ " + label + "）");
} else {
  console.log("✗ " + label + "，" + String(violations.length) + " 处不符）");
  for (const violation of violations) {
    console.log("    " + violation.file + "  （" + violation.className + "，面 " + violation.face + "）");
    console.log(
      "      ↳ " +
        (violation.problem === "unknown-group"
          ? "组名解析不出来：实现类要 `extends` 契约类（`@RemoteGroup({ name })` 只在契约上写一次）"
          : violation.problem === "misplaced"
            ? "端点宿主行必须住 `src/server/`：该放 " + violation.expected
            : "组名是 `" + violation.group + "`：文件该叫 " + violation.expected),
    );
  }
  failed = true;
}

// 混合职责：装上游插件 + 登记端点描述不许在同一个类的 `onInit` 里。
const sources = await allSources(root);
const mixed = await findMixedRowViolations(sources);
const mixedLabel = "装插件与登记端点不混在同一个 onInit（判 " + String(mixed.classes) + " 个有 onInit 的类";
if (mixed.classes === 0) {
  console.error("✗ 混合职责：一个有 `onInit` 的类都没扫到（判据没跑起来，别当通过）");
  process.exit(1);
}
if (mixed.violations.length === 0) {
  console.log("✓ " + mixedLabel + "）");
} else {
  console.log("✗ " + mixedLabel + "，" + String(mixed.violations.length) + " 处混写）");
  for (const violation of mixed.violations) {
    console.log("    " + violation.file + "  （" + violation.className + "）");
    console.log("      ↳ 同一个 onInit 里做了两件事：" + violation.actions.join(" + "));
    console.log("        装上游插件是**能力**，登记端点描述是**wire 面**：拆成两行（host service 一行、`server/<组>.endpoint.ts` 一行）");
  }
  failed = true;
}

// 绑定归属：@RemoteGroup 的绑定字段只在 src/endpoint/ 的契约上声明。
const ownership = await findBindingOwnershipViolations(await remoteDeclaringSources(root));
const ownershipLabel =
  "绑定只在 src/endpoint/ 的契约上声明（判 " + String(ownership.contractBindings) + " 处契约绑定";
if (ownership.contractBindings === 0) {
  console.error(
    "✗ 绑定归属：契约面上一处 @RemoteGroup 绑定都没扫到（判据没跑起来，别当通过）",
  );
  process.exit(1);
}
if (ownership.violations.length === 0) {
  console.log("✓ " + ownershipLabel + "）");
} else {
  console.log("✗ " + ownershipLabel + "，" + String(ownership.violations.length) + " 处写在契约之外）");
  for (const violation of ownership.violations) {
    console.log("    " + violation.file + "  （" + violation.member + "）");
    console.log(
      "      ↳ 绑定只该写在 src/endpoint/ 的契约上：入口服务与客户端读的都是那一份；",
    );
    console.log(
      "        写在宿主行 / 适配行上是「写了却没人读」（适配行实例不进 store，入口服务遍历的正是 store）",
    );
  }
  failed = true;
}

// 值面污染 A/B：ui/client 面不得值引上游包根；品牌铸造器只许从本仓 contract 取。
const valueFace = await findValueFaceViolations(await allValueFaceSources(root));
const valueFaceLabel =
  "值面三条（client-ui 只住 ui / ui 不引包根 / brand 只住 contract）判 " +
  String(valueFace.files) +
  " 份文件（其中浏览器半 " +
  String(valueFace.browserFiles) +
  " 份";
if (valueFace.browserFiles === 0 || valueFace.files === 0) {
  console.error("✗ 值面三条：源文件 / ui 面文件一个都没扫到（判据没跑起来，别当通过）");
  process.exit(1);
}
if (valueFace.violations.length === 0) {
  console.log("✓ " + valueFaceLabel + "）");
} else {
  console.log("✗ " + valueFaceLabel + "，" + String(valueFace.violations.length) + " 处）");
  for (const violation of valueFace.violations) {
    console.log(
      "    " + violation.file + ":" + String(violation.line) + "  （" + violation.rule + "，" + violation.specifier + "）",
    );
    console.log("      ↳ " + violation.suggestion);
  }
  failed = true;
}

// **`server/` 只该在「这个包有 endpoint 面」时存在**（用户判据）。
const serverWithoutEndpoint = await findServerWithoutEndpoint(root);
if (serverWithoutEndpoint.length === 0) {
  console.log("✓ server/ 只在有 endpoint 面的包里");
} else {
  console.log("✗ server/ 只在有 endpoint 面的包里（" + String(serverWithoutEndpoint.length) + " 处）");
  for (const violation of serverWithoutEndpoint) {
    console.log("    " + violation.directory + "/");
    console.log("      ↳ 该包没有 src/endpoint/。server/ 是端点契约的服务端实现那一面，没有端点契约就没有它。" +
      "装配函数（provideXxx）该在包根或它自己那面，不在 server/。");
  }
  failed = true;
}

process.exit(failed ? 1 : 0);

/**
 * 全仓源码（值面判据的输入：**不限标记**，任何 ui / client 文件都可能是污染点）。
 *
 * 与另外两个收集器分开：那两个分别按 `onInit` / `@RemoteGroup` 预筛，而这里要的是
 * 「浏览器半的全部文件」——按标记预筛会漏掉那些只 import 了上游包根、别的一个特征都没有的文件。
 * @param root - 仓库根。
 * @returns 源文件（已剪 `__tests__`）。
 */
async function allValueFaceSources(workspace: string): Promise<ValueFaceSource[]> {
  const found: ValueFaceSource[] = [];
  const groupRoots = join(workspace, "packages");
  for (const layer of await readdir(groupRoots, { withFileTypes: true }).catch(() => [])) {
    if (!layer.isDirectory()) continue;
    const layerDir = join(groupRoots, layer.name);
    for (const pkg of await readdir(layerDir, { withFileTypes: true }).catch(() => [])) {
      if (!pkg.isDirectory()) continue;
      found.push(...(await underAll(workspace, join(layerDir, pkg.name, "src"))));
    }
  }
  return found;
}

/**
 * 递归收全部 `.ts` / `.tsx`（剪 node_modules / __tests__ / dist / target）。
 * @param workspace - 仓库根。
 * @param dir - 当前目录。
 * @returns 源文件。
 */
async function underAll(workspace: string, dir: string): Promise<ValueFaceSource[]> {
  const found: ValueFaceSource[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "__tests__", "dist", "target"].includes(entry.name)) continue;
      found.push(...(await underAll(workspace, path)));
      continue;
    }
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    found.push({ file: relative(workspace, path).split("\\").join("/"), source: await readFile(path, "utf8") });
  }
  return found;
}

/**
 * 全仓**声明了 @RemoteGroup 的**源码（绑定归属判据的输入）。
 *
 * 与 {@link allSources} 分开：那个按 "onInit" 预筛（混合职责判据要的是有生命周期的类），
 * 而契约文件通常没有 onInit——用同一份会把绑定的 20 多个声明点全滤掉（实测只判到 1 处）。
 * @param root - 仓库根。
 * @returns 源文件。
 */
async function remoteDeclaringSources(workspace: string): Promise<MixedSource[]> {
  const found: MixedSource[] = [];
  const groupRoots = join(workspace, "packages");
  for (const layer of await readdir(groupRoots, { withFileTypes: true }).catch(() => [])) {
    if (!layer.isDirectory()) continue;
    const layerDir = join(groupRoots, layer.name);
    for (const pkg of await readdir(layerDir, { withFileTypes: true }).catch(() => [])) {
      if (!pkg.isDirectory()) continue;
      found.push(...(await underWith(workspace, join(layerDir, pkg.name, "src"), "@RemoteGroup")));
    }
  }
  return found;
}

/**
 * 递归收带指定标记的源码（剪 node_modules / __tests__ / dist）。
 * @param workspace - 仓库根。
 * @param dir - 当前目录。
 * @param marker - 预筛标记。
 * @returns 源文件。
 */
async function underWith(workspace: string, dir: string, marker: string): Promise<MixedSource[]> {
  const found: MixedSource[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name === "dist") continue;
      found.push(...(await underWith(workspace, path, marker)));
      continue;
    }
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    const source = await readFile(path, "utf8");
    if (!source.includes(marker)) continue;
    found.push({ file: relative(workspace, path).split("\\").join("/"), source });
  }
  return found;
}

/**
 * 全仓源码（只生产代码：\`__tests__\` 不参与——测试里装整个应用是正当的）。
 * @param root - 仓库根。
 * @returns 源文件。
 */
async function allSources(workspace: string): Promise<MixedSource[]> {
  const found: MixedSource[] = [];
  const groupRoots = join(workspace, "packages");
  for (const layer of await readdir(groupRoots, { withFileTypes: true }).catch(() => [])) {
    if (!layer.isDirectory()) continue;
    const layerDir = join(groupRoots, layer.name);
    for (const pkg of await readdir(layerDir, { withFileTypes: true }).catch(() => [])) {
      if (!pkg.isDirectory()) continue;
      found.push(...(await under(workspace, join(layerDir, pkg.name, "src"))));
    }
  }
  return found;
}

/**
 * 递归收 `.ts` / `.tsx`（剪 `node_modules` / `__tests__` / `dist`）。
 * @param root - 仓库根。
 * @param dir - 当前目录。
 * @returns 源文件。
 */
async function under(workspace: string, dir: string): Promise<MixedSource[]> {
  const found: MixedSource[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name === "dist") continue;
      found.push(...(await under(workspace, path)));
      continue;
    }
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    // 预筛：没有 `onInit` 的文件不进 AST。
    const source = await readFile(path, "utf8");
    if (!source.includes("onInit")) continue;
    found.push({ file: relative(workspace, path).split("\\").join("/"), source });
  }
  return found;
}