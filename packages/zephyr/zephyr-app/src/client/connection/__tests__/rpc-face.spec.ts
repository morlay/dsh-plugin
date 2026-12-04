// 判据：浏览器 `connection.rpc` **就是上游那张面**——`call` 在、`open` 不在（上游说浏览器传输省略它）。
//
// 真机那次 `Uncaught TypeError: connection.rpc.call is not a function` 的根因是我们把上游的 `call` 写成了
// 自造的 `open`；这份契约一直没守卫，所以「少一条」活到了真机。这里的断言钉的是**上游组件看得见的那两位**。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { isRecord } from "../../shape.ts";
import { ClientConnectionDefault } from "../connection.service.ts";

/** 抓到的一次 fetch：URL、init 与请求体。 */
interface Captured {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: { readonly type?: string; readonly rpcId?: string; readonly method?: string };
}

/**
 * `fetch` 的第一个实参 → URL 文本（替身只接字符串与 `Request`/`URL`）。
 * @param input - `RequestInfo | URL`。
 * @returns URL 文本。
 */
function urlTextOf(input: RequestInfo): string {
  return typeof input === "string" ? input : input.url;
}

/**
 * 一次 unary 请求的请求体（`{ type, rpcId, method }`）：读外部形状，逐格判过再收。
 * @param text - `init.body` 的文本。
 * @returns 收好的请求体。
 * @throws 不是 JSON 对象。
 */
function bodyOf(text: string): Captured["body"] {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new TypeError(`[spec] 请求体不是 JSON 对象：${text}`);
  return {
    ...(typeof parsed["type"] === "string" ? { type: parsed["type"] } : {}),
    ...(typeof parsed["rpcId"] === "string" ? { rpcId: parsed["rpcId"] } : {}),
    ...(typeof parsed["method"] === "string" ? { method: parsed["method"] } : {}),
  };
}

/**
 * 装一个只回一次应答的 `fetch` 替身。
 * @param reply - `result` 字段（`ConnectionRpcResult` 的形状）。
 * @returns 抓到的请求与还原函数。
 */
function stubFetch(reply: unknown): { captured: Captured[] } {
  const captured: Captured[] = [];
  const original = globalThis.fetch;
  // 形参与 `fetch` 同宽（`RequestInfo | URL`）：替身接的是 URL 字符串化的那一路。
  globalThis.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    // 替身只接字符串体（`createWebConnectionRpc` 里就是 `JSON.stringify(message)`）。
    const body = bodyOf(typeof init.body === "string" ? init.body : "");
    // `input` 是 `RequestInfo | URL`：URL 直接取 `href`，其余按字符串（替身只接字符串 URL）。
    captured.push({ url: input instanceof URL ? input.href : urlTextOf(input), init, body });
    return new Response(
      JSON.stringify({ type: "server-response", rpcId: body.rpcId, result: reply }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  onTestFinished(() => {
    globalThis.fetch = original;
  });
  return { captured };
}

describe("浏览器 connection 的 rpc 面", () => {
  test("`call` 在：按上游信封 POST，回 `result`（`ConnectionRpcResult`）", async () => {
    const { captured } = stubFetch({ ok: true, value: { items: [] } });
    const connection = new ClientConnectionDefault({ origin: "http://127.0.0.1:4321" });

    const outcome = await connection.rpc.call("/api", "sessionAdmin/rows", { args: {} });

    expect(outcome).toEqual({ ok: true, value: { items: [] } });
    const request = captured[0];
    if (request === undefined) throw new Error("`call` 没有发出请求");
    expect(request.url).toBe("http://127.0.0.1:4321/api/sessionAdmin/rows");
    expect(request.init.method).toBe("POST");
    expect(request.body.type, "信封类型与上游 `ClientRequest` 同形").toBe("client-request");
    expect(request.body.method).toBe("sessionAdmin/rows");
  });

  test("`open` 不在（上游说浏览器传输省略流载体）", () => {
    const connection = new ClientConnectionDefault({ origin: "http://127.0.0.1:4321" });
    expect(connection.rpc.open, "浏览器半没有 worker 本地流载体").toBeUndefined();
  });

  test("HTTP 失败按上游口径抛（不是回一个假结果）", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response("", { status: 502 }));
    onTestFinished(() => {
      globalThis.fetch = original;
    });
    const connection = new ClientConnectionDefault({ origin: "http://127.0.0.1:4321" });

    await expect(connection.rpc.call("/api", "x/y", {})).rejects.toThrow(/transport failure/u);
  });
});