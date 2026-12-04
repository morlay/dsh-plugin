import { provide } from "@morlay/zephyr";
import { CommandEndpointDefault } from "./commands.endpoint.ts";
import { CommandRegistryDefault } from "@morlay/dsh-command";

export const provideCommand = provide([CommandRegistryDefault, CommandEndpointDefault]);