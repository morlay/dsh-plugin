// 测试夹具的入库判据：`packages/**/__tests__/**/fixtures/**` 里的每个文件都要在 `git ls-files` 里。
// 咬的错误是「夹具被 `.gitignore` 静默吞掉」：文件还在工作区（单机看着绿），但没进任何一次提交，
// 换台机器就是随机红。所以这里不只测求差，还造**真 git 仓库**测那句「被忽略」的定性——
// 定性靠 `git check-ignore` 的输出格式，只塞假数据会把最容易错的那一层一起假掉。
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { fixtureFilesOf, findUngittedFixtures, scanFixtureFiles } from "../fixture-files.ts";

/** 一次 git 调用（非同步：`node/no-sync` 是 error）。 */
async function git(cwd: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((done, fail) => {
    execFile("git", ["-C", cwd, ...args], (error, _stdout, stderr) =>
      error === null ? done() : fail(new Error(args.join(" ") + "：" + stderr)),
    );
  });
}

/**
 * 造一棵假仓库：`packages/a/b/src/__tests__/fixtures/` 里有一个普通夹具文件与一个夹具里的假包。
 * @param ignoreLines - `.gitignore` 的内容（按行）。
 * @param addFixturePackageDir - 要不要把假包那棵树 `git add` 进去。
 * @returns 仓库根。
 */
async function makeRepo(
  ignoreLines: readonly string[],
  addFixturePackageDir: boolean,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "devkit-fixtures-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const fixtures = join(root, "packages", "a", "b", "src", "__tests__", "fixtures");
  const fake = join(fixtures, "node_modules", "probe");
  await mkdir(fake, { recursive: true });
  await writeFile(join(root, ".gitignore"), ignoreLines.join("\n") + "\n", "utf8");
  await writeFile(join(fixtures, "package.json"), "{}\n", "utf8");
  await writeFile(join(fake, "package.json"), "{}\n", "utf8");
  await git(root, ["init", "--quiet"]);
  await git(root, [
    "add",
    "--",
    join("packages", "a", "b", "src", "__tests__", "fixtures", "package.json"),
  ]);
  if (addFixturePackageDir) {
    await git(root, [
      "add",
      "--force",
      "--",
      join(
        "packages",
        "a",
        "b",
        "src",
        "__tests__",
        "fixtures",
        "node_modules",
        "probe",
        "package.json",
      ),
    ]);
  }
  return root;
}

const PACKAGE_FIXTURE = "packages/a/b/src/__tests__/fixtures/package.json";
const FAKE_PACKAGE_FIXTURE = "packages/a/b/src/__tests__/fixtures/node_modules/probe/package.json";

describe("测试夹具全部入库", () => {
  test("全部入库 → 一个都不报", () => {
    const violations = findUngittedFixtures(
      [PACKAGE_FIXTURE, FAKE_PACKAGE_FIXTURE],
      new Set([PACKAGE_FIXTURE, FAKE_PACKAGE_FIXTURE]),
      new Map(),
    );
    expect(violations).toEqual([]);
  });

  test("被 .gitignore 吞掉的与只是没 add 的分两类报（前者带命中的规则）", () => {
    const violations = findUngittedFixtures(
      [PACKAGE_FIXTURE, FAKE_PACKAGE_FIXTURE],
      new Set([PACKAGE_FIXTURE]),
      new Map([[FAKE_PACKAGE_FIXTURE, ".gitignore:4:node_modules/"]]),
    );
    expect(violations).toEqual([
      { path: FAKE_PACKAGE_FIXTURE, kind: "ignored", rule: ".gitignore:4:node_modules/" },
    ]);
  });

  test("没被忽略、也没入库 → kind 是 untracked（`git add` 就好）", () => {
    const violations = findUngittedFixtures([PACKAGE_FIXTURE], new Set(), new Map());
    expect(violations).toEqual([{ path: PACKAGE_FIXTURE, kind: "untracked", rule: null }]);
  });

  test("只收 `__tests__` 下 `fixtures` 里的文件（夹具里的 node_modules 照样收）", async () => {
    const root = await makeRepo(["node_modules/"], false);
    await writeFile(
      join(root, "packages", "a", "b", "src", "__tests__", "probe.spec.ts"),
      "\n",
      "utf8",
    );
    expect(await fixtureFilesOf(root)).toEqual([FAKE_PACKAGE_FIXTURE, PACKAGE_FIXTURE]);
  });

  // 反向：`.gitignore` 只有 `node_modules/`（没有夹具豁免）时，夹具里的假包必须被判成「被忽略」。
  test("没有豁免 → 夹具里的假包被判成被 .gitignore 吞了，并指出是哪条规则", async () => {
    const root = await makeRepo(["node_modules/"], false);
    const scan = await scanFixtureFiles(root);
    expect(scan.files).toBe(2);
    expect(scan.violations).toHaveLength(1);
    const violation = scan.violations[0];
    expect(violation?.path).toBe(FAKE_PACKAGE_FIXTURE);
    expect(violation?.kind).toBe("ignored");
    expect(violation?.rule).toContain("node_modules/");
  });

  // 正向：通配豁免（根 `.gitignore` 的那两条）盖住它之后，同一棵树只剩「没 add」。
  test("通配豁免盖住之后 → 不再判成被忽略；`git add` 之后整条绿", async () => {
    const exempt = [
      "node_modules/",
      "!**/__tests__/**/fixtures/**/node_modules/",
      "!**/__tests__/**/fixtures/**/node_modules/**",
    ];
    const root = await makeRepo(exempt, false);
    const before = await scanFixtureFiles(root);
    expect(before.violations).toEqual([
      { path: FAKE_PACKAGE_FIXTURE, kind: "untracked", rule: null },
    ]);
    const added = await makeRepo(exempt, true);
    expect((await scanFixtureFiles(added)).violations).toEqual([]);
  });
});
