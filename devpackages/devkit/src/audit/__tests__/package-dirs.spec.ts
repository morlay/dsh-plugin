// 判据：`packages/<family>/<pkg>` 的末级目录名 = 包名去 scope（`just audit` 的「目录名 = 包名去 scope」）。
//
// 咬的错误：包名与目录名分叉（`packages/dsh-bundle/session-mode` 装 `@morlay/dsh-session-mode-profile`）。
// 分叉之后跨包引用要记两套名字，而错的那一套**不会报错**——死链、allowlist、注释全都静默指着不存在的目录。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { dirNameOf, findPackageDirViolations } from "../package-dirs.ts";

/** 一条工作区包记录（只填判据读的两个字段）。 */
function entry(dir: string, name: string): { dir: string; manifest: { name: string } } {
  return { dir: "/repo/" + dir, manifest: { name } };
}

describe("目录名 = 包名去 scope", () => {
  test("包名去 scope：作用域名与斜杠不参与目录名", () => {
    expect(dirNameOf("@morlay/dsh-session-mode-profile")).toBe("dsh-session-mode-profile");
    expect(dirNameOf("@morlay/better-session")).toBe("better-session");
    expect(dirNameOf("unscoped")).toBe("unscoped");
  });

  test("一致的目录一个都不报", () => {
    const violations = findPackageDirViolations(
      [
        entry("packages/dsh-bundle/dsh-session-mode-profile", "@morlay/dsh-session-mode-profile"),
        entry("packages/dsh-bundle/better-session", "@morlay/better-session"),
        entry("packages/agent/dsh-timeline", "@morlay/dsh-timeline"),
      ],
      "/repo",
    );
    expect(violations).toEqual([]);
  });

  // 反向：造一个不一致的目录（就是这次改名前的那一处），必须报出来，并给出该用的名字。
  test("目录名与包名分叉就报，并给出该改成什么", () => {
    const violations = findPackageDirViolations(
      [entry("packages/dsh-bundle/session-mode", "@morlay/dsh-session-mode-profile")],
      "/repo",
    );
    expect(violations).toEqual([
      {
        dir: "packages/dsh-bundle/session-mode",
        pkg: "@morlay/dsh-session-mode-profile",
        expected: "dsh-session-mode-profile",
      },
    ]);
  });
});
