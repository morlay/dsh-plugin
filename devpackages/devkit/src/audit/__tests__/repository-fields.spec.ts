// 发布包 `repository` 的判据：三件套必须等于「根清单 url + 该包相对路径」。
// 判的是「手工改错 / 换了目录没重跑 build」这两类——它们都不报错，只在 npm 页面上歪。
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { WorkspacePackage } from "../../workspace/packages.ts";
import { findRepositoryViolations } from "../repository-fields.ts";

const ROOT = "/repo";
const URL = "https://github.com/morlay/zephyr.git";
const rootManifest = { name: "zephyr", repository: { type: "git", url: URL } };

function pkg(directory: string, manifest: Record<string, unknown>): WorkspacePackage {
  return { dir: ROOT + "/" + directory, manifest };
}

describe("发布包 repository 一致性", () => {
  test("三件套齐且等于根 url + 相对路径 → 不红（键序不同不算差异）", () => {
    const violations = findRepositoryViolations(
      [
        pkg("packages/a/b", {
          repository: { directory: "packages/a/b", url: URL, type: "git" },
        }),
      ],
      ROOT,
      rootManifest,
    );
    expect(violations).toEqual([]);
  });

  test("url 被手工改错 / 缺 directory / 整个缺失 → 都红，并报出该是什么", () => {
    const violations = findRepositoryViolations(
      [
        pkg("packages/a/x", {
          repository: { type: "git", url: "https://github.com/morlay/dsh-plugin.git" },
        }),
        pkg("packages/a/y", { repository: { type: "git", url: URL } }),
        pkg("packages/a/z", {}),
      ],
      ROOT,
      rootManifest,
    );
    expect(violations.map((violation) => violation.dir)).toEqual([
      "packages/a/x",
      "packages/a/y",
      "packages/a/z",
    ]);
    expect(violations[0]?.expected).toEqual({
      type: "git",
      url: URL,
      directory: "packages/a/x",
    });
  });

  test("private 包不判（不进 registry，写不写都不是错）", () => {
    const violations = findRepositoryViolations(
      [pkg("packages/a/b", { private: true })],
      ROOT,
      rootManifest,
    );
    expect(violations).toEqual([]);
  });

  test("根清单没有 repository.url → 判不了，不红", () => {
    const violations = findRepositoryViolations([pkg("packages/a/b", {})], ROOT, {
      name: "zephyr",
    });
    expect(violations).toEqual([]);
  });
});
