// 会话日志**文件格式**的契约词汇：header / 事件的 JSON 形状与格式目录的类型。
//
// 上游把这一层拆成 `-format`（一代格式的读写与文件名）与 `-format-catalog`（把若干代格式与迁移链
// 组成一个目录）。这里只出**形状**；四个运行期值（两个文件名函数、目录构造与目录实例）在包根
// （宿主值面）——它们只被宿主侧用（落盘读取与导出），契约面转出它们会把上游运行时拖进浏览器闭包。
/** 一条落盘事件的 JSON 形状（写入磁盘的那份，不是内存里的事件）。 */
export type { SessionFormatEvent } from "@deepseek-ai/dsh-session-format";
/** 一份落盘 header 的 JSON 形状。 */
export type { SessionFormatHeader } from "@deepseek-ai/dsh-session-format";
/** 一份格式目录：若干代格式与迁移链组成的可读旧日志的目录。 */
export type { SessionFormatCatalog } from "@deepseek-ai/dsh-session-format";
