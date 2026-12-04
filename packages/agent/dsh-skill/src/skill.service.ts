// 默认导出是上游的**服务类**；模块里另有同名具名导出（`SkillRegistry`），所以本地叫 `SkillRegistryService`。
import SkillRegistryService from "@deepseek-ai/dsh-skill";
import { Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { Skill } from "@morlay/dsh-skill/contract";

@Injectable()
export class SkillDefault extends fromCordis(Skill, SkillRegistryService) {
  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}