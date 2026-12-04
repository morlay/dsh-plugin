// `ApiTiming` 的判据：一次 HTTP 请求**恰好一行**记录（首字节 + total + 状态 + 正文大小），
// 一条 upgrade socket 首帧一行；两条都经 `Logger` → sdk-logs 的 exporter（默认一行 OTLP Logs JSON，
// `ZEPHYR_LOG_FORMAT=text` 退回人读）。
//
// 计时只写日志，所以每条用例同时咬住「响应没被改」：状态码与正文照旧；多次 `write` 也只记一次首字节。
import { createServer, type Server } from "node:http";
import { PassThrough } from "node:stream";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { vi } from "vitest";
import { Logger } from "../../logging/logger.service.ts";
import { OtelLogger } from "../../logging/otel-logger.service.ts";
import { isRecord } from "../../client/shape.ts";
import { ApiTiming } from "../api-timing.service.ts";

/** 一条抓到的记录：原始行 + 解析结果。 */
interface CapturedRecord {
  readonly line: string;
  readonly record: {
    readonly severityNumber?: number;
    readonly severityText?: string;
    readonly body?: string;
    readonly attributes?: Record<string, unknown>;
    readonly resource?: Record<string, unknown>;
    readonly traceId?: string;
  };
}

/**
 * 解析一行 JSON 记录（判据只看这几格：OTLP Logs 的必需字段）。
 * @param line - stdout 的一行。
 * @returns 记录（只留判据要用的字段）。
 * @throws 不是 JSON 对象 / 缺必需字段。
 */
function logRecordOf(line: string): CapturedRecord["record"] {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed)) throw new TypeError(`[spec] 日志行不是 JSON 对象：${line}`);
  const body = parsed["body"];
  const severityNumber = parsed["severityNumber"];
  const resource = parsed["resource"];
  if (typeof body !== "string" || typeof severityNumber !== "number" || !isRecord(resource))
    throw new TypeError(`[spec] 日志行缺必需字段：${line}`);
  const attributes = parsed["attributes"];
  return {
    severityNumber,
    ...(typeof parsed["severityText"] === "string" ? { severityText: parsed["severityText"] } : {}),
    body,
    ...(isRecord(attributes) ? { attributes } : {}),
    resource,
    ...(typeof parsed["traceId"] === "string" ? { traceId: parsed["traceId"] } : {}),
  };
}

/**
 * 接管 stdout（日志只走 `process.stdout`，不受 logger 级别过滤）。
 * @returns 抓取面。
 */
function captureStdout(): {
  records: () => CapturedRecord[];
  lines: () => string[];
  stop: () => void;
} {
  const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const lines = (): string[] => spy.mock.calls.map(([chunk]) => String(chunk));
  return {
    lines,
    records: () => lines().map((line) => ({ line, record: logRecordOf(line) })),
    stop: () => {
      spy.mockRestore();
    },
  };
}

/**
 * 起一份只装日志两层 + 计时的最小装配（`Logger` 依赖 sdk-logs 的 provider，所以必须过装配）。
 * @returns app 与计时面。
 */
async function timingOf(): Promise<{ app: App; timing: ApiTiming }> {
  const app = await bootstrapApplication({
    providers: [OtelLogger, Logger, ApiTiming],
    timeoutMs: 10_000,
  });
  return { app, timing: app.get(ApiTiming) };
}

/**
 * 起一个只听随机端口的服务。
 * @param server - 已建好的 http 服务。
 * @returns 根 URL 与关闭函数（`close` 是箭头函数：拆结构出来用不丢 `this`）。
 */
async function listenOf(
  server: Server,
): Promise<{ base: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    base: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

describe("ApiTiming", () => {
  test("一次请求恰好一行 JSON：semconv 属性与 resource 都在，响应照旧", async () => {
    const captured = captureStdout();
    const { app, timing } = await timingOf();
    const server = createServer((req, res) => {
      timing.track(req, res);
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    const { base, close } = await listenOf(server);
    let status = 0;
    let body = "";
    try {
      const response = await fetch(`${base}/api/session/list`);
      status = response.status;
      body = await response.text();
    } finally {
      await close();
      await app.dispose();
    }
    const records = captured.records();
    captured.stop();
    expect(status, "计时不改响应状态").toBe(200);
    expect(body, "计时不改正文").toBe("ok");
    expect(records, "一次请求一行").toHaveLength(1);
    const [only] = records;
    expect(only?.record.body).toBe("http request");
    expect(only?.record.attributes).toMatchObject({
      "http.request.method": "GET",
      "url.path": "/api/session/list",
      "http.response.status_code": 200,
      "http.response.body.size": 2,
    });
    expect(typeof only?.record.attributes?.["duration_ms"], "total 在场").toBe("number");
    expect(typeof only?.record.attributes?.["first_byte_ms"], "首字节在场").toBe("number");
    expect(only?.record.resource?.["service.name"], "resource 由 provider 带上").toBeTruthy();
    expect(only?.record.traceId, "没有 span 就不写 traceId").toBeUndefined();
    expect(only?.line.endsWith("\n"), "一行一条").toBe(true);
  });

  test("404 也有一行：状态码与耗时照样带", async () => {
    const captured = captureStdout();
    const { app, timing } = await timingOf();
    const server = createServer((req, res) => {
      timing.track(req, res);
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("missing");
    });
    const { base, close } = await listenOf(server);
    let status = 0;
    try {
      const response = await fetch(`${base}/api/nowhere`);
      status = response.status;
      await response.text();
    } finally {
      await close();
      await app.dispose();
    }
    const records = captured.records();
    captured.stop();
    expect(status).toBe(404);
    expect(records).toHaveLength(1);
    expect(records[0]?.record.severityNumber, "4xx 记 WARN（13）").toBe(13);
    expect(records[0]?.record.attributes).toMatchObject({
      "url.path": "/api/nowhere",
      "http.response.status_code": 404,
    });
  });

  test("写多次 body：首字节只记一次，仍是一行，正文大小是总和", async () => {
    const captured = captureStdout();
    const { app, timing } = await timingOf();
    const server = createServer((req, res) => {
      timing.track(req, res);
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("a");
      res.write("b");
      res.end("c");
    });
    const { base, close } = await listenOf(server);
    let body = "";
    try {
      const response = await fetch(`${base}/api/stream`);
      body = await response.text();
    } finally {
      await close();
      await app.dispose();
    }
    const records = captured.records();
    captured.stop();
    expect(body, "分三次写出去，正文原样拼回来").toBe("abc");
    expect(records, "多次写出只记一次首字节").toHaveLength(1);
    expect(records[0]?.record.attributes?.["http.response.body.size"]).toBe(3);
  });

  test("text 格式：同样的字段，一行人读", async () => {
    const captured = captureStdout();
    const { app, timing } = await timingOf();
    const server = createServer((req, res) => {
      timing.track(req, res);
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    const previous = process.env.ZEPHYR_LOG_FORMAT;
    process.env.ZEPHYR_LOG_FORMAT = "text";
    const { base, close } = await listenOf(server);
    try {
      const response = await fetch(`${base}/api/session/list`);
      await response.text();
    } finally {
      await close();
      await app.dispose();
      if (previous === undefined) delete process.env.ZEPHYR_LOG_FORMAT;
      else process.env.ZEPHYR_LOG_FORMAT = previous;
    }
    const lines = captured.lines();
    captured.stop();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("INFO http request");
    expect(lines[0]).toContain("http.request.method=GET");
    expect(lines[0]).toContain("url.path=/api/session/list");
    expect(lines[0]).toContain("http.response.status_code=200");
    expect(lines[0]).toContain("duration_ms=");
  });

  test("upgrade 交接的 socket：第一条写出即首帧，只打一行", async () => {
    const captured = captureStdout();
    const { app, timing } = await timingOf();
    const socket = new PassThrough();
    const elapsed = timing.trackSocket(socket, "/api/remote.mux");
    socket.write("first");
    socket.write("second");
    const records = captured.records();
    captured.stop();
    await app.dispose();
    expect(records).toHaveLength(1);
    expect(records[0]?.record.body).toBe("mux first frame");
    expect(records[0]?.record.attributes).toMatchObject({ "url.path": "/api/remote.mux" });
    expect(typeof records[0]?.record.attributes?.["duration_ms"]).toBe("number");
    expect(typeof elapsed(), "收尾能读到已过毫秒数").toBe("number");
  });
});