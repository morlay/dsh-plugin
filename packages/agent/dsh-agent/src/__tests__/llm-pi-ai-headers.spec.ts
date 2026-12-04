// provider 头里的环境引用（`Bearer ${OLLAMA_API_KEY}`）在挂载前解析成真值。
//
// 判据只有两类：取得到就替换（真值只进运行期 config），取不到就把这个头摘掉
// （绝不把引用字符串发成请求头）；其余字段与输入对象一概不动。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { resolveHeaderReferences } from "../llm-pi-ai-headers.ts";

/**
 * `providers` 段（config 是外部形状：按名字读，判过再用）。
 * @param config - 解析前后的 config。
 * @returns 段表。
 * @throws 没有 `providers`。
 */
function providersOf(config: unknown): Record<string, Record<string, unknown>> {
  const providers = propertyOf(config, "providers");
  if (typeof providers !== "object" || providers === null) {
    throw new TypeError("[spec] config 没有 providers");
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [route, profile] of Object.entries(providers)) {
    if (typeof profile === "object" && profile !== null) out[route] = recordOf(profile);
  }
  return out;
}

/**
 * 某个 provider 的某个头。
 * @param config - config。
 * @param name - 头名。
 * @returns 头值。
 */
function headerAt(config: unknown, name: string): unknown {
  const headers = providersOf(config)["ollama"]?.["headers"];
  return propertyOf(headers, name);
}

/**
 * 取一张表（用例读的是外部形状）。
 * @param value - 候选值。
 * @returns 同一张表。
 * @throws 它不是表。
 */
function recordOf(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError("[spec] 不是对象");
  return value;
}

/**
 * 判据：值是不是一张表。
 * @param value - 任意值。
 * @returns 是不是表。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读一个属性（外部形状的读口）。
 * @param holder - 任意值。
 * @param key - 键。
 * @returns 读到的值。
 */
function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return typeof holder === "object" && holder !== null ? Reflect.get(holder, key) : undefined;
}
/** 只回答一个变量的启动环境快照替身。 */
function lookupOf(entries: Record<string, string>) {
  return {
    get: (name: string) => {
      const value = entries[name];
      return value === undefined ? undefined : { value };
    },
  };
}

/** 一份带环境引用的 pi-ai config。 */
function configOf(headers: unknown): unknown {
  return {
    providers: {
      ollama: {
        apiKeyEnv: "OLLAMA_API_KEY",
        baseURL: "https://ollama.com",
        headers,
      },
    },
  };
}

describe("provider 头里的环境引用", () => {
  test("取得到就替换；输入对象不被修改", () => {
    const config = configOf({ Authorization: "Bearer ${OLLAMA_API_KEY}" });
    const resolved = resolveHeaderReferences(config, lookupOf({ OLLAMA_API_KEY: "sk-test" }));

    expect(resolved).toEqual({
      providers: {
        ollama: {
          apiKeyEnv: "OLLAMA_API_KEY",
          baseURL: "https://ollama.com",
          headers: { Authorization: "Bearer sk-test" },
        },
      },
    });
    // 装配层的 base 读的是这份 config：它必须仍是引用字符串，密钥不能进它。
    expect(headerAt(config, "Authorization")).toBe("Bearer ${OLLAMA_API_KEY}");
  });

  test("取不到（或空值）就把这个头摘掉，不发明细量", () => {
    for (const lookup of [lookupOf({}), lookupOf({ OLLAMA_API_KEY: "" }), undefined]) {
      const resolved = resolveHeaderReferences(
        configOf({ Authorization: "Bearer ${OLLAMA_API_KEY}" }),
        lookup,
      );
      expect(providersOf(resolved).ollama?.["headers"]).toBeUndefined();
    }
  });

  test("没有引用的头原样保留；非 headers 字段里的 ${…} 不动", () => {
    const config = {
      providers: {
        ollama: {
          displayName: "${NOT_A_REFERENCE}",
          headers: { "X-Tenant": "acme" },
        },
      },
    };
    expect(resolveHeaderReferences(config, lookupOf({}))).toEqual(config);
  });

  test("形状不认识时原样返回", () => {
    expect(resolveHeaderReferences(undefined, undefined)).toBeUndefined();
    expect(resolveHeaderReferences({ providers: [] }, undefined)).toEqual({ providers: [] });
  });
});