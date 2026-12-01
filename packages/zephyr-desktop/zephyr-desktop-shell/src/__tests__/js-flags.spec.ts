import { describe, expect, test } from "@morlay/zephyr/testing";
import { applyJsFlags, jsFlagsOf, MAIN_PROCESS_MAX_OLD_SPACE_MB } from "../js-flags.ts";

describe("主进程 V8 上限", () => {
  test("js-flags 把上限钉在 2048 MiB", () => {
    expect(MAIN_PROCESS_MAX_OLD_SPACE_MB).toBe(2048);
    expect(jsFlagsOf()).toBe("--max-old-space-size=2048");
  });

  test("applyJsFlags 把 flag 交给命令行（名字与值同源）", () => {
    const calls: [string, string | undefined][] = [];
    applyJsFlags({ appendSwitch: (name, value) => calls.push([name, value]) });
    expect(calls).toEqual([["js-flags", jsFlagsOf()]]);
  });
});