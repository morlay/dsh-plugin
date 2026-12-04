// `repository` 的派生与写回：url 的真源是**根清单**，directory 是该包相对仓库根的路径。
// 判据是「根改一个字符，子包跟着变」「private 不写」「值没变就不碰文件」。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { jsonRecordOf } from "../../shape.ts";
import { onTestFinished } from "vitest";
import { repositoryFieldOf, writeRepositoryField } from "../repository.ts";

const URL = "https://github.com/morlay/zephyr.git";

async function makeRepo(rootManifest: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "devkit-repository-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), `${JSON.stringify(rootManifest, null, 2)}\n`);
  return root;
}

async function makePackage(
  root: string,
  directory: string,
  manifest: Record<string, unknown>,
): Promise<string> {
  const cwd = join(root, directory);
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return cwd;
}

describe("repositoryFieldOf", () => {
  test("url 来自根清单，directory 是该包相对仓库根的路径", async () => {
    const root = await makeRepo({ name: "zephyr", repository: { type: "git", url: URL } });
    const cwd = await makePackage(root, "packages/zephyr/zephyr", { name: "@morlay/zephyr" });
    expect(await repositoryFieldOf(root, cwd)).toEqual({
      type: "git",
      url: URL,
      directory: "packages/zephyr/zephyr",
    });
  });

  test("根清单的 type 缺省是 git", async () => {
    const root = await makeRepo({ repository: { url: URL } });
    const cwd = await makePackage(root, "packages/a/b", { name: "@morlay/b" });
    expect((await repositoryFieldOf(root, cwd))?.type).toBe("git");
  });

  test("根清单没有 repository.url 时什么都不派生（清单原值留着）", async () => {
    const root = await makeRepo({ name: "zephyr" });
    const cwd = await makePackage(root, "packages/a/b", { name: "@morlay/b" });
    expect(await repositoryFieldOf(root, cwd)).toBeUndefined();
  });
});

describe("writeRepositoryField", () => {
  test("写三件套；值已经一样时一个字都不写（缩进、键序都不动）", async () => {
    const cwd = await makeRepo({
      name: "@morlay/b",
      repository: { type: "git", url: URL, directory: "packages/a/b" },
    });
    const path = join(cwd, "package.json");
    // 手写格式（4 空格缩进）：值对了就不该被重排。
    const handwritten = `${JSON.stringify(JSON.parse(await readFile(path, "utf8")), null, 4)}\n`;
    await writeFile(path, handwritten);
    await writeRepositoryField(cwd, { type: "git", url: URL, directory: "packages/a/b" });
    expect(await readFile(path, "utf8")).toBe(handwritten);
  });

  test("值不对时改回派生值（手工改错被覆盖）", async () => {
    const cwd = await makeRepo({
      name: "@morlay/b",
      repository: { type: "git", url: "https://github.com/morlay/dsh-plugin.git" },
    });
    await writeRepositoryField(cwd, { type: "git", url: URL, directory: "packages/a/b" });
    const manifest = jsonRecordOf(await readFile(join(cwd, "package.json"), "utf8"), "package.json");
    expect(manifest["repository"]).toEqual({ type: "git", url: URL, directory: "packages/a/b" });
  });

  test("private 包不写", async () => {
    const cwd = await makeRepo({ name: "@local/x", private: true });
    await writeRepositoryField(cwd, { type: "git", url: URL, directory: "packages/a/b" });
    const manifest = jsonRecordOf(await readFile(join(cwd, "package.json"), "utf8"), "package.json");
    expect(manifest["repository"]).toBeUndefined();
  });
});
