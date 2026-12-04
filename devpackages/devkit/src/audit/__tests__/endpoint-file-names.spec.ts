// 判据：端点三面的文件名 = 组名 + 面后缀（`endpoint-file-names.ts`）。
//
// 咬的错误：一组三个文件各按各自的旧习惯命名（`command-endpoint.ts` / `command-endpoint.service.ts` /
// `command-endpoint.client.ts`），加上 `subagents` 的宿主实现根本没有 server 文件——组名是三面唯一的
// 对齐键，漂了不会让任何东西报错，只会让下一个人找不到宿主实现在哪。
//
// 反证在这里造：`foo-endpoint.service.ts` 里放一个合格的宿主实现，**只**因为文件名不合规就红。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { endpointFileNameOf, fileStemOf, findEndpointFileViolations } from "../endpoint-file-names.ts";

/** 一份契约（组名声明在它上面）。 */
const CONTRACT = [
  '/** 契约。 */',
  '@RemoteGroup({ name: "commands" })',
  "export class CommandEndpoint {",
  "  @RemoteMethod() list(): string {",
  '    throw new Error("未实现");',
  "  }",
  "}",
].join("\n");

/** 宿主实现（`@RemoteGroup()` 无名，组名从契约继承）。 */
const HOST = [
  '/** 宿主实现。 */',
  "@RemoteGroup()",
  "export class CommandEndpointDefault extends CommandEndpoint {",
  "  override list(): string {",
  '    return "ok";',
  "  }",
  "}",
].join("\n");

/** 浏览器半（`@RemoteClient()`）。 */
const CLIENT = [
  '/** 浏览器半。 */',
  "@RemoteClient()",
  "export class CommandEndpointClient extends CommandEndpoint {}",
].join("\n");

/** 契约那一面（包内相对路径）。 */
const CONTRACT_FILE = {
  file: "packages/agent/dsh-probe/src/endpoint/commands.endpoint.ts",
  source: CONTRACT,
};

/** 浏览器半那一面。 */
const CLIENT_FILE = { file: "packages/agent/dsh-probe/src/ui/commands.endpoint.client.ts", source: CLIENT };

/** 一组合规的三面。 */
const CORRECT = [
  CONTRACT_FILE,
  { file: "packages/agent/dsh-probe/src/server/commands.endpoint.ts", source: HOST },
  CLIENT_FILE,
];

describe("端点三面的文件名 = 组名 + 面后缀", () => {
  test("组名的 kebab 形态：驼峰断开、全小写", () => {
    expect(fileStemOf("commands")).toBe("commands");
    expect(fileStemOf("fileUploads")).toBe("file-uploads");
    expect(fileStemOf("sessionReferenceResolver")).toBe("session-reference-resolver");
    expect(endpointFileNameOf("fileUploads", "server")).toBe("file-uploads.endpoint.ts");
  });

  test("三面按组名对齐的一个都不报", async () => {
    const report = await findEndpointFileViolations(CORRECT);
    expect(report.violations).toEqual([]);
    expect(report.files, "三面各一份，都真的被判了").toBe(3);
  });

  // 反证：内容完全合规，只是文件名还留着 `.service` 的老形态。
  test("`foo-endpoint.service.ts` 这种老形态就红，并给出该叫的名字", async () => {
    const { violations } = await findEndpointFileViolations([
      CONTRACT_FILE,
      { file: "packages/agent/dsh-probe/src/server/foo-endpoint.service.ts", source: HOST },
      CLIENT_FILE,
    ]);
    expect(violations).toEqual([
      {
        file: "packages/agent/dsh-probe/src/server/foo-endpoint.service.ts",
        className: "CommandEndpointDefault",
        face: "server",
        group: "commands",
        expected: "commands.endpoint.ts",
        problem: "name",
      },
    ]);
  });

  // 组名跨包解析：宿主实现住别的包，契约在别人家了也要认得出来（`subagents` 就是这个形状）。
  test("组名沿 `extends` 跨包解析", async () => {
    const { violations } = await findEndpointFileViolations([
      { file: "packages/agent/dsh-probe/src/endpoint/commands.endpoint.ts", source: CONTRACT },
      { file: "packages/agent/dsh-probe-loop/src/server/commands.endpoint.ts", source: HOST },
    ]);
    expect(violations).toEqual([]);
  });

  test("没继承契约的实现类：组名解析不出来也是红（注册时会抛的那一种）", async () => {
    const orphan = [
      '/** 没继承契约的实现。 */',
      "@RemoteGroup()",
      "export class OrphanEndpointDefault {",
      "  list(): string {",
      '    return "ok";',
      "  }",
      "}",
    ].join("\n");
    const { violations } = await findEndpointFileViolations([
      CONTRACT_FILE,
      { file: "packages/agent/dsh-probe/src/server/orphan.endpoint.server.ts", source: orphan },
    ]);
    expect(violations.map((violation) => [violation.className, violation.problem])).toEqual([
      ["OrphanEndpointDefault", "unknown-group"],
    ]);
  });

  // 不承载组的文件不进口：`src/endpoint/` 里的共享词汇（`session-id.ts` 这类）不是「某组的契约」。
  test("没有远程声明的文件一律不判", async () => {
    const shared = "export const SessionId = (value: string): string => value;";
    expect(
      await findEndpointFileViolations([
        { file: "packages/agent/dsh-probe/src/endpoint/session-id.ts", source: shared },
        { file: "packages/agent/dsh-probe/src/ui/whatever.helper.ts", source: shared },
      ]),
    ).toEqual({ files: 0, violations: [] });
  });

  // 上游组的宿主侧文件没有实现类（只有 `provide<组>Endpoint`）：名字由导出名认，别让它成为盲区。
  test("只有 `provide<组>Endpoint` 的宿主侧文件也按组名判", async () => {
    const wiring = [
      "/** 宿主侧装配。 */",
      'import { remoteDescriptor } from "@morlay/zephyr-app";',
      "export const provideFileUploadsEndpoint = [",
      '  remoteDescriptor(() => import("@deepseek-ai/dsh-client-file-upload/remote")),',
      "];",
    ].join("\n");
    const contract = [
      '/** API 契约。 */',
      '@RemoteGroup({ name: "fileUploads" })',
      "export class FileUploadsEndpoint {}",
    ].join("\n");
    const good = await findEndpointFileViolations([
      { file: "packages/agent/dsh-upload/src/endpoint/file-uploads.endpoint.ts", source: contract },
      { file: "packages/agent/dsh-upload/src/server/file-uploads.endpoint.ts", source: wiring },
    ]);
    expect(good.violations).toEqual([]);
    expect(good.files, "两份文件真的被判了（不是被跳过）").toBe(2);

    const bad = await findEndpointFileViolations([
      { file: "packages/agent/dsh-upload/src/endpoint/file-uploads.endpoint.ts", source: contract },
      { file: "packages/agent/dsh-upload/src/server/file-uploads-remote.provide.ts", source: wiring },
    ]);
    expect(bad.violations.map((violation) => [violation.face, violation.expected])).toEqual([
      ["server", "file-uploads.endpoint.ts"],
    ]);
  });


  // **r2①：端点宿主行必须住 src/server/**。过去 endpointFaceOf 只认三个目录，住在 src/ 顶层的宿主行
  // （dsh-shell/src/terminal.service.ts）一直是绿的——用户指出的正是这一条。
  test("端点宿主行住 src/ 顶层 → 红（misplaced），并指出该住哪", async () => {
    const { violations } = await findEndpointFileViolations([
      CONTRACT_FILE,
      { file: "packages/agent/dsh-probe/src/commands.service.ts", source: HOST },
      CLIENT_FILE,
    ]);
    expect(violations).toEqual([
      {
        file: "packages/agent/dsh-probe/src/commands.service.ts",
        className: "CommandEndpointDefault",
        face: "server",
        group: "commands",
        expected: "src/server/commands.endpoint.ts",
        problem: "misplaced",
      },
    ]);
  });

  test("端点宿主行住 ui/、住其它子目录 → 也红", async () => {
    for (const file of [
      "packages/agent/dsh-probe/src/ui/commands.service.ts",
      "packages/agent/dsh-probe/src/flows/commands.service.ts",
    ]) {
      const { violations } = await findEndpointFileViolations([CONTRACT_FILE, { file, source: HOST }]);
      expect(violations.map((violation) => [violation.file, violation.problem])).toEqual([
        [file, "misplaced"],
      ]);
    }
  });

  test("同一份宿主行住对地方（src/server/）→ 不报（正反两向的另一半）", async () => {
    const misplaced = await findEndpointFileViolations([
      CONTRACT_FILE,
      { file: "packages/agent/dsh-probe/src/commands.service.ts", source: HOST },
      CLIENT_FILE,
    ]);
    expect(misplaced.violations).toHaveLength(1);
    const inServer = await findEndpointFileViolations([
      CONTRACT_FILE,
      { file: "packages/agent/dsh-probe/src/server/commands.endpoint.ts", source: HOST },
      CLIENT_FILE,
    ]);
    expect(inServer.violations).toEqual([]);
  });

  test("extends fromCordis(契约, 上游类) 的适配行同样算端点宿主行（基类取第一个实参）", async () => {
    const adapted = [
      "/** 适配行：契约 + 上游实现。 */",
      "export class TerminalRow extends fromCordis(TerminalEndpoint, TerminalController) {}",
    ].join("\n");
    const terminalContract = [
      "/** 契约。 */",
      '@RemoteGroup({ name: "terminal" })',
      "export class TerminalEndpoint {}",
    ].join("\n");
    const { violations } = await findEndpointFileViolations([
      { file: "packages/agent/dsh-probe/src/endpoint/terminal.endpoint.ts", source: terminalContract },
      { file: "packages/agent/dsh-probe/src/terminal.service.ts", source: adapted },
    ]);
    expect(violations.map((violation) => [violation.className, violation.problem])).toEqual([
      ["TerminalRow", "misplaced"],
    ]);
  });
});
