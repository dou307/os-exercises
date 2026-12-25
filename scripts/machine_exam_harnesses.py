"""本地 OS 上机考 C 代码评测器。

每个题目在临时目录中和一个独立的 C 测试主程序一起编译。测试主程序
只通过 stdout 输出 CASE 行，Python 负责解析并形成前端使用的 JSON 结果。
"""

from __future__ import annotations

import os
import re
import signal
import subprocess
import tempfile
from pathlib import Path
from typing import Callable


MAX_CODE_BYTES = 32 * 1024
ALLOWED_HEADERS = {
    "stdint.h",
    "stdbool.h",
    "stddef.h",
    "string.h",
    "limits.h",
}
ALLOWED_EXTERN_SYMBOLS = {
    "PA2VA_OFFSET",
    "idle",
    "current",
    "task",
    "nr_tasks",
    "schedule",
    "switch_to",
    "init_test_case",
    "q_push",
    "q_pop",
    "q_empty",
    "kalloc",
}
FRAMEWORK_CONSTANTS = {
    "PGSIZE": 0x1000,
    "PTE_V": 0x1,
    "PTE_R": 0x2,
    "PTE_W": 0x4,
    "PTE_X": 0x8,
    "PTE_U": 0x10,
    "TASK_RUNNING": 0,
    "TASK_READY": 1,
    "TASK_BLOCKED": 2,
    "TASK_TERMINATED": 3,
    "MAX_LEVEL": 3,
}
PROBLEM_COUNT = 12


class SubmissionRejected(ValueError):
    """提交代码在进入 GCC 前被拒绝。"""


def _remove_c_comments(text: str) -> str:
    """移除 C 注释，同时保留换行，避免题目骨架注释干扰结构体剥离。"""

    out: list[str] = []
    i = 0
    n = len(text)
    state = "code"
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "code":
            if ch == "/" and nxt == "/":
                out.extend((" ", " "))
                i += 2
                state = "line_comment"
            elif ch == "/" and nxt == "*":
                out.extend((" ", " "))
                i += 2
                state = "block_comment"
            elif ch == '"':
                out.append(ch)
                i += 1
                state = "string"
            elif ch == "'":
                out.append(ch)
                i += 1
                state = "char"
            else:
                out.append(ch)
                i += 1
        elif state == "line_comment":
            if ch in "\r\n":
                out.append(ch)
                state = "code"
            else:
                out.append(" ")
            i += 1
        elif state == "block_comment":
            if ch == "*" and nxt == "/":
                out.extend((" ", " "))
                i += 2
                state = "code"
            else:
                out.append("\n" if ch in "\r\n" else " ")
                i += 1
        elif state == "string":
            out.append(ch)
            i += 1
            if ch == "\\" and i < n:
                out.append(text[i])
                i += 1
            elif ch == '"':
                state = "code"
        else:
            out.append(ch)
            i += 1
            if ch == "\\" and i < n:
                out.append(text[i])
                i += 1
            elif ch == "'":
                state = "code"
    return "".join(out)


def _strip_duplicate_structs(code: str) -> str:
    """剥离学生骨架中可能保留的顶层重复结构体定义。"""

    names = (
        "task_struct",
        "entry",
        "pte",
        "seg_desc",
    )
    name_re = re.compile(r"\bstruct\s+(" + "|".join(names) + r")\s*\{")
    spans: list[tuple[int, int]] = []
    for match in name_re.finditer(code):
        open_brace = code.find("{", match.start(), match.end())
        depth = 0
        i = open_brace
        in_string: str | None = None
        while i < len(code):
            ch = code[i]
            if in_string:
                if ch == "\\":
                    i += 2
                    continue
                if ch == in_string:
                    in_string = None
            elif ch in ('"', "'"):
                in_string = ch
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    end = i + 1
                    while end < len(code) and code[end].isspace():
                        end += 1
                    if end < len(code) and code[end] == ";":
                        end += 1
                    spans.append((match.start(), end))
                    break
            i += 1
    for start, end in reversed(spans):
        code = code[:start] + code[end:]
    return code


def _sanitize_user_code(user_code: str) -> str:
    if not isinstance(user_code, str):
        raise SubmissionRejected("code 必须是字符串")
    if len(user_code.encode("utf-8")) > MAX_CODE_BYTES:
        raise SubmissionRejected("代码超过 32 KiB 限制")

    normalized = user_code.replace("\r\n", "\n").replace("\r", "\n")
    # 拒绝异常控制字符（包括 C 预处理可识别的 \f 换页符、\v 垂直制表符以及 NUL 等）
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", normalized):
        raise SubmissionRejected("禁止代码包含非法控制字符（如换页符、垂直制表符或空字节）")
    # 展开反斜杠续行，防止 sys\\\ntem 或 #\\\npragma 绕过词法检查
    normalized = re.sub(r"\\\n", "", normalized)
    if re.search(r"\?\?[=/'()!<>-]|%:", normalized):
        raise SubmissionRejected("禁止使用三元符或双元符语法")

    code = _remove_c_comments(normalized)

    if "##" in code:
        raise SubmissionRejected("禁止使用预处理令牌拼接 ##")
    if re.search(r"(?m)^[^\S\n]*#[^\S\n]*(?:pragma|include_next|embed|line|import)\b", code):
        raise SubmissionRejected("禁止使用受限预处理指令")
    if re.search(r"\b_Pragma\b", code):
        raise SubmissionRejected("禁止使用 _Pragma 指令")

    # 校验并剥离所有 #include（包括非常规/宏形式）
    any_include_re = re.compile(r"(?m)^[^\S\n]*#[^\S\n]*include\b(.*)$")
    strict_include_re = re.compile(r"^[^\S\n]*<([^>\"]+)>([^\S\n]*)$")
    for match in any_include_re.finditer(code):
        rest = match.group(1)
        m_ok = strict_include_re.match(rest)
        if not m_ok or m_ok.group(1).strip() not in ALLOWED_HEADERS:
            raise SubmissionRejected(f"禁止的头文件: {rest.strip()}")
    code = any_include_re.sub("", code)

    # 严格预处理指令白名单：仅允许无参纯整型常量 #define（不修改框架常量）与基础条件编译，
    # 彻底禁止函数式宏（如 #define report_case(...)）及任何其他预处理指令；自定义宏在用户代码末尾自动 #undef。
    const_define_re = re.compile(
        r"^[^\S\n]*#[^\S\n]*define[^\S\n]+([A-Z][A-Z0-9_]*)[^\S\n]+(0[xX][0-9a-fA-F]+|[0-9]+)[uUlL]*[^\S\n]*$"
    )
    cond_directive_re = re.compile(
        r"^[^\S\n]*#[^\S\n]*(?:(?:ifdef|ifndef)[^\S\n]+[A-Za-z_][A-Za-z0-9_]*|else|endif)[^\S\n]*$"
    )
    user_macros: list[str] = []
    filtered_lines: list[str] = []
    for raw_line in code.split("\n"):
        if raw_line.lstrip().startswith("#"):
            m_def = const_define_re.match(raw_line)
            if m_def:
                name = m_def.group(1)
                val = int(m_def.group(2), 0)
                if name in FRAMEWORK_CONSTANTS:
                    if val != FRAMEWORK_CONSTANTS[name]:
                        raise SubmissionRejected(f"禁止修改框架常量: {name}")
                    # 数值一致的框架常量直接剥离，避免与测试框架宏/枚举冲突
                    filtered_lines.append("")
                    continue
                user_macros.append(name)
                filtered_lines.append(raw_line)
                continue
            if cond_directive_re.match(raw_line):
                filtered_lines.append(raw_line)
                continue
            raise SubmissionRejected(f"禁止的预处理指令: {raw_line.strip()[:48]}")
        # 剥离字符串与字符字面量后，非预处理行不应含裸 '#'，杜绝任何异常空白逃逸
        no_lit = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', "", raw_line)
        if "#" in no_lit:
            raise SubmissionRejected(f"禁止的预处理符号位置: {raw_line.strip()[:48]}")
        filtered_lines.append(raw_line)
    code = "\n".join(filtered_lines)
    if user_macros:
        code = code + "\n" + "\n".join(f"#undef {m}" for m in dict.fromkeys(user_macros)) + "\n"

    # 整词拦截框架保护符、编译器扩展、构造器/段属性、内联汇编及进程/文件/动态库/stdio 危险符号
    forbidden_idents = re.compile(
        r"\b(?:"
        r"report_case|harness_failed|main|__FILE__|__LINE__|__func__|"
        r"__attribute__|__attribute|__asm__|__asm|asm|constructor|destructor|"
        r"__section__|section|init_array|fini_array|__extension__|"
        r"__builtin_trap|__builtin_return_address|__builtin_frame_address|__builtin_apply|"
        r"system|popen|pclose|fopen|freopen|fdopen|open|openat|creat|"
        r"remove|rename|unlink|rmdir|mkdir|chmod|chown|chdir|getcwd|"
        r"fork|vfork|clone|execve|execl|execlp|execle|execv|execvp|execvpe|"
        r"spawnl|spawnv|posix_spawn|syscall|dlopen|dlsym|"
        r"getenv|setenv|putenv|unsetenv|abort|exit|_exit|_Exit|atexit|quick_exit|"
        r"signal|raise|kill|printf|fprintf|sprintf|snprintf|vprintf|vfprintf|"
        r"puts|putchar|fputs|fwrite|fread|scanf|fscanf|sscanf|gets|getchar|fgets|"
        r"WinExec|ShellExecute|ShellExecuteA|ShellExecuteW|"
        r"CreateProcess|CreateProcessA|CreateProcessW|"
        r"CreateFile|CreateFileA|CreateFileW|"
        r"LoadLibrary|LoadLibraryA|LoadLibraryW|GetProcAddress|"
        r"VirtualAlloc|VirtualProtect|DeleteFile|DeleteFileA|DeleteFileW|"
        r"MoveFile|CopyFile"
        r")\b",
        re.IGNORECASE,
    )
    hit = forbidden_idents.search(code)
    if hit:
        raise SubmissionRejected(f"代码包含被禁止的标识符或扩展: {hit.group(0)}")

    # 禁止用户通过 extern 自行声明未授权外部符号（如绕过无 stdlib.h 自行声明 libc/Win32 函数）
    for ext_match in re.finditer(r"(?m)\bextern\b([^;{}]*);", code):
        decl = ext_match.group(1)
        idents = re.findall(r"\b[A-Za-z_][A-Za-z0-9_]*\b", decl)
        if not any(ident in ALLOWED_EXTERN_SYMBOLS for ident in idents):
            raise SubmissionRejected("禁止声明框架之外的 extern 符号")

    code = _strip_duplicate_structs(code)
    code = re.sub(
        r"\bextern\s+const\s+uint64_t\s+PA2VA_OFFSET\b",
        "extern uint64_t PA2VA_OFFSET",
        code,
    )
    return code


def _common_header() -> str:
    return r"""
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <limits.h>

static int harness_failed = 0;
static void report_case(const char *name, int passed, const char *detail) {
    printf("CASE\t%s\t%s\t%s\n", passed ? "PASS" : "FAIL", name,
           detail ? detail : "");
    if (!passed) harness_failed = 1;
}
"""


def _task_struct_definition(include_burst: bool = False) -> str:
    if include_burst:
        return r"""
enum { TASK_RUNNING = 0, TASK_READY = 1, TASK_BLOCKED = 2,
       TASK_TERMINATED = 3 };
struct task_struct {
    uint64_t state, pid, burst, remaining;
};
"""
    return r"""
enum { TASK_RUNNING = 0, TASK_READY = 1, TASK_BLOCKED = 2,
       TASK_TERMINATED = 3 };
struct task_struct {
    uint64_t state, counter, priority, pid, remaining;
};
"""


def _build_lab2_tick(code: str) -> str:
    return _common_header() + _task_struct_definition() + r"""
static struct task_struct idle_obj, current_obj;
struct task_struct *idle = &idle_obj;
struct task_struct *current = &current_obj;
static int schedule_calls;
void schedule(void) { ++schedule_calls; }
""" + code + r"""
int main(void) {
    current = &current_obj;
    idle = &idle_obj;
    memset(&idle_obj, 0, sizeof idle_obj);
    memset(&current_obj, 0, sizeof current_obj);
    current_obj.state = TASK_RUNNING;
    current_obj.counter = 3;
    schedule_calls = 0;
    do_timer();
    report_case("running_counter_decrements", current_obj.counter == 2 &&
                schedule_calls == 0, "counter=3 -> 2");

    current_obj.counter = 1;
    schedule_calls = 0;
    do_timer();
    report_case("zero_after_decrement_schedules", current_obj.counter == 0 &&
                schedule_calls == 1, "counter=1 -> schedule");

    current = idle;
    idle_obj.counter = 0;
    schedule_calls = 0;
    do_timer();
    report_case("idle_does_not_underflow", idle_obj.counter == 0 &&
                schedule_calls == 1, "idle remains zero");

    current = &current_obj;
    current_obj.state = TASK_RUNNING;
    current_obj.counter = 0;
    schedule_calls = 0;
    do_timer();
    report_case("zero_counter_schedules", current_obj.counter == 0 &&
                schedule_calls == 1, "zero counter");

    current_obj.state = TASK_READY;
    current_obj.counter = 5;
    schedule_calls = 0;
    do_timer();
    report_case("non_running_does_not_decrement", current_obj.counter == 5 &&
                schedule_calls == 1, "state guard");
    return 0;
}
"""


def _build_lab2_schedule(code: str) -> str:
    return _common_header() + _task_struct_definition() + r"""
static struct task_struct task_store[8];
struct task_struct *task[8];
struct task_struct *idle = &task_store[0];
int nr_tasks = 4;
static struct task_struct *last_switch;
static int switch_calls;
void switch_to(struct task_struct *next) { last_switch = next; ++switch_calls; }
static void reset_tasks(void) {
    memset(task_store, 0, sizeof task_store);
    for (int i = 0; i < 8; ++i) task[i] = &task_store[i];
    idle = task[0];
    nr_tasks = 4;
    idle->pid = 0;
    for (int i = 1; i < nr_tasks; ++i) {
        task[i]->pid = (uint64_t)i;
        task[i]->state = TASK_RUNNING;
    }
    last_switch = NULL;
    switch_calls = 0;
}
""" + code + r"""
int main(void) {
    reset_tasks();
    task[1]->priority = 3; task[2]->priority = 1; task[3]->priority = 2;
    schedule();
    report_case("basic_priority_reset", last_switch == task[1] &&
                task[1]->counter == 3 && task[2]->counter == 1 &&
                task[3]->counter == 2, "reset then select max");

    reset_tasks();
    task[1]->counter = 3; task[2]->counter = 5; task[3]->counter = 4;
    schedule();
    report_case("largest_counter", last_switch == task[2], "counter=5");

    reset_tasks();
    task[1]->counter = task[2]->counter = 7;
    task[1]->pid = 3; task[2]->pid = 10;
    schedule();
    report_case("tie_smaller_pid", last_switch == task[1], "pid=3");

    reset_tasks();
    task[2]->state = TASK_BLOCKED;
    task[1]->counter = 2; task[2]->counter = 99; task[3]->counter = 1;
    schedule();
    report_case("blocked_is_skipped", last_switch == task[1], "blocked task ignored");

    reset_tasks();
    task[0]->counter = 100;
    task[1]->counter = task[2]->counter = task[3]->counter = 0;
    task[1]->priority = 4; task[2]->priority = 2; task[3]->priority = 6;
    schedule();
    report_case("idle_is_skipped", last_switch == task[3], "task[0] ignored");

    reset_tasks();
    for (int i = 1; i < nr_tasks; ++i) task[i]->state = TASK_BLOCKED;
    schedule();
    report_case("all_blocked_switches_idle", last_switch == idle &&
                switch_calls == 1, "safe idle fallback");
    return 0;
}
"""


def _build_lab2_real(code: str, priority: bool) -> str:
    mode = "priority" if priority else "sjf"
    return _common_header() + _task_struct_definition() + r"""
#define NR_TASKS 4
static struct task_struct task_store[8];
struct task_struct *task[8];
struct task_struct *current;
int nr_tasks = 4;
int task_init_done = 1;
void schedule(void);
static int init_calls;
static int switch_calls;
static struct task_struct *last_switch;
void init_test_case(void) {
    ++init_calls;
    for (int i = 0; i < nr_tasks; ++i) {
        if (task[i] != NULL && task[i]->state == TASK_RUNNING)
            task[i]->counter = task[i]->priority;
    }
}
void switch_to(struct task_struct *next) { last_switch = next; ++switch_calls; }
void show_schedule(unsigned char next) { (void)next; }
static void reset_tasks(void) {
    memset(task_store, 0, sizeof task_store);
    for (int i = 0; i < 8; ++i) task[i] = &task_store[i];
    nr_tasks = 4;
    current = task[1];
    init_calls = switch_calls = 0;
    last_switch = NULL;
    for (int i = 0; i < nr_tasks; ++i) {
        task[i]->pid = (uint64_t)i;
        task[i]->state = TASK_RUNNING;
        task[i]->priority = 5;
    }
}
""" + code + f"""
int main(void) {{
    reset_tasks();
    task[1]->counter = 3; task[2]->counter = 1; task[3]->counter = 1;
    schedule();
    report_case("{mode}_minimum_or_priority_choice",
                last_switch == task[3] && switch_calls == 1,
                "first selection");

    reset_tasks();
    current = task[1]; task[1]->counter = 2; task[2]->counter = 3;
    switch_calls = 0;
    do_timer();
    report_case("{mode}_timer_nonzero", task[1]->counter == 1 &&
                switch_calls == {"1" if priority else "0"}, "nonzero tick");

    reset_tasks();
    current = task[1]; task[1]->counter = 1; task[2]->counter = 3;
    switch_calls = 0;
    do_timer();
    report_case("{mode}_timer_zero", task[1]->counter == 0 &&
                switch_calls == 1, "zero tick");

    reset_tasks();
    task[1]->counter = task[2]->counter = task[3]->counter = 0;
    task[1]->priority = 2; task[2]->priority = 4; task[3]->priority = 1;
    schedule();
    report_case("{mode}_all_zero_reinitializes", init_calls == 1 &&
                last_switch == task[3], "one reset");

    reset_tasks();
    for (int i = 0; i < nr_tasks; ++i) task[i]->state = TASK_BLOCKED;
    switch_calls = init_calls = 0;
    schedule();
    report_case("{mode}_all_blocked_returns", switch_calls == 0 &&
                init_calls == 0, "blocked safe return");
    return 0;
}}
"""


def _build_rr_hook(code: str) -> str:
    return _common_header() + _task_struct_definition() + r"""
static struct task_struct idle_obj;
struct task_struct *idle = &idle_obj;
static struct task_struct *queue[128];
static int qhead, qtail;
void q_push(struct task_struct *p) { if (qtail < 128) queue[qtail++] = p; }
struct task_struct *q_pop(void) {
    return qhead < qtail ? queue[qhead++] : NULL;
}
bool q_empty(void) { return qhead >= qtail; }
static void q_reset(void) { qhead = qtail = 0; }
""" + code + r"""
static void enqueue_arrivals(struct task_struct tasks[], const int arrival[],
                             int n, int now, int *pending) {
    while (*pending < n && arrival[*pending] <= now) {
        tasks[*pending].state = TASK_READY;
        q_push(&tasks[*pending]);
        ++*pending;
    }
}
static int run_complete_table(int finish[4]) {
    struct task_struct tasks[4];
    const int arrival[4] = {0, 2, 4, 6};
    const int burst[4] = {9, 3, 5, 3};
    int now = 0, pending = 0, done = 0;
    struct task_struct *cur = idle;
    memset(tasks, 0, sizeof tasks);
    q_reset();
    for (int i = 0; i < 4; ++i) {
        tasks[i].pid = (uint64_t)i;
        tasks[i].remaining = (uint64_t)burst[i];
        finish[i] = -1;
    }
    while (done < 4 && now < 200) {
        if (cur == idle) {
            if (q_empty() && pending < 4 && now < arrival[pending])
                now = arrival[pending];
            enqueue_arrivals(tasks, arrival, 4, now, &pending);
            cur = rr_on_tick(idle, 2);
            continue;
        }
        int old = (int)cur->pid;
        enqueue_arrivals(tasks, arrival, 4, now + 1, &pending);
        cur = rr_on_tick(cur, 2);
        ++now;
        if (tasks[old].remaining == 0 && finish[old] < 0) {
            finish[old] = now;
            ++done;
        }
    }
    return done == 4;
}
int main(void) {
    int finish[4];
    int ok = run_complete_table(finish);
    report_case("complete_four_process_table", ok &&
                finish[0] == 20 && finish[1] == 9 &&
                finish[2] == 19 && finish[3] == 16,
                "expected 20,9,19,16");

    struct task_struct p1 = {TASK_RUNNING, 1, 3, 0, 0};
    struct task_struct p2 = {TASK_READY, 2, 0, 2, 0};
    q_reset(); q_push(&p2);
    p1.remaining = 0; p1.counter = 3;
    struct task_struct *next = rr_on_tick(&p1, 2);
    report_case("completed_process_not_requeued", next == &p2 &&
                q_empty() && p1.state == TASK_TERMINATED,
                "remaining zero wins");

    q_reset();
    p1.state = TASK_RUNNING; p1.remaining = 1; p1.counter = 1;
    q_push(&p2);
    next = rr_on_tick(&p1, 2);
    report_case("last_tick_not_requeued", next == &p2 &&
                p1.state == TASK_TERMINATED, "simultaneous zero");

    q_reset();
    p1.state = TASK_RUNNING; p1.remaining = 5; p1.counter = 1;
    next = rr_on_tick(&p1, 2);
    report_case("new_turn_resets_quantum", next == &p1 &&
                p1.counter == 2 && p1.state == TASK_RUNNING,
                "reselected process");

    q_reset();
    next = rr_on_tick(idle, 2);
    report_case("empty_queue_returns_idle", next == idle,
                "idle fallback");
    return 0;
}
"""


def _build_round_robin(code: str) -> str:
    return _common_header() + code + r"""
static int same4(const int *a, const int *b) {
    for (int i = 0; i < 4; ++i) if (a[i] != b[i]) return 0;
    return 1;
}
static int same3(const int *a, const int *b) {
    for (int i = 0; i < 3; ++i) if (a[i] != b[i]) return 0;
    return 1;
}
int main(void) {
    const int a4[4] = {0, 2, 4, 6};
    const int b4[4] = {9, 3, 5, 3};
    int out[4], expected_true[4] = {20, 9, 19, 16};
    round_robin(4, a4, b4, 2, true, out);
    report_case("new_first_sample", same4(out, expected_true),
                "20,9,19,16");

    int expected_false[4] = {19, 11, 20, 18};
    round_robin(4, a4, b4, 2, false, out);
    report_case("old_first_sample", same4(out, expected_false),
                "19,11,20,18");

    const int a3[3] = {0, 1, 2};
    const int b3[3] = {4, 1, 1};
    int out3[3], expected3[3] = {5, 3, 6};
    round_robin(3, a3, b3, 2, false, out3);
    report_case("arrived_before_old_requeue", same3(out3, expected3),
                "new arrival at the boundary");

    const int late_a[2] = {0, 50};
    const int late_b[2] = {1, 1};
    int late_out[2], late_expected[2] = {1, 51};
    round_robin(2, late_a, late_b, 2, false, late_out);
    report_case("empty_queue_fast_forward", late_out[0] == late_expected[0] &&
                late_out[1] == late_expected[1], "jump to t=50");

    const int ch_a[4] = {0, 0, 0, 0};
    const int ch_b[4] = {53, 17, 68, 24};
    int ch_out[4], ch_expected[4] = {134, 37, 162, 121};
    round_robin(4, ch_a, ch_b, 20, true, ch_out);
    report_case("chapter_5_22", same4(ch_out, ch_expected),
                "134,37,162,121");

    const int small_a[3] = {0, 0, 0};
    const int small_b[3] = {1, 3, 2};
    int small_out[3], small_expected[3] = {1, 4, 6};
    round_robin(3, small_a, small_b, 5, true, small_out);
    report_case("short_burst_finishes_early", same3(small_out, small_expected),
                "no empty quantum");
    return 0;
}
"""


def _build_picker(code: str, preemptive: bool) -> str:
    simulator = r"""
static void init_pick_tasks(struct task_struct tasks[], struct task_struct *ptrs[],
                            struct task_struct *idle) {
    (void)idle;
    memset(tasks, 0, sizeof(struct task_struct) * 4);
    for (int i = 0; i < 4; ++i) {
        ptrs[i] = &tasks[i];
        tasks[i].pid = (uint64_t)i;
        tasks[i].state = TASK_TERMINATED;
    }
}
static void simulate_nonpreempt(int finish[4]) {
    struct task_struct tasks[4], *ptrs[4], idle_obj;
    const int arrival[4] = {0, 2, 4, 5};
    const int burst[4] = {7, 4, 1, 4};
    struct task_struct *cur = &idle_obj;
    int now = 0, done = 0;
    memset(&idle_obj, 0, sizeof idle_obj);
    idle = &idle_obj;
    for (int i = 0; i < 4; ++i) finish[i] = -1;
    init_pick_tasks(tasks, ptrs, &idle_obj);
    for (int i = 0; i < 4; ++i) tasks[i].burst = tasks[i].remaining = (uint64_t)burst[i];
    while (done < 4 && now < 100) {
        for (int i = 0; i < 4; ++i)
            if (tasks[i].state == TASK_TERMINATED && arrival[i] <= now &&
                finish[i] < 0) tasks[i].state = TASK_READY;
        if (cur == &idle_obj) cur = pick_nonpreempt_sjf(cur, ptrs, 4);
        if (cur == &idle_obj) { ++now; continue; }
        int id = (int)cur->pid;
        now += (int)cur->remaining;
        cur->remaining = 0;
        cur->state = TASK_TERMINATED;
        finish[id] = now;
        ++done;
        cur = &idle_obj;
    }
}
static void simulate_srtf(int finish[4], const int arrival[4],
                          const int burst[4]) {
    struct task_struct tasks[4], *ptrs[4], idle_obj;
    struct task_struct *cur = &idle_obj;
    int now = 0, done = 0;
    memset(&idle_obj, 0, sizeof idle_obj);
    idle = &idle_obj;
    for (int i = 0; i < 4; ++i) finish[i] = -1;
    init_pick_tasks(tasks, ptrs, &idle_obj);
    for (int i = 0; i < 4; ++i) tasks[i].burst = tasks[i].remaining = (uint64_t)burst[i];
    while (done < 4 && now < 200) {
        for (int i = 0; i < 4; ++i)
            if (finish[i] < 0 && arrival[i] <= now &&
                tasks[i].state == TASK_TERMINATED) tasks[i].state = TASK_READY;
        struct task_struct *chosen = pick_preempt_srtf(cur, ptrs, 4);
        if (chosen != cur) {
            if (cur != &idle_obj && cur->remaining > 0) cur->state = TASK_READY;
            cur = chosen;
            if (cur != &idle_obj) cur->state = TASK_RUNNING;
        }
        if (cur == &idle_obj) { ++now; continue; }
        int id = (int)cur->pid;
        if (cur->remaining > 0) --cur->remaining;
        ++now;
        if (cur->remaining == 0) {
            cur->state = TASK_TERMINATED;
            finish[id] = now;
            ++done;
            cur = &idle_obj;
        }
    }
}
"""
    if preemptive:
        tests = simulator + r"""
int main(void) {
    int finish[4], a[4] = {0, 2, 4, 5}, b[4] = {7, 4, 1, 4};
    int expected[4] = {16, 7, 5, 11};
    simulate_srtf(finish, a, b);
    report_case("srtf_chapter_5_15", memcmp(finish, expected, sizeof expected) == 0,
                "16,7,5,11");

    struct task_struct idle_obj = {0};
    idle = &idle_obj;
    struct task_struct cur = {TASK_RUNNING, 9, 9, 5};
    struct task_struct short_task = {TASK_READY, 10, 2, 2};
    struct task_struct equal_task = {TASK_READY, 11, 0, 5};
    struct task_struct *tasks[3] = {&cur, &short_task, &equal_task};
    report_case("srtf_uses_remaining", pick_preempt_srtf(&cur, tasks, 3) ==
                &short_task, "remaining=2");
    equal_task.remaining = 5;
    short_task.state = TASK_TERMINATED;
    struct task_struct *equal_tasks[2] = {&cur, &equal_task};
    report_case("srtf_strict_less", pick_preempt_srtf(&cur, equal_tasks, 2) ==
                &cur, "equal does not preempt");
    (void)idle_obj;

    struct task_struct idle2 = {0};
    idle = &idle2;
    struct task_struct *none[2] = {0};
    report_case("srtf_empty_returns_idle", pick_preempt_srtf(&idle2, none, 0) ==
                idle, "idle fallback");

    int a2[4] = {0, 2, 4, 6}, b2[4] = {9, 3, 5, 3};
    int e2[4] = {20, 5, 13, 9};
    simulate_srtf(finish, a2, b2);
    report_case("srtf_written_table", memcmp(finish, e2, sizeof e2) == 0,
                "20,5,13,9");
    return 0;
}
"""
    else:
        tests = simulator + r"""
int main(void) {
    int finish[4], expected[4] = {7, 12, 8, 16};
    simulate_nonpreempt(finish);
    report_case("nonpreempt_chapter_5_14", memcmp(finish, expected, sizeof expected) == 0,
                "7,12,8,16");

    struct task_struct idle_obj = {0};
    idle = &idle_obj;
    struct task_struct cur = {TASK_RUNNING, 1, 9, 4};
    struct task_struct short_task = {TASK_READY, 2, 1, 1};
    struct task_struct *tasks[2] = {&cur, &short_task};
    report_case("nonpreempt_keeps_running", pick_nonpreempt_sjf(&cur, tasks, 2) ==
                &cur, "running process stays");

    cur.state = TASK_TERMINATED; cur.remaining = 0;
    short_task.state = TASK_READY; short_task.burst = 3;
    struct task_struct tie = {TASK_READY, 3, 3, 3};
    struct task_struct *tie_tasks[2] = {&short_task, &tie};
    report_case("nonpreempt_tie_lower_index",
                pick_nonpreempt_sjf(&idle_obj, tie_tasks, 2) == &short_task,
                "lower index");

    struct task_struct *none[2] = {0};
    report_case("nonpreempt_empty_returns_idle",
                pick_nonpreempt_sjf(&idle_obj, none, 0) == idle,
                "idle fallback");

    cur.state = TASK_RUNNING; cur.remaining = 3;
    short_task.state = TASK_READY; short_task.burst = 1;
    report_case("nonpreempt_ignores_short_arrival",
                pick_nonpreempt_sjf(&cur, tasks, 2) == &cur,
                "no preemption");
    return 0;
}
"""
    missing_picker = (
        r"""
struct task_struct *pick_nonpreempt_sjf(struct task_struct *cur,
                                        struct task_struct *tasks[], int n) {
    (void)cur; (void)tasks; (void)n;
    return idle;
}
"""
        if preemptive
        else r"""
struct task_struct *pick_preempt_srtf(struct task_struct *cur,
                                      struct task_struct *tasks[], int n) {
    (void)cur; (void)tasks; (void)n;
    return idle;
}
"""
    )
    return _common_header() + _task_struct_definition(True) + r"""
struct task_struct *idle;
""" + code + missing_picker + tests.replace("idle,", "idle,") + r"""
"""


def _build_walk(code: str) -> str:
    return _common_header() + r"""
struct entry { uint64_t address, value; };
""" + code + r"""
static uint64_t pte_ptr(uint64_t ppn) { return (ppn << 10) | 1ULL; }
int main(void) {
    struct entry e[4];
    uint64_t pa = 0;
    uint64_t va = 0x80000abcULL;
    e[0] = (struct entry){0x1010, pte_ptr(0x2)};
    e[1] = (struct entry){0x2000, pte_ptr(0x3)};
    e[2] = (struct entry){0x3000, (0xaULL << 10) | 0x3};
    report_case("sample_walk", walk_4k(0x1000, va, e, 3, &pa) &&
                pa == 0xaabcULL, "0xaabc");

    uint64_t high_va = (0x1ffULL << 30) | (0x100ULL << 21) |
                       (0x15ULL << 12) | 0x345ULL;
    e[0] = (struct entry){0x4000 + 8 * 0x1ff, pte_ptr(0x5)};
    e[1] = (struct entry){0x5000 + 8 * 0x100, pte_ptr(0x6)};
    e[2] = (struct entry){0x6000 + 8 * 0x15, (0x80200ULL << 10) | 0x3};
    report_case("high_vpn_and_ppn", walk_4k(0x4000, high_va, e, 3, &pa) &&
                pa == 0x80200345ULL, "high physical page");

    report_case("missing_entry", !walk_4k(0x1000, va, e, 0, &pa),
                "false when absent");

    e[0] = (struct entry){0x1010, pte_ptr(0x2) & ~1ULL};
    report_case("invalid_pte", !walk_4k(0x1000, va, e, 1, &pa),
                "V=0");

    e[0] = (struct entry){0x1010, pte_ptr(0x2)};
    e[1] = (struct entry){0x2000, pte_ptr(0x3)};
    e[2] = (struct entry){0x3000, pte_ptr(0xa) | 0x4};
    report_case("write_without_read", !walk_4k(0x1000, va, e, 3, &pa),
                "W&&!R");

    e[0] = (struct entry){0x1010, pte_ptr(0x2)};
    e[1] = (struct entry){0x2000, pte_ptr(0x3)};
    e[2] = (struct entry){0x3000, pte_ptr(0xa) | (1ULL << 54)};
    report_case("reserved_high_bits", !walk_4k(0x1000, va, e, 3, &pa),
                "reserved bits");

    e[0] = (struct entry){0x1010, pte_ptr(0x2) | 0x2};
    report_case("early_leaf_rejected", !walk_4k(0x1000, va, e, 1, &pa),
                "leaf before level zero");
    return 0;
}
"""


def _build_map(code: str) -> str:
    return _common_header() + r"""
#define PGSIZE 0x1000ULL
#define PTE_V 0x1ULL
static _Alignas(4096) unsigned char mem_pool[64 * 4096];
static int alloc_count;
uint64_t PA2VA_OFFSET;
void *kalloc(void) {
    if (alloc_count >= 64) return NULL;
    void *p = &mem_pool[alloc_count++ * 4096];
    memset(p, 0, 4096);
    return p;
}
static uint64_t *root_table;
static void reset_map(void) {
    memset(mem_pool, 0, sizeof mem_pool);
    alloc_count = 0;
    PA2VA_OFFSET = (uint64_t)(uintptr_t)mem_pool - 0x80200000ULL;
}
static uint64_t leaf_at(uint64_t *root, uint64_t va) {
    uint64_t vpn[3] = {(va >> 12) & 0x1ff, (va >> 21) & 0x1ff,
                       (va >> 30) & 0x1ff};
    uint64_t *cur = root;
    for (int level = 2; level > 0; --level) {
        uint64_t pte = cur[vpn[level]];
        if (!(pte & PTE_V)) return 0;
        cur = (uint64_t *)(((pte >> 10) << 12) + PA2VA_OFFSET);
    }
    return cur[vpn[0]];
}
static int check_page(uint64_t *root, uint64_t va, uint64_t pa, uint64_t perm) {
    uint64_t leaf = leaf_at(root, va);
    return leaf != 0 && (leaf >> 10) == (pa >> 12) &&
           (leaf & 0x3ffULL) == (perm & 0x3ffULL);
}
""" + code + r"""
int main(void) {
    static _Alignas(4096) uint64_t root[512];
    root_table = root;
    reset_map(); memset(root, 0, sizeof root);
    create_mapping(root, 0x400000, 0x80200000, PGSIZE, 0x7);
    uint64_t root_index = (0x400000 >> 30) & 0x1ff;
    uint64_t vpn1pte = root[root_index];
    uint64_t *l1 = (uint64_t *)(((vpn1pte >> 10) << 12) + PA2VA_OFFSET);
    uint64_t l1pte = l1[(0x400000 >> 21) & 0x1ff];
    report_case("single_page_mapping", check_page(root, 0x400000, 0x80200000, 0x7) &&
                (vpn1pte & 0x3ff) == PTE_V && (l1pte & 0x3ff) == PTE_V &&
                alloc_count == 2, "physical PPN and offset");

    reset_map(); memset(root, 0, sizeof root);
    create_mapping(root, 0x500000, 0x80300000, 3 * PGSIZE, 0x3);
    report_case("three_contiguous_pages", check_page(root, 0x500000, 0x80300000, 0x3) &&
                check_page(root, 0x501000, 0x80301000, 0x3) &&
                check_page(root, 0x502000, 0x80302000, 0x3) &&
                alloc_count == 2, "reuse intermediate tables");

    reset_map(); memset(root, 0, sizeof root);
    create_mapping(root, 0x1ff000, 0x80400000, 2 * PGSIZE, 0x5);
    report_case("vpn1_boundary", check_page(root, 0x1ff000, 0x80400000, 0x5) &&
                check_page(root, 0x200000, 0x80401000, 0x5), "VPN[0]/VPN[1]");

    reset_map(); memset(root, 0, sizeof root);
    uint64_t va2 = 0x7ffff000ULL;
    create_mapping(root, va2, 0x80500000, 2 * PGSIZE, 0x3);
    report_case("vpn2_boundary", check_page(root, va2, 0x80500000, 0x3) &&
                check_page(root, va2 + PGSIZE, 0x80501000, 0x3), "VPN[2]");

    reset_map(); memset(root, 0, sizeof root);
    create_mapping(root, 0x900000, 0x80600000, 4 * PGSIZE, 0x7);
    int all = 1;
    for (int i = 0; i < 4; ++i)
        all &= check_page(root, 0x900000 + i * PGSIZE,
                          0x80600000 + i * PGSIZE, 0x7);
    report_case("walk_back_all_pages", all, "independent page walk");
    return 0;
}
"""


def _build_translate_page(code: str) -> str:
    return _common_header() + r"""
struct pte { uint32_t frame; bool valid; };
""" + code + r"""
int main(void) {
    struct pte pt[] = {{5, true}, {6, true}, {1, true}, {2, true}};
    uint32_t pa = 0;
    uint32_t la[] = {0, 8, 10, 15};
    uint32_t want[] = {20, 4, 6, 11};
    int all = 1;
    for (int i = 0; i < 4; ++i)
        all &= translate_page(la[i], 2, pt, 4, &pa) && pa == want[i];
    report_case("chapter_8_31_table", all, "offset_bits=2");

    struct pte big[] = {{0x12345, true}};
    report_case("four_k_page", translate_page(0xabc, 12, big, 1, &pa) &&
                pa == 0x12345abc, "4KB translation");

    report_case("page_table_oob", !translate_page(0x20, 2, pt, 4, &pa),
                "p >= length");

    struct pte invalid[] = {{0, false}};
    report_case("invalid_frame_zero", !translate_page(0, 2, invalid, 1, &pa),
                "valid bit");

    report_case("last_valid_entry", translate_page(15, 2, pt, 4, &pa) &&
                pa == 11, "last index");
    return 0;
}
"""


def _build_translate_seg(code: str) -> str:
    return _common_header() + r"""
struct seg_desc { uint32_t limit, base; };
""" + code + r"""
int main(void) {
    struct seg_desc st[5] = {
        {0x10, 0x1000}, {0x20, 0x2000}, {0x100, 0x3000},
        {0x8, 0x4000}, {0x1000, 0x5000}
    };
    uint32_t pa = 0;
    int all = 1;
    for (uint32_t i = 0; i < 5; ++i)
        all &= translate_seg(i, 0, st, 5, &pa) &&
               pa == st[i].base;
    report_case("five_segment_starts", all, "offset=0");

    all = 1;
    for (uint32_t i = 0; i < 5; ++i)
        all &= translate_seg(i, st[i].limit - 1, st, 5, &pa) &&
               pa == st[i].base + st[i].limit - 1;
    report_case("five_segment_last_bytes", all, "limit-1");

    report_case("offset_equal_limit_rejected",
                !translate_seg(1, st[1].limit, st, 5, &pa),
                "strict upper bound");
    report_case("segment_oob_rejected",
                !translate_seg(5, 0, st, 5, &pa), "seg >= stlr");

    struct seg_desc zero = {0, 0x9000};
    report_case("zero_limit_rejected", !translate_seg(0, 0, &zero, 1, &pa),
                "empty segment");
    return 0;
}
"""


def _extract_case_lines(stdout: str) -> list[dict[str, object]]:
    cases: list[dict[str, object]] = []
    for line in stdout.splitlines():
        if not line.startswith("CASE\t"):
            continue
        parts = line.split("\t", 3)
        if len(parts) != 4:
            continue
        _, status, name, detail = parts
        cases.append({"name": name, "passed": status == "PASS", "detail": detail})
    return cases


def _sanitize_output(text: str, temp_dir: Path) -> str:
    value = text.replace(str(temp_dir), "<tmp>")
    value = re.sub(r"[A-Za-z]:\\[^ \r\n]*\\(?:tmp|tmp[a-z0-9_-]*)[^ \r\n]*", "<tmp>", value,
                   flags=re.IGNORECASE)
    return value[-12000:]


def _builder_for(problem_id: str, step_index: int) -> Callable[[str], str] | None:
    builders: dict[tuple[str, int], Callable[[str], str]] = {
        ("sa-m1-lab2", 0): _build_lab2_tick,
        ("sa-m1-lab2", 1): _build_lab2_schedule,
        ("sa-m1-lab2-real", 0): lambda code: _build_lab2_real(code, False),
        ("sa-m1-lab2-real", 1): lambda code: _build_lab2_real(code, True),
        ("sa-m1-rr-hook", 0): _build_rr_hook,
        ("sa-m1-rr", 1): _build_round_robin,
        ("sa-m1-ppt-sjf", 1): lambda code: _build_picker(code, False),
        ("sa-m1-ppt-sjf", 2): lambda code: _build_picker(code, True),
        ("sa-m2-walk", 1): _build_walk,
        ("sa-m2-map", 0): _build_map,
        ("sa-m2-ppt-trans", 1): _build_translate_page,
        ("sa-m2-ppt-trans", 2): _build_translate_seg,
    }
    return builders.get((problem_id, step_index))


def run_c_submission(
    problem_id: str,
    step_index: int,
    user_code: str,
    timeout_sec: float = 5.0,
) -> dict:
    """编译并运行一次 C 提交，返回固定结构的评测结果。"""

    result = {
        "ok": True,
        "passedAll": False,
        "stage": "compile",
        "compilerOutput": "",
        "runtimeError": "",
        "passedCount": 0,
        "totalCount": 0,
        "cases": [],
    }
    builder = _builder_for(problem_id, step_index)
    if builder is None:
        result["ok"] = False
        result["runtimeError"] = "未知题号或步骤"
        return result
    try:
        clean_code = _sanitize_user_code(user_code)
        source = builder(clean_code)
    except SubmissionRejected as exc:
        result["runtimeError"] = str(exc)
        return result
    except Exception as exc:
        result["runtimeError"] = f"生成评测程序失败: {exc}"
        return result

    timeout = max(0.1, min(float(timeout_sec), 30.0))
    with tempfile.TemporaryDirectory(prefix="os_exam_") as temp_name:
        temp_dir = Path(temp_name)
        c_path = temp_dir / "submission.c"
        exe_path = temp_dir / ("submission.exe" if os.name == "nt" else "submission")
        c_path.write_text(source, encoding="utf-8")
        compile_cmd = [
            "gcc",
            "-std=c11",
            "-O2",
            "-Wall",
            "-Wextra",
            "-Werror=implicit-function-declaration",
            "-Werror=int-conversion",
            str(c_path),
            "-o",
            str(exe_path),
        ]
        try:
            compiled = subprocess.run(
                compile_cmd,
                cwd=temp_dir,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
            )
        except FileNotFoundError:
            result["runtimeError"] = "未找到本机 gcc"
            return result
        except subprocess.TimeoutExpired as exc:
            result["stage"] = "timeout"
            result["runtimeError"] = "gcc 编译超时"
            result["compilerOutput"] = _sanitize_output(
                (exc.stdout or "") + (exc.stderr or ""), temp_dir
            )
            return result
        result["compilerOutput"] = _sanitize_output(
            compiled.stdout + compiled.stderr, temp_dir
        )
        if compiled.returncode != 0:
            result["stage"] = "compile"
            result["runtimeError"] = "GCC 编译失败"
            return result

        popen_kwargs: dict = {
            "cwd": temp_dir,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
        }
        if os.name == "nt":
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        else:
            popen_kwargs["start_new_session"] = True

        try:
            proc = subprocess.Popen([str(exe_path)], **popen_kwargs)
            try:
                stdout, stderr = proc.communicate(timeout=timeout)
                returncode = proc.returncode
            except subprocess.TimeoutExpired:
                if os.name == "nt":
                    subprocess.run(
                        ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                        capture_output=True,
                        timeout=5,
                    )
                else:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except OSError:
                        proc.kill()
                try:
                    out_tail, err_tail = proc.communicate(timeout=2)
                except Exception:
                    out_tail, err_tail = "", ""
                result["stage"] = "timeout"
                result["runtimeError"] = "运行超时，可能存在死循环或无限递归"
                result["compilerOutput"] = _sanitize_output(
                    result["compilerOutput"] + (out_tail or "") + (err_tail or ""),
                    temp_dir,
                )
                return result
        except OSError as exc:
            result["stage"] = "runtime"
            result["runtimeError"] = f"无法启动测试程序: {exc}"
            return result

        result["stage"] = "run"
        result["compilerOutput"] = _sanitize_output(result["compilerOutput"], temp_dir)
        cases = _extract_case_lines(stdout)
        result["cases"] = cases
        result["totalCount"] = len(cases)
        result["passedCount"] = sum(1 for case in cases if case["passed"])
        if returncode != 0:
            result["stage"] = "runtime"
            result["runtimeError"] = (
                f"测试程序退出码 {returncode}，"
                f"stderr={_sanitize_output(stderr, temp_dir).strip()}"
            )
        elif not cases:
            result["runtimeError"] = "测试主程序没有输出有效 CASE 结果"
        elif result["passedCount"] != result["totalCount"]:
            result["runtimeError"] = "存在未通过测例"
        result["passedAll"] = (
            result["ok"]
            and result["stage"] == "run"
            and result["totalCount"] > 0
            and result["passedCount"] == result["totalCount"]
        )
        return result


__all__ = ["run_c_submission", "PROBLEM_COUNT"]
