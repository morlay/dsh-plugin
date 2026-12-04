// 判据：**`@RemoteClient()` 不覆盖显式写的方法**。
//
// 装饰器会给契约里声明的每个方法生成转发，但「类上自己写了实现」的方法必须保留——
// 否则 `override execute(...)`（多参、自己拼 wire 参数）会被生成的 `{ request: 实参[0] }` 顶掉，
// 症状是「只包了第一个实参、其余丢了」，而报错会漂到宿主侧的 `undefined` 上。
//
// 判据形态：原型上那个方法必须还是自己写的那份（不是生成的 `forwarded`）。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { CommandEndpointClient } from "../commands.endpoint.client.ts";

describe("`@RemoteClient()` 与显式实现", () => {
  test("手写的 `execute` 不被生成的转发覆盖", () => {
    const descriptor = Object.getOwnPropertyDescriptor(CommandEndpointClient.prototype, "execute");
    const source = String(descriptor?.value);
    expect(source, "原型上必须还有 `execute`").not.toBe("undefined");
    expect(
      source.includes("forwarded"),
      "`execute` 被 `@RemoteClient()` 生成的转发顶掉了：显式实现会丢参数",
    ).toBe(false);
  });
});
