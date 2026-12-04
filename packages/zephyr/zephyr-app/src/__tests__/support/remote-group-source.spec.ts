// **解析器自己的判据**：`@RemoteGroup` 的两条静态判据（`mounted-namespaces` / `remote-contract-methods`）
// 全部经由 `remoteGroupDeclarationsOf` 解析源码。它要是对新写法失配，那两条判据会以**指向别处**的红收场
// （上一轮就是这样：装饰器多一个 `descriptor` 字段 → 13 个契约扫不到 → 「这些 remote.<组> 有人在读，但没人挂」）。
//
// 所以这里把「判据不再对排版敏感」变成一条会红的用例，而不是一次人工检查。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { classAfter, remoteGroupDeclarationsOf } from "./remote-group-source.ts";

describe("`@RemoteGroup` 的源码解析", () => {
  test("单行 / 多行 / 多字段 / 字段顺序不同，都取得到组名", () => {
    // 夹具里刻意混用**任意字段名**（含历史名 `descriptor`）：解析器钉的是「从参数体里取 name」，
    // 它不该依赖任何具体字段名——那正是它比字面正则稳的原因。
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['@RemoteGroup({ name: "a" })', 'a'],
      ['@RemoteGroup({ name: "b", descriptor: X })', 'b'],
      ['@RemoteGroup({ descriptor: X, name: "c" })', 'c'],
      ['@RemoteGroup({\n  name: "d",\n  loadTypertRemote: () => import("p/remote"),\n})', 'd'],
      ["@RemoteGroup({ name: 'e' })", 'e'],
    ];
    for (const [source, expected] of cases) {
      const [declaration] = remoteGroupDeclarationsOf(source);
      expect(declaration?.name, `扫不到：${JSON.stringify(source)}`).toBe(expected);
    }
  });

  test("裸 `@RemoteGroup()` 是「无名」声明（宿主行），不产生组名", () => {
    const [declaration] = remoteGroupDeclarationsOf("@RemoteGroup()\nclass Row {}");
    expect(declaration, "裸调用也是一处声明（宿主行要靠它定位）").toBeDefined();
    expect(declaration?.name, "没写 name 就没有组名").toBeUndefined();
  });

  test("不跨过下一个装饰器：同一文件里的两个组各取各的组名", () => {
    const source = [
      '@RemoteGroup({ name: "first" })',
      'class A {',
      '  @RemoteMethod() ping() {}',
      '}',
      '@RemoteGroup({ name: "second" })',
      'class B {',
      '  @RemoteMethod() pong() {}',
      '}',
    ].join("\n");
    const declarations = remoteGroupDeclarationsOf(source);
    expect(declarations.map((declaration) => declaration.name)).toEqual(["first", "second"]);
    // 第一处的参数体不许把第二个组吃进来（贪婪匹配的典型症状）。
    expect(declarations[0]?.body, "参数体只到本处的 `)`").toBe('{ name: "first" }');
  });

  test("注释里的示例不算声明（文档里写 `@RemoteGroup({ name })` 很常见）", () => {
    const source = [
      '// 组名在 `@RemoteGroup({ name: "ghost" })` 上',
      '/** 也不该算：@RemoteGroup({ name: "ghost2" }) */',
      '@RemoteGroup({ name: "real" })',
      'class C {}',
    ].join("\n");
    expect(remoteGroupDeclarationsOf(source).map((declaration) => declaration.name)).toEqual(["real"]);
  });

  test("括号配对跳过字符串：`loadTypertRemote` 里的 import() 不吃掉声明的 `)`", () => {
    const source = [
      '@RemoteGroup({',
      '  name: "lazy",',
      '  loadTypertRemote: () => import("@deepseek-ai/x/remote"),',
      '})',
      'class D {}',
    ].join("\n");
    const [declaration] = remoteGroupDeclarationsOf(source);
    expect(declaration?.name).toBe('lazy');
    expect(declaration?.body).toContain('import("@deepseek-ai/x/remote")');
  });

  test("`classAfter`：装饰器与 class 之间隔几个装饰器都认得出 extends", () => {
    const source = [
      '@RemoteGroup()',
      '@Injectable()',
      'export class Row extends Contract {',
      '}',
    ].join("\n");
    expect(classAfter(source, 0)).toEqual({ row: "Row", contract: "Contract" });
  });

  test("`classAfter`：没有 extends 时给 undefined（不许把下一个类的 extends 借过来）", () => {
    const source = ['@RemoteGroup()', 'class Plain {', '}'].join("\n");
    expect(classAfter(source, 0)).toBeUndefined();
  });
});
