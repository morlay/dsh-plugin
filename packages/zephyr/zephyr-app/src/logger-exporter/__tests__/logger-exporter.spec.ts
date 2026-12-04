// 日志出口的三条判据：级别决定是否附栈、环境开关能关掉它、cordis message 映射成 OTel 记录。
//
// 附栈是为了排查被吞掉的失败（监听器抛错只剩一句 message），所以判据落在**输出文本**上；
// 映射那条咬的是「既有 `logger.*` 调用点一行不改也产出同构记录」（设计记录的判据 5）。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { logEntryOf, logLineOf } from "../logger-exporter.service.ts";

describe("日志出口", () => {
  test("info / debug 不带栈", () => {
    expect(logLineOf(["装配完成 %s", "ok"], 2)).toBe("装配完成 ok");
    expect(logLineOf(["调试"], 3)).toBe("调试");
  });

  test("警告与错误带调用栈（每一帧一行缩进）", () => {
    const line = logLineOf(['agent "x": 监听器抛错'], 1);
    expect(line.startsWith('agent "x": 监听器抛错\n')).toBe(true);
    expect(line).toContain("at ");
  });

  test("开关关掉时连警告也不带栈", () => {
    expect(logLineOf(["只是警告"], 1, false)).toBe("只是警告");
  });

  test("cordis message → 记录方法：级别映射与 log.logger 属性", () => {
    const error = logEntryOf({ level: 0, name: "spec", args: ["boom"] });
    expect(error.call, "cordis 0 = ERROR → `error`（severity 17）").toBe("error");
    expect(error.body.split("\n")[0], "正文就是那条消息").toBe("boom");
    expect(error.attributes, "作用域走 semconv 的 log.logger").toEqual({ "log.logger": "spec" });

    expect(logEntryOf({ level: 1, args: ["warn"] }).call, "1 = WARN → `warn`（13）").toBe("warn");
    expect(logEntryOf({ level: 2, args: ["info"] }).call, "2 = INFO → `info`（9）").toBe("info");
    expect(logEntryOf({ level: 3, args: ["debug"] }).call, "3 = DEBUG → `debug`（5）").toBe("debug");
    expect(logEntryOf({ level: 2, args: ["x"] }).attributes, "没有作用域就不写这一格").toBeUndefined();
  });
});
