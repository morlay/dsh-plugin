// 「对话管理」页面：已归档会话的搜索、归档 / 取消归档、导出、删除，以及导入为新会话与 token 用量统计。
//
// 页面上只有**日常管理**与**读**两类动作（归档 / 取消归档 / 导出 / 删除 / 导入 / 统计）。修复、事件定位、
// 体检、整理数据都是**运维动作**（无前因、或会停掉所有 agent），全部留在端点，页面不给入口：
// 「修某一条」的前提是「知道它坏了」，而日常列表给不出这个前因。
//
// 页面只读注入面（`t` + `ConversationManagerFace`），wire 与下载细节归 controller；列表的取数、
// 搜索防抖、分页、在途与失败保留旧行归 `useRowsQuery`，动作的提示 / 失败 / 在途归 `useActionFeedback`，
// 失败与成功都经同一套反馈面呈现，页面只渲染并把动作接到面上。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Button,
  IconCloseOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  Modal,
  Row,
  Spinner,
  Stack,
  Tag,
  Text,
  VisuallyHidden,
  relativeTime,
} from "@morlay/zephyr-ui";
import type { SessionUsageRange, SessionUsageValue } from "@morlay/session-rdb/endpoint";
import { useActionFeedback } from "../shared/action-feedback.ts";
import { Feedback } from "../shared/feedback.tsx";
import frameCss from "./conversation-manager-page.module.css";
import { ConversationManagerRequestError } from "./conversation-manager.controller.ts";
import type {
  ConversationImportStage,
  ConversationManagerFace,
} from "./conversation-manager.controller.ts";
import { failureCopy, failureText } from "./failure.ts";
import { FilterChip } from "./filter-chip.tsx";
import type { ConversationManagerTranslate } from "./locales.ts";
import { useRowsQuery } from "./rows-query.ts";
import type { ConversationRow } from "./rows-query.ts";
import { UsageView } from "./usage-view.tsx";
import type { UsageTab } from "./usage-view.tsx";

// 页面 props：本包字典的翻译座 + 注入的动作。
export interface ConversationManagerPageProps extends ConversationManagerFace {
  t: ConversationManagerTranslate;
}

// 一层视图：会话列表 / 用量统计。
type PageView = "sessions" | "usage";

// 行上显示的紧凑相对时间。
function timeLabel(updatedAt: number, now: number, t: ConversationManagerTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now);
  switch (unit) {
    case "now":
      return t("time.now");
    case "minutes":
      return t("time.minutes", { n });
    case "hours":
      return t("time.hours", { n });
    case "days":
      return t("time.days", { n });
    case "months":
      return t("time.months", { n });
    case "years":
      return t("time.years", { n });
  }
}

// 整屏居中的状态态：列表还没就绪 / 读列表失败——这两种时候页面没有别的内容可看。
function PageStatus({
  t,
  status,
  text,
  spinner = false,
  onRetry,
}: {
  t: ConversationManagerTranslate;
  status: "loading" | "failure";
  text: string;
  spinner?: boolean | undefined;
  // 读失败时唯一的自救入口：没有它，用户只能切视图或改搜索词才碰巧重试。
  onRetry?: (() => void) | undefined;
}): ReactNode {
  return (
    <section className={frameCss.page} aria-label={t("title")}>
      <div className={frameCss.listPane}>
        <div className={frameCss.status} data-status={status}>
          <div className={frameCss.statusBody}>
            {spinner ? <Spinner label={text} /> : null}
            {status === "failure" ? (
              <Feedback
                tone="failure"
                source="rows"
                text={text}
                {...(onRetry === undefined ? {} : { retry: { label: t("retry"), onRetry } })}
              />
            ) : (
              <p className={frameCss.statusText}>{text}</p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function ConversationManagerPage({
  t,
  listRows,
  archive,
  unarchive,
  remove,
  bulkDelete,
  exportZip,
  exportFiltered,
  importZip,
  importMany,
  loadUsage,
}: ConversationManagerPageProps): ReactNode {
  const rowsQuery = useRowsQuery({ listRows }, t);
  const copy = useMemo(() => failureCopy(t), [t]);
  const describeFailure = useCallback((error: unknown) => failureText(error, copy), [copy]);
  const feedback = useActionFeedback(describeFailure);
  const [view, setView] = useState<PageView>("sessions");
  const [usageTab, setUsageTab] = useState<UsageTab>("overview");
  const [usageRange, setUsageRange] = useState<SessionUsageRange>("day");
  const [usageOnlySubagents, setUsageOnlySubagents] = useState(false);
  const [usage, setUsage] = useState<SessionUsageValue | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ConversationRow | null>(null);
  const [bulkConfirming, setBulkConfirming] = useState(false);
  const [bulkArchiving, setBulkArchiving] = useState(false);
  // 多选的 id 集：行重拉后只保留仍在当前页里的那些（已删的行不该继续被选中）。
  const [selectedRaw, setSelected] = useState<ReadonlySet<string>>(new Set<string>());
  const [importStage, setImportStage] = useState<ConversationImportStage | null>(null);
  // 在途导入的取消把手：一个动作一个 controller，收口时清掉（否则「取消」会打到上一次的作业上）。
  const importAbort = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 统计请求身份：只有最后发出的那次响应能落到界面上。
  const usageRequest = useRef(0);
  // 动作成功后焦点的落点：行会被重拉，按钮不是稳定的位置。
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [focusToken, setFocusToken] = useState(0);
  // 相对时间的分母：**这次取数的取样时刻**（`useRowsQuery` 在发请求那一拍取的），不是渲染时读的时钟。
  // 渲染期读 `Date.now()` 会让同一屏的行文案每次渲染都变，规则也直接拒（`react/purity`）；
  // 钉在取数上之后，「3 分钟前」是相对**这份列表**说的，行重拉（翻页 / 搜索 / 动作）时一起刷新。
  const now = rowsQuery.sampledAt;

  useEffect(() => {
    if (focusToken === 0) return;
    headingRef.current?.focus();
  }, [focusToken]);

  const focusHeading = useCallback(() => {
    setFocusToken((token) => token + 1);
  }, []);

  // 当前页的行 id：行被删掉后从选择里剔除（否则批量条上的计数与动作指向不存在的行）。
  // 这是**派生状态**：有效选择集 = 原始选择 ∩ 当前页的行，不 setState，也不需要 effect。
  const rowIds = useMemo(() => new Set(rowsQuery.rows.map((row) => row.id)), [rowsQuery.rows]);
  const selected = useMemo(
    () =>
      selectedRaw.size === 0
        ? selectedRaw
        : new Set([...selectedRaw].filter((id) => rowIds.has(id))),
    [selectedRaw, rowIds],
  );

  const toggleSelect = (id: string): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const reloadRows = (): void => {
    void rowsQuery.reload();
  };

  // 一个行内动作：失败落到提示行，成功即重拉列表并把焦点收回标题。
  const runRowAction = (action: Promise<unknown>): void => {
    feedback.run(action, {
      onSuccess: () => {
        reloadRows();
        focusHeading();
      },
    });
  };

  // 批量归档：**不进本包**（归档的 owner 在 workspace 域），页面逐条调注入的归档动作，
  // 逐条收集失败再聚合成一条提示（哪一条没归档成功、为什么）。
  const runBulkArchive = (ids: readonly string[]): void => {
    const action = Promise.allSettled(ids.map((id) => archive(id))).then((results) => {
      const failed = results.flatMap((result, index) =>
        result.status === "rejected" ? [{ id: String(ids[index]), reason: result.reason }] : [],
      );
      const details = failed
        .map((item) => t("bulk.failed", { title: item.id, reason: describeFailure(item.reason) }))
        .join("；");
      feedback.notify(
        t("bulkArchive.done", { archived: results.length - failed.length, failed: failed.length }) +
          (details === "" ? "" : " " + details),
      );
      return results;
    });
    feedback.run(action, {
      onSuccess: () => {
        setSelected(new Set<string>());
        reloadRows();
        focusHeading();
      },
      onSettled: () => {
        setBulkArchiving(false);
      },
    });
  };

  // 批量删除：整批一次请求，逐条结果聚合成一条提示（失败的项带原因）；成功的行由重拉消失。
  const runBulkDelete = (ids: readonly string[]): void => {
    const action = bulkDelete(ids).then((value) => {
      const failed = value.items.filter((item) => !item.ok);
      const deleted = value.items.length - failed.length;
      const details = failed
        .map((item) =>
          t("bulk.failed", {
            title: item.sessionId,
            reason: failureText(new ConversationManagerRequestError("", item.code), copy),
          }),
        )
        .join("；");
      feedback.notify(
        t("bulk.done", { deleted, failed: failed.length }) + (details === "" ? "" : " " + details),
      );
      return value;
    });
    feedback.run(action, {
      onSuccess: () => {
        setSelected(new Set<string>());
        reloadRows();
        focusHeading();
      },
      onSettled: () => {
        setBulkConfirming(false);
      },
    });
  };

  // 批量导出：按当前筛选结果各下载一份；成败聚合成一句提示（失败条只有域码）。
  const runExportFiltered = (): void => {
    const action = exportFiltered(rowsQuery.filters).then((value) => {
      const failed = value.items.filter((item) => !item.ok);
      feedback.notify(
        t("exportFiltered.done", {
          exported: value.items.length - failed.length,
          failed: failed.length,
        }),
      );
      return value;
    });
    feedback.run(action, {
      onSuccess: () => {
        focusHeading();
      },
    });
  };

  const pickFile = (): void => {
    fileRef.current?.click();
  };

  // 取消导入：中断面是动作自己（controller 在动作收口时清掉）。
  const cancelImport = (): void => {
    importAbort.current?.abort();
  };

  // 导入：阶段变化落到提示行；成功提示、重拉与在途标记由动作反馈统一收尾。
  const importFile = (file: File): void => {
    const controller = new AbortController();
    importAbort.current = controller;
    setImportStage("reading");
    feedback.run(
      importZip(file, {
        onStage: (stage) => {
          setImportStage(stage);
        },
        signal: controller.signal,
      }),
      {
        success: t("imported"),
        onSettled: () => {
          importAbort.current = null;
          setImportStage(null);
        },
        onSuccess: () => {
          reloadRows();
          focusHeading();
        },
      },
    );
  };

  // 批量导入：多个 zip 一次交给宿主（`sessionAdmin/importMany`），逐条结果聚合成一条提示；
  // 失败的条目按**选中的文件名**给原因（宿主只回 package 里的 artifact 名，认不回用户选的是哪一个）。
  const importFiles = (files: readonly File[]): void => {
    const controller = new AbortController();
    importAbort.current = controller;
    setImportStage("reading");
    const action = importMany(files, { signal: controller.signal }).then((value) => {
      const failed = value.items.flatMap((item, index) =>
        item.ok
          ? []
          : [
              {
                name: files[index]?.name ?? t("importMany.package", { n: index + 1 }),
                reason: failureText(new ConversationManagerRequestError("", item.code), copy),
              },
            ],
      );
      const details = failed
        .map((item) => t("bulk.failed", { title: item.name, reason: item.reason }))
        .join("；");
      feedback.notify(
        t("importMany.done", {
          imported: value.items.length - failed.length,
          failed: failed.length,
        }) + (details === "" ? "" : " " + details),
      );
      return value;
    });
    feedback.run(action, {
      onSettled: () => {
        importAbort.current = null;
        setImportStage(null);
      },
      onSuccess: () => {
        reloadRows();
        focusHeading();
      },
    });
  };

  // 统计是按时间范围在宿主侧聚合的：进入统计视图拉一次，换范围再拉一次；维度切换本地折叠。
  const requestUsage = (range: SessionUsageRange): void => {
    const requestId = ++usageRequest.current;
    setUsageRange(range);
    setUsageLoading(true);
    setUsageError(null);
    void loadUsage(range)
      .then(
        (report) => {
          if (requestId === usageRequest.current) setUsage(report);
        },
        (error: unknown) => {
          if (requestId === usageRequest.current) setUsageError(describeFailure(error));
        },
      )
      .finally(() => {
        if (requestId === usageRequest.current) setUsageLoading(false);
      });
  };

  const openUsage = (): void => {
    setView("usage");
    if (usage === null && !usageLoading) requestUsage(usageRange);
  };

  if (!rowsQuery.ready) {
    return rowsQuery.failure === null ? (
      <PageStatus t={t} status="loading" text={t("loading")} spinner />
    ) : (
      <PageStatus t={t} status="failure" text={rowsQuery.failure} onRetry={reloadRows} />
    );
  }

  const rows = rowsQuery.rows;
  const currentPage = rowsQuery.currentPage;
  const pageCount = rowsQuery.pageCount;
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const toggleSelectAll = (): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (allSelected) {
        for (const row of rows) next.delete(row.id);
      } else {
        for (const row of rows) next.add(row.id);
      }
      return next;
    });
  };

  return (
    <section className={frameCss.page} data-view={view} aria-label={t("title")}>
      <div className={frameCss.listPane}>
        <div className={frameCss.pageScroll} data-scroll="page">
          <div className={frameCss.pageContent}>
            <div className={frameCss.pageHeading}>
              <h1 ref={headingRef} tabIndex={-1}>
                {t("title")}
              </h1>
              <div className={frameCss.headingActions}>
                <Button
                  variant="outline"
                  size="sm"
                  data-action="import"
                  disabled={importStage !== null}
                  aria-busy={importStage !== null}
                  aria-label={importStage === null ? t("import") : t("importing")}
                  onClick={pickFile}
                >
                  {importStage === null ? t("import") : t("importing")}
                </Button>
                {importStage === null ? null : (
                  <Button
                    variant="outline"
                    size="sm"
                    data-action="import-cancel"
                    aria-label={t("import.cancel")}
                    onClick={cancelImport}
                  >
                    {t("import.cancel")}
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  data-action="export-filtered"
                  disabled={rows.length === 0 || feedback.busy}
                  aria-label={t("exportFiltered")}
                  onClick={runExportFiltered}
                >
                  {t("exportFiltered")}
                </Button>
              </div>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".zip,application/zip"
              multiple
              hidden
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])];
                event.currentTarget.value = "";
                const file = files[0];
                if (file === undefined) return;
                // 多选 zip = 一次批量导入；单个文件走单条导入（阶段回调与提示不变）。
                if (files.length > 1) {
                  importFiles(files);
                  return;
                }
                importFile(file);
              }}
            />
            <div className={frameCss.filters}>
              <div
                className={frameCss.filterTabs}
                role="group"
                aria-label={t("filter.view")}
                data-filter="view"
              >
                <FilterChip
                  active={view === "sessions"}
                  label={t("view.sessions")}
                  tab="sessions"
                  onSelect={() => {
                    setView("sessions");
                  }}
                />
                <FilterChip
                  active={view === "usage"}
                  label={t("view.usage")}
                  tab="usage"
                  onSelect={openUsage}
                />
              </div>
            </div>
            {view === "usage" ? null : (
              <div className={frameCss.filters}>
                <div
                  className={frameCss.filterTabs}
                  role="group"
                  aria-label={t("filter.subagents")}
                  data-filter="subagents"
                >
                  <FilterChip
                    active={rowsQuery.showSubagents}
                    label={t("showSubagents")}
                    onSelect={rowsQuery.toggleSubagents}
                  />
                </div>
              </div>
            )}
            {view === "usage" ? null : (
              <div className={frameCss.filters}>
                <div
                  className={frameCss.filterTabs}
                  role="group"
                  aria-label={t("filter.time")}
                  data-filter="time"
                >
                  <FilterChip
                    active={rowsQuery.timeFilter === "all"}
                    label={t("filter.time.all")}
                    tab="all"
                    onSelect={() => {
                      rowsQuery.setTimeFilter("all");
                    }}
                  />
                  <FilterChip
                    active={rowsQuery.timeFilter === "7d"}
                    label={t("filter.time.7d")}
                    tab="7d"
                    onSelect={() => {
                      rowsQuery.setTimeFilter("7d");
                    }}
                  />
                  <FilterChip
                    active={rowsQuery.timeFilter === "30d"}
                    label={t("filter.time.30d")}
                    tab="30d"
                    onSelect={() => {
                      rowsQuery.setTimeFilter("30d");
                    }}
                  />
                </div>
                <div
                  className={frameCss.filterTabs}
                  role="group"
                  aria-label={t("filter.archived")}
                  data-filter="archived"
                >
                  <FilterChip
                    active={rowsQuery.archivedFilter === "all"}
                    label={t("filter.archived.all")}
                    tab="all"
                    onSelect={() => {
                      rowsQuery.setArchivedFilter("all");
                    }}
                  />
                  <FilterChip
                    active={rowsQuery.archivedFilter === "only"}
                    label={t("filter.archived.only")}
                    tab="only"
                    onSelect={() => {
                      rowsQuery.setArchivedFilter("only");
                    }}
                  />
                  <FilterChip
                    active={rowsQuery.archivedFilter === "unarchived"}
                    label={t("filter.archived.unarchived")}
                    tab="unarchived"
                    onSelect={() => {
                      rowsQuery.setArchivedFilter("unarchived");
                    }}
                  />
                </div>
              </div>
            )}
            {view === "usage" ? null : (
              <div className={frameCss.searchField}>
                <Input
                  data-filter="search"
                  type="search"
                  icon={<IconSearchOutlineRegular />}
                  value={rowsQuery.query}
                  placeholder={t("search")}
                  aria-label={t("search")}
                  onChange={(event) => {
                    rowsQuery.setQuery(event.currentTarget.value);
                  }}
                />
                {rowsQuery.query === "" ? null : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className={frameCss.searchClear}
                    aria-label={t("clearSearch")}
                    onClick={rowsQuery.clearQuery}
                  >
                    <IconCloseOutlineRegular />
                  </Button>
                )}
              </div>
            )}
            {view === "usage" ? (
              <UsageView
                report={usage}
                loading={usageLoading}
                error={usageError}
                tab={usageTab}
                onTab={setUsageTab}
                range={usageRange}
                onRange={requestUsage}
                onRetry={() => {
                  requestUsage(usageRange);
                }}
                onlySubagents={usageOnlySubagents}
                onOnlySubagents={setUsageOnlySubagents}
                t={t}
              />
            ) : (
              <div
                className={frameCss.list}
                data-list=""
                data-search-stage={rowsQuery.searchStage}
                aria-busy={rowsQuery.loading ? "true" : undefined}
              >
                {importStage === null ? null : (
                  <Feedback
                    tone="notice"
                    source="import"
                    busy
                    text={t(importStage === "reading" ? "import.reading" : "import.committing")}
                  />
                )}
                {feedback.notice === null ? null : (
                  <Feedback tone="notice" source="result" text={feedback.notice} />
                )}
                {feedback.failure === null ? null : (
                  <Feedback tone="failure" source="result" text={feedback.failure} />
                )}
                {rowsQuery.failure === null ? null : (
                  <Feedback
                    tone="failure"
                    source="reload"
                    text={rowsQuery.failure}
                    retry={{ label: t("retry"), onRetry: reloadRows }}
                  />
                )}
                <VisuallyHidden>
                  <span role="status" data-announce="rows">
                    {rowsQuery.announcement ?? ""}
                  </span>
                </VisuallyHidden>
                {rows.length === 0 ? (
                  <div
                    className={frameCss.listStatus}
                    data-status={rowsQuery.settledQuery === "" ? "empty" : "empty-search"}
                  >
                    <p className={frameCss.statusText}>
                      {rowsQuery.settledQuery === "" ? t("empty") : t("emptySearch")}
                    </p>
                    {rowsQuery.settledQuery === "" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={importStage !== null}
                        onClick={pickFile}
                      >
                        {t("import")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {rows.length === 0 ? null : (
                  <Row
                    as="div"
                    gap={8}
                    justify="between"
                    fixed
                    data-bulk={selected.size === 0 ? "idle" : "active"}
                  >
                    <label className={frameCss.selectAll}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        aria-label={t("selectAll")}
                        onChange={toggleSelectAll}
                      />
                      <Text size="sm" tone="tertiary">
                        {t("selectAll")}
                      </Text>
                    </label>
                    {selected.size === 0 ? null : (
                      <Row gap={8} fixed>
                        <Text size="sm" tone="tertiary">
                          {t("bulk.selected", { count: selected.size })}
                        </Text>
                        <Button
                          variant="outline"
                          size="sm"
                          data-action="bulk-archive"
                          disabled={feedback.busy}
                          onClick={() => {
                            setBulkArchiving(true);
                          }}
                        >
                          {t("bulk.archiveNamed", { count: selected.size })}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          data-action="bulk-remove"
                          disabled={feedback.busy}
                          onClick={() => {
                            setBulkConfirming(true);
                          }}
                        >
                          {t("bulk.removeNamed", { count: selected.size })}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSelected(new Set<string>());
                          }}
                        >
                          {t("bulk.clear")}
                        </Button>
                      </Row>
                    )}
                  </Row>
                )}
                {rows.length === 0 ? null : (
                  <Stack as="ul" gap={4} plain>
                    {rows.map((row) => (
                      <Row
                        as="li"
                        key={row.id}
                        gap={16}
                        justify="between"
                        boxed
                        pad="row"
                        fixed
                        data-session-id={row.id}
                        data-archived={row.archived ? "true" : "false"}
                        data-subagent={row.subagent ? "true" : "false"}
                      >
                        <input
                          type="checkbox"
                          className={frameCss.rowSelect}
                          data-select={row.id}
                          checked={selected.has(row.id)}
                          aria-label={t("selectNamed", { title: row.title })}
                          onChange={() => {
                            toggleSelect(row.id);
                          }}
                        />
                        <Stack gap={2} grow>
                          <Row gap={8} grow>
                            <Text size="md" truncate>
                              {row.title}
                            </Text>
                            {row.archived ? <Tag tone="neutral">{t("archived")}</Tag> : null}
                            {row.subagent ? <Tag tone="quiet">{t("subagent")}</Tag> : null}
                          </Row>
                          <Text size="sm" tone="tertiary">
                            {[row.workspace, timeLabel(row.updatedAt, now, t)].join(" · ")}
                          </Text>
                        </Stack>
                        <Row gap={8} fixed>
                          {row.archived ? (
                            <Button
                              variant="outline"
                              size="sm"
                              data-action="unarchive"
                              disabled={feedback.busy}
                              aria-label={t("unarchiveNamed", { title: row.title })}
                              onClick={() => {
                                runRowAction(unarchive(row.id));
                              }}
                            >
                              {t("unarchive")}
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              data-action="archive"
                              disabled={feedback.busy}
                              aria-label={t("archiveNamed", { title: row.title })}
                              onClick={() => {
                                runRowAction(archive(row.id));
                              }}
                            >
                              {t("archive")}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            data-action="export"
                            disabled={feedback.busy}
                            aria-label={t("exportNamed", { title: row.title })}
                            onClick={() => {
                              runRowAction(exportZip(row.id));
                            }}
                          >
                            {t("export")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            data-action="remove"
                            disabled={feedback.busy}
                            aria-disabled={row.archived ? undefined : "true"}
                            aria-label={t("removeNamed", { title: row.title })}
                            onClick={() => {
                              // 未归档的会话不能删除：按钮可聚焦，点了给理由，不用无理由的原生 disabled。
                              if (!row.archived) {
                                feedback.reject(t("failure.notArchived"));
                                return;
                              }
                              setConfirming(row);
                            }}
                          >
                            {t("remove")}
                          </Button>
                        </Row>
                      </Row>
                    ))}
                  </Stack>
                )}
                {rows.length === 0 ? null : (
                  <Row
                    as="nav"
                    aria-label={t("page.nav")}
                    data-pagination=""
                    data-page-current={currentPage}
                    data-page-total={pageCount}
                    gap={8}
                    justify="end"
                    fixed
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={currentPage <= 1}
                      onClick={() => {
                        rowsQuery.goToPage(currentPage - 1);
                      }}
                    >
                      {t("page.previous")}
                    </Button>
                    <Text size="sm" tone="tertiary" tabular>
                      {t("page.label", { page: currentPage, total: pageCount })}
                    </Text>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={currentPage >= pageCount}
                      onClick={() => {
                        rowsQuery.goToPage(currentPage + 1);
                      }}
                    >
                      {t("page.next")}
                    </Button>
                  </Row>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <Modal
        open={confirming !== null}
        onClose={() => {
          setConfirming(null);
        }}
        title={t("confirmTitle")}
        closeLabel={t("close")}
        tone="warning"
        description={t("confirmDescription")}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={feedback.busy}
              onClick={() => {
                setConfirming(null);
              }}
            >
              {t("confirmCancel")}
            </Button>
            <Button
              variant="primary"
              tone="danger"
              data-tone="danger"
              disabled={feedback.busy}
              aria-busy={feedback.busy}
              onClick={() => {
                const target = confirming;
                if (target === null) return;
                feedback.run(remove(target.id), {
                  onSettled: () => {
                    setConfirming(null);
                  },
                  onSuccess: () => {
                    reloadRows();
                    focusHeading();
                  },
                });
              }}
            >
              {t("confirmAccept")}
            </Button>
          </>
        }
      />
      <Modal
        open={bulkArchiving}
        onClose={() => {
          setBulkArchiving(false);
        }}
        title={t("bulkArchive.confirmTitle")}
        closeLabel={t("close")}
        description={t("bulkArchive.confirmDescription")}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={feedback.busy}
              onClick={() => {
                setBulkArchiving(false);
              }}
            >
              {t("confirmCancel")}
            </Button>
            <Button
              variant="primary"
              data-action="bulk-archive-confirm"
              disabled={feedback.busy}
              aria-busy={feedback.busy}
              onClick={() => {
                runBulkArchive([...selected]);
              }}
            >
              {t("bulkArchive.confirmAccept")}
            </Button>
          </>
        }
      />
      <Modal
        open={bulkConfirming}
        onClose={() => {
          setBulkConfirming(false);
        }}
        title={t("bulk.confirmTitle")}
        closeLabel={t("close")}
        tone="warning"
        description={t("bulk.confirmDescription")}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={feedback.busy}
              onClick={() => {
                setBulkConfirming(false);
              }}
            >
              {t("confirmCancel")}
            </Button>
            <Button
              variant="primary"
              tone="danger"
              data-tone="danger"
              disabled={feedback.busy}
              aria-busy={feedback.busy}
              onClick={() => {
                runBulkDelete([...selected]);
              }}
            >
              {t("bulk.confirmAccept")}
            </Button>
          </>
        }
      />
    </section>
  );
}
