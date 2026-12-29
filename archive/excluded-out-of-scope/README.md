# 已移出线上站点的超纲 / 异常题本地可恢复归档

> **归档日期**：2026-12-29
> **设计原则**：严格遵循「宁缺毋滥」——仅将有 26-27 授课教师明确不考证据（Monitor / Condition Variable）、原题数据发生脏拼接或原始 PDF 缺失必要表格无法作答的题目移出线上部署构建产物 `dist/`；**前端界面不额外增加“显示/隐藏不考题”开关**，保持零界面噪音；所有被移出题目的完整原始记录、英文题干覆盖层与章节映射均完整保留在本目录（且 `scripts/build.py` 永不将 `archive/` 复制到 `dist/`），若后续复习课改口或补齐原表可随时一键无损恢复。

## 一、归档清单（共 8 题）

| 题号 (`id`) | 原题库 | 原逻辑章 | 专题标签 (`topic`) | 移出原因与依据 |
|---|---|---:|---|---|
| `c2-s3-0-q015` | 408 | 6 | `monitor-cv` | 明确不考：管程（Monitor）定义单选题（伍赛 26-27 L28 明确不考 Monitor / Condition Variable） |
| `c2-s3-0-q028` | 408 | 6 | `monitor-cv` | 明确不考：管程组成部分单选题（伍赛 26-27 L28 明确不考 Monitor） |
| `c2-s3-0-q029` | 408 | 6 | `monitor-cv` | 明确不考：管程语义与 `signal` 辨析单选题（伍赛 26-27 L28 明确不考 Monitor） |
| `c2-s3-0-q052` | 408 | 6 | `monitor-cv` | 明确不考：2016 统考管程叙述单选题（伍赛 26-27 L28 明确不考 Monitor） |
| `c2-s3-0-q054` | 408 | 6 | `monitor-cv` | 明确不考：2018 统考管程条件变量 `x.wait()` 单选题（伍赛 26-27 L28 明确不考 Condition Variable） |
| `zju-24f-q026` | 浙大 | 10 | `corrupted-merge` | 原记录脏拼接：将 24-25 Q38 缺页处理步骤与无关 MLFQ 调度题混拼且缺选项；已按原卷 PDF 拆分为干净原题 `zju-24f-q037` 与 `zju-24f-q038` |
| `zju-25-sld-q094` | 浙大 | 8 | `missing-source-table` | 原小测 PDF 第 11 页缺失银行家算法所需的 Max / Allocation / Available 矩阵表格，仅保留括号占位提示，无法独立审题与复算安全状态 |
| `zju-2021-jjm-quiz-t5-q005` | 浙大 | 2.1 | `broken-options` | 原小测 4 个选项均无正确命令：A 输出全文、B 输出前 10 行、C 语法错误、D（`dmesg \| tail`）读取内核环形缓冲区而非 `/var/log/message`，缺失正确命令 `tail -n 10 /var/log/message` |

> **说明**：`c1-s4-0-q018` 仅涉及 VMM（Virtual Machine Monitor，虚拟机监视器），与同步原语管程无关，**未剔除**；分段/段页式、SPOOLing、设备独立性、SSD、磁盘访问时间、Linux 专项小测均有课件或历年真题证据，均保留在站内。

## 二、目录文件说明

- `excluded-questions-snapshot.json`：上述 8 道题的完整原始数据快照（含 `question` 原对象、`enStem` 英文覆盖对象、`mapping` 独立映射对象——408 题保存 `mappings.json` 条目，浙大题因 `primaryChapterId`/`topicIds` 已内嵌于 `question` 故为 `null`——以及排除原因）。
- `restore.py`：一键恢复命令行脚本（支持按题号 `--id`、按专题 `--topic` 或 `--all` 恢复）。

## 三、一键恢复方式（若复习课改口）

在仓库根目录 `exercises/os-exercises` 下执行：

```powershell
# 查看当前已剔除清单
python -X utf8 archive/excluded-out-of-scope/restore.py --list

# 仅恢复某一道题
python -X utf8 archive/excluded-out-of-scope/restore.py --id c2-s3-0-q028

# 按专题一键恢复全部 Monitor / Condition Variable 题（5 道）
python -X utf8 archive/excluded-out-of-scope/restore.py --topic monitor-cv

# 重新构建静态站即可生效
python -X utf8 scripts/build.py
```
