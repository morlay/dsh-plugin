// ToolFsSearch（工具/策略实现行）。
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import * as ToolFsSearchPlugin from "@deepseek-ai/dsh-tool-fs-search";
import { Subprocess } from "@morlay/dsh-subprocess/contract";
import {
  AgentScoped,
  SystemPrompt as SystemPromptContract,
  ToolRegistry,
  WorkingDirectory,
} from "@morlay/dsh-agent";

@AgentScoped()
@Injectable()
export class ToolFsSearch extends fromCordis(ToolFsSearchPlugin) {
  tools = inject(ToolRegistry);

  systemPrompt = inject(SystemPromptContract);

  subprocess = inject(Subprocess);

  workingDirectory = inject(WorkingDirectory);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      tools: this.tools,
      systemPrompt: this.systemPrompt,
      subprocess: this.subprocess,
      workingDirectory: this.workingDirectory,
    });
  }
}
