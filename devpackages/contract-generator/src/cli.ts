import { resolve } from "node:path";
import { generateContracts } from "./generate.ts";

// 预演 / 迁移用 CLI（**缺省不写产物**，只打印会生成什么）：
//
//   cli.ts <upstreamRoot> [--write] [--owner <本仓包名>…] [上游包名…]
//
// `--write` 才落盘。迁移是逐步做的：先生成、再看 diff、确认等价了才替换手写版。
// `--owner` 按**本仓包**筛（迁移时按包推进，比按上游包方便）。
const positional: string[] = [];
const owners: string[] = [];
let write = false;
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (argument === "--write") {
    write = true;
    continue;
  }
  if (argument === "--owner") {
    const next = process.argv[index + 1];
    if (next !== undefined) {
      owners.push(next);
      index += 1;
    }
    continue;
  }
  if (argument !== undefined) positional.push(argument);
}
const [upstreamRoot, ...packages] = positional;
if (upstreamRoot === undefined) {
  console.error("用法: cli.ts <upstreamRoot> [--write] [--owner <本仓包名>…] [上游包名…]");
  process.exit(1);
}
const artifacts = await generateContracts({
  upstreamRoot: resolve(upstreamRoot),
  packages,
  owners,
  write,
});
for (const artifact of artifacts) {
  console.log(artifact.owner + " (" + String(artifact.files.length) + " 个文件)");
  for (const file of artifact.files) {
    console.log("  " + file.path);
    if (!write) {
      const head = file.text.split(String.fromCharCode(10)).slice(0, 3).join(String.fromCharCode(10));
      console.log(head.replace(/^/gm, "    "));
    }
  }
}
