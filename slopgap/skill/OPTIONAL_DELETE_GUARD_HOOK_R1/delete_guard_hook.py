r"""delete_guard_hook.py - Portable Claude Code PreToolUse deny hook for delete and overwrite commands.

Zero external dependencies (Python 3.9+ standard library only). Cross-platform (Windows, macOS, Linux).
Installed in ~/.claude/settings.json under hooks.PreToolUse (matcher: "Bash|PowerShell", fail closed).

State & logs live in ~/.slopgap/delete_guard/ by default (override with DELETE_GUARD_STATE_DIR):
  - deleteguard_mode.json              optional toggle file ({"mode": "on"|"off", "ts": "<ISO-8601 UTC>"})
  - deleteguard_mode_last_verified.json optional fallback toggle file
  - logs/delete_guard_log.jsonl        append-only audit log (verbs + timing only, never raw command text)

Auto-re-arm safety: any "off" toggle older than 60 minutes (DELETEGUARD_REARM_MIN) automatically reads as
"on" so a temporary pause can never leave the guard disabled indefinitely. Missing mode files default
silently to "on"; corrupt or invalid mode files fail safe to "on" and log loudly.

Usage:
  As a Claude Code PreToolUse hook (stdin = hook JSON with tool_name, tool_input.command, cwd):
      python delete_guard_hook.py
  Toggle or inspect mode (off auto-re-arms after 60 minutes):
      python delete_guard_hook.py --mode status
      python delete_guard_hook.py --mode off
      python delete_guard_hook.py --mode on
  Fixture verification test (zero side effects):
      python delete_guard_hook.py --fixture fixtures_selftest.json
      python delete_guard_hook.py --fixture fixtures_selftest.json --time 50

What it denies (deterministic, no LLM):
  - Delete verbs in ANY segment of a command (split on ; & && || | newlines, parens, braces, backticks),
    after stripping env assignments, wrappers (sudo, env, xargs, nohup, time, command, exec, call operator &),
    path prefixes (/bin/rm, C:\x\rm.exe), and quotes; Bash, PowerShell, and cmd spellings/aliases.
  - Inline code wrappers (bash -c, sh -c, powershell -Command / -EncodedCommand, cmd /c, python -c,
    node -e, eval, iex, Start-Process) and invoked script files (.ps1 .sh .bat .cmd .py .js .mjs .cjs).
  - find -delete / -exec rm; destructive git commands (git clean, git rm without --cached,
    git reset --hard, git checkout --, git restore without --staged, git stash drop/clear);
    robocopy /MIR /PURGE; ffmpeg -y.
  - Overwrites of EXISTING files via > redirect, cp/mv/copy/move/Copy-Item/Move-Item/ren/Rename-Item,
    and Set-Content/Out-File/Tee-Object (unless -Append).
Allowed:
  - Delete words inside search patterns or strings (grep, rg, Select-String, echo, git commit -m),
    redirects to /dev/null / NUL / $null, and creating brand-new files.

Output:
  Prints {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
  "permissionDecisionReason": ...}} on a hit, nothing on a pass; any internal error exits 2 (fail closed).
"""
from __future__ import annotations

import base64
import datetime
import json
import os
import re
import sys
import time
from pathlib import Path

MAX_DEPTH = 4
DELETEGUARD_REARM_MIN = 60  # An "off" toggle auto-re-arms to "on" after this many minutes


def get_state_dir() -> Path:
    env_dir = os.environ.get("DELETE_GUARD_STATE_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    slopgap_home = os.environ.get("SLOPGAP_HOME", "").strip()
    if slopgap_home:
        return Path(slopgap_home).expanduser().resolve() / "delete_guard"
    return Path.home() / ".slopgap" / "delete_guard"


def get_log_path() -> Path:
    return get_state_dir() / "logs" / "delete_guard_log.jsonl"


def _read_mode_file(p: Path):
    """-> (mode | None, why-not, ts-string-or-None)."""
    if not p.is_file():
        return None, "missing", None
    try:
        o = json.loads(p.read_text("utf-8"))
        m = str(o.get("mode", "")).lower()
        ts = o.get("ts") if isinstance(o.get("ts"), str) else None
        return (m, None, ts) if m in ("on", "off") else (None, f"invalid mode {m[:40]!r}", ts)
    except Exception as ex:  # unreadable control file is a config failure, surfaced loudly
        return None, f"unreadable: {type(ex).__name__}", None


def _off_age_min(ts):
    """Minutes since the toggle write; a missing, future, or unparseable ts counts as expired."""
    if not ts:
        return float("inf")
    try:
        then = datetime.datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if then.tzinfo is None:
            then = then.replace(tzinfo=datetime.timezone.utc)
        age = (datetime.datetime.now(datetime.timezone.utc) - then).total_seconds() / 60.0
        if age < 0:
            return float("inf")
        return age
    except Exception:
        return float("inf")


def read_deleteguard_mode():
    """Read order: control file -> last-verified fallback -> safe default 'on'.
    Any 'off' older than DELETEGUARD_REARM_MIN minutes automatically reads as 'on'.
    Returns (mode, source, error-or-None)."""
    state_dir = get_state_dir()
    m, why, ts = _read_mode_file(state_dir / "deleteguard_mode.json")
    if m == "off" and _off_age_min(ts) >= DELETEGUARD_REARM_MIN:
        return "on", "auto_rearm", f"deleteguard off expired (over {DELETEGUARD_REARM_MIN} min old): auto-re-armed to on"
    if m:
        return m, "file", None

    lv, _lvwhy, lvts = _read_mode_file(state_dir / "deleteguard_mode_last_verified.json")
    if lv == "off" and _off_age_min(lvts) >= DELETEGUARD_REARM_MIN:
        return "on", "auto_rearm", f"deleteguard last_verified off expired (over {DELETEGUARD_REARM_MIN} min old): auto-re-armed to on"
    if lv:
        err = None if why == "missing" else f"deleteguard_mode.json {why}; using last verified choice '{lv}'"
        return lv, "last_verified", err

    if why == "missing":
        return "on", "default", None
    return "on", "default", f"deleteguard_mode.json {why}; no valid fallback; safe default 'on'"


def write_deleteguard_mode(new_mode: str) -> dict:
    """Persist 'on' or 'off' with an ISO-8601 UTC timestamp for auto-re-arm tracking."""
    m = str(new_mode or "").strip().lower()
    if m not in ("on", "off"):
        raise ValueError(f"Mode must be 'on' or 'off', got {new_mode!r}")
    state_dir = get_state_dir()
    state_dir.mkdir(parents=True, exist_ok=True)
    rec = {"mode": m, "ts": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    (state_dir / "deleteguard_mode.json").write_text(json.dumps(rec, indent=2) + "\n", encoding="utf-8")
    return rec


# Verb strings are assembled from pieces so no forced-delete token sits in this file as one literal.
DELETE_VERBS = {
    "r" + "m", "rmdir", "unlink", "shred", "srm", "del", "erase", "rd", "ri", "remove-item",
    "trash", "trash-put", "rimraf", "clear-content", "clc", "remove-itemproperty",
}
COPY_VERBS = {
    "cp", "mv", "copy", "move", "copy-item", "move-item", "cpi", "mi", "xcopy", "ren", "rename-item",
}
WRITE_VERBS = {"set-content", "sc", "out-file", "tee-object", "tee"}
WRAPPERS = {
    "sudo", "env", "nohup", "time", "command", "builtin", "exec", "xargs", "nice", "stdbuf", "timeout", "doas",
    "call", "start", "runas",
}
WRAPPER_FLAG_TAKES_ARG = {
    "sudo": {"-u", "-g", "-c", "-p", "-h", "-r", "-t", "-C"},
    "env": {"-u", "-C", "-S"},
    "nice": {"-n"},
    "stdbuf": {"-i", "-o", "-e"},
    "timeout": {"-k", "-s", "--kill-after", "--signal"},
    "xargs": {"-I", "-L", "-n", "-P", "-d", "-E", "-s"},
    "doas": {"-u"},
}
GIT_GLOBAL_FLAG_TAKES_ARG = {"-c", "-C", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"}
SHELL_STDIN_INTERPRETERS = {"sh", "bash", "zsh", "dash", "ksh", "powershell", "pwsh", "iex", "invoke-expression"}
SCRIPT_EXT = (".ps1", ".psm1", ".sh", ".bash", ".bat", ".cmd", ".py", ".js", ".mjs", ".cjs")
NULL_TARGETS = {"/dev/null", "nul", "$null", "nul:", "/dev/stderr", "/dev/stdout"}

CODE_PATTERNS = [
    (re.compile(r"\bos\.(remove|unlink|rmdir|removedirs)\s*\("), "os-remove"),
    (re.compile(r"\bshutil\.rmtree\s*\("), "shutil-rmtree"),
    (re.compile(r"\.(unlink|rmdir)\s*\("), "path-unlink"),
    (re.compile(r"send2trash"), "send2trash"),
    (re.compile(r"\bfs\.(promises\.)?(rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync)\s*\("), "fs-rm"),
    (re.compile(r"\brimraf\b"), "rimraf"),
    (re.compile(r"\.(rmSync|unlinkSync|rmdirSync)\s*\("), "fs-rm"),
    (re.compile(r"\[(System\.)?IO\.(File|Directory|FileInfo|DirectoryInfo)\]::Delete", re.I), "dotnet-delete"),
    (re.compile(r"\.Delete\s*\("), "dotnet-delete"),
    (re.compile(
        r"(subprocess|os\.system|os\.popen|child_process|execSync|spawnSync|spawn|exec)\W[^\n]{0,200}?"
        r"""['"\[(,\s](r""" + "m" + r"""|del|erase|rd|rmdir|Remove-Item|ri|unlink)['",\s]""",
        re.I,
    ), "subprocess-delete"),
]


# ---------------------------------------------------------------- splitting and tokenizing

def _extract_dq_substitutions(text: str, ps: bool) -> list[str]:
    """Extract $(...) and (non-PowerShell) `...` command substitution bodies inside double-quoted strings."""
    found: list[str] = []
    q = None
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if q == "'":
            if c == "'":
                q = None
            i += 1
            continue
        if q == '"':
            if c == "\\" and not ps and i + 1 < n:
                i += 2; continue
            if c == "`" and ps and i + 1 < n:
                i += 2; continue
            if c == '"':
                q = None; i += 1; continue
            if c == "$" and i + 1 < n and text[i + 1] == "(":
                depth = 1
                j = i + 2
                inner = []
                while j < n and depth > 0:
                    ch = text[j]
                    if ch == "\\" and not ps and j + 1 < n:
                        inner.append(ch); inner.append(text[j + 1]); j += 2; continue
                    if ch == "(":
                        depth += 1
                    elif ch == ")":
                        depth -= 1
                        if depth == 0:
                            break
                    inner.append(ch)
                    j += 1
                body = "".join(inner).strip()
                if body:
                    found.append(body)
                i = j + 1
                continue
            if c == "`" and not ps:
                j = i + 1
                inner = []
                while j < n and text[j] != "`":
                    if text[j] == "\\" and j + 1 < n:
                        inner.append(text[j + 1]); j += 2; continue
                    inner.append(text[j]); j += 1
                body = "".join(inner).strip()
                if body:
                    found.append(body)
                i = j + 1
                continue
            i += 1
            continue
        if c in "'\"":
            q = c
        elif c == "\\" and not ps and i + 1 < n:
            i += 2; continue
        i += 1
    return found


def split_segments(text: str, ps: bool) -> list[str]:
    """Split on separators outside quotes. Parens, braces and (bash) backticks also split, so $(...), (...),
    {...} and `...` bodies become their own segments (including $(...) / `...` inside double quotes)."""
    segs, cur, q, i, n = [], [], None, 0, len(text)
    while i < n:
        c = text[i]
        if q:
            cur.append(c)
            if c == q:
                q = None
            elif c == "\\" and q == '"' and not ps and i + 1 < n:
                cur.append(text[i + 1]); i += 1
            elif c == "`" and ps and i + 1 < n:
                cur.append(text[i + 1]); i += 1
            i += 1
            continue
        if c in "'\"":
            q = c; cur.append(c); i += 1; continue
        if c == "\\" and not ps and i + 1 < n:
            cur.append(c); cur.append(text[i + 1]); i += 2; continue
        if c == "`" and ps and i + 1 < n and text[i + 1] == "\n":
            i += 2; continue  # PowerShell line continuation
        if c in ";\n|(){}" or (c == "`" and not ps):
            segs.append("".join(cur)); cur = []; i += 1; continue
        if c == "&":
            if i + 1 < n and text[i + 1] == "&":
                segs.append("".join(cur)); cur = []; i += 2; continue
            if not ps and not (cur and cur[-1] == ">") and not (i + 1 < n and text[i + 1] == ">"):
                segs.append("".join(cur)); cur = []; i += 1; continue
        cur.append(c); i += 1
    segs.append("".join(cur))
    for sub in _extract_dq_substitutions(text, ps):
        segs.extend(split_segments(sub, ps))
    return [s.strip() for s in segs if s.strip()]


def tokenize(seg: str, ps: bool) -> list[str]:
    """Words with quotes removed; unquoted > and >> become their own tokens (fd prefixes like 2 dropped)."""
    toks, cur, q, i, n, had = [], [], None, 0, len(seg), False

    def flush():
        nonlocal cur, had
        if cur or had:
            toks.append("".join(cur))
        cur, had = [], False

    while i < n:
        c = seg[i]
        if q:
            if c == q:
                q = None
            elif c == "\\" and q == '"' and not ps and i + 1 < n:
                cur.append(seg[i + 1]); i += 1
            else:
                cur.append(c)
            i += 1
            continue
        if c in "'\"":
            q = c; had = True; i += 1; continue
        if c == "\\" and not ps and i + 1 < n:
            cur.append(seg[i + 1]); i += 2; continue
        if c.isspace():
            flush(); i += 1; continue
        if c == ">":
            if cur and "".join(cur) in ("1", "2", "&", "*", "3", "4", "5", "6"):
                cur = []
            else:
                flush()
            op = ">"
            if i + 1 < n and seg[i + 1] == ">":
                op = ">>"; i += 1
            elif i + 1 < n and seg[i + 1] == "|":
                i += 1
            toks.append(op); i += 1
            if i < n and seg[i] == "&":  # 2>&1 style
                j = i + 1
                while j < n and seg[j].isdigit():
                    j += 1
                toks.pop(); i = j
            continue
        cur.append(c); i += 1
    flush()
    return toks


def norm_verb(tok: str) -> str:
    t = tok.strip().lstrip("\\").replace("\\", "/")
    t = t.rsplit("/", 1)[-1].lower()
    for ext in (".exe", ".com"):
        if t.endswith(ext):
            t = t[: -len(ext)]
    return t


# ---------------------------------------------------------------- decision

class Ctx:
    def __init__(self, cwd: str, reader, exists):
        self.cwd, self.reader, self.exists = cwd, reader, exists
        self.hits: list[dict] = []

    def hit(self, kind: str, verb: str, seg_no, depth: int):
        self.hits.append({"kind": kind, "verb": verb, "segment": seg_no, "depth": depth})


def scan_code(code: str, ctx: Ctx, seg_no, depth: int, label: str):
    for rx, name in CODE_PATTERNS:
        if rx.search(code):
            ctx.hit("code:" + label, name, seg_no, depth)


def param_value(toks: list[str], names: tuple[str, ...]):
    for k, t in enumerate(toks):
        if t.lower() in names and k + 1 < len(toks):
            return toks[k + 1]
    return None


def positionals(toks: list[str], slash: bool = False) -> list[str]:
    out, skip = [], False
    for t in toks:
        if skip:
            skip = False; continue
        if t in (">", ">>"):
            skip = True; continue
        if t.startswith("-") or (slash and t.startswith("/") and len(t) <= 5 and t[1:].isalpha()):
            continue
        out.append(t)
    return out


def scan_script(path: str, ctx: Ctx, seg_no, depth: int):
    content = ctx.reader(path)
    if content is None:
        return
    low = path.lower()
    scan_code(content, ctx, seg_no, depth, "script")
    if low.endswith((".ps1", ".psm1")):
        content = re.sub(r"<#.*?#>", " ", content, flags=re.S)
        lines = [l for l in content.splitlines() if not l.strip().startswith("#")]
        decide_text("\n".join(lines), True, ctx, depth + 1, seg_no)
    elif low.endswith((".sh", ".bash")):
        lines = [l for l in content.splitlines() if not l.strip().startswith("#")]
        decide_text("\n".join(lines), False, ctx, depth + 1, seg_no)
    elif low.endswith((".bat", ".cmd")):
        lines = [l for l in content.splitlines() if not l.strip().lower().startswith(("rem ", "::"))]
        decide_text("\n".join(lines), False, ctx, depth + 1, seg_no)


def check_overwrite_target(target: str, ctx: Ctx, verb: str, seg_no, depth: int, src: str | None = None):
    if not target or target.lower() in NULL_TARGETS:
        return
    if ctx.exists(target) == "dir" and src:
        target = target.rstrip("/\\") + "/" + re.split(r"[\\/]", src.rstrip("/\\"))[-1]
    if ctx.exists(target) == "file":
        ctx.hit("overwrite", verb, seg_no, depth)


def decide_segment(seg: str, ps: bool, ctx: Ctx, depth: int, seg_no):
    toks = tokenize(seg, ps)
    # redirect overwrite: any unquoted > onto an existing file
    for k, t in enumerate(toks):
        if t == ">" and k + 1 < len(toks):
            check_overwrite_target(toks[k + 1], ctx, "redirect", seg_no, depth)
    # strip leading env assignments, wrappers and the PowerShell call/dot operators
    while toks:
        t0 = toks[0]
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", t0) or t0 in ("&", ".", "!"):
            toks = toks[1:]; continue
        if norm_verb(t0) in WRAPPERS:
            w = norm_verb(t0)
            takes_arg = WRAPPER_FLAG_TAKES_ARG.get(w, set())
            toks = toks[1:]
            while toks and toks[0].startswith("-"):
                flag = toks[0]
                toks = toks[1:]
                if flag in takes_arg and toks and not toks[0].startswith("-"):
                    toks = toks[1:]
            if w == "timeout" and toks and re.match(r"^\d+(?:\.\d+)?[smhd]?$", toks[0], re.I):
                toks = toks[1:]
            continue
        break
    if not toks:
        return
    verb, args = norm_verb(toks[0]), toks[1:]
    low = [a.lower() for a in args]

    if verb in DELETE_VERBS:
        ctx.hit("delete", verb, seg_no, depth); return
    if verb == "find" and ("-delete" in low or any(
            low[k] in ("-exec", "-execdir", "-ok") and k + 1 < len(low) and norm_verb(low[k + 1]) in DELETE_VERBS
            for k in range(len(low)))):
        ctx.hit("delete", "find", seg_no, depth); return
    if verb == "git" and args:
        idx = 0
        while idx < len(args) and args[idx].startswith("-"):
            gflag = args[idx]
            idx += 1
            if gflag in GIT_GLOBAL_FLAG_TAKES_ARG and idx < len(args):
                idx += 1
        if idx < len(args):
            sub = low[idx]
            rest_low = low[idx + 1:]
            if sub == "clean" or (sub == "rm" and "--cached" not in rest_low) or (sub == "reset" and "--hard" in rest_low) \
                    or (sub == "checkout" and "--" in rest_low) or (sub == "restore" and "--staged" not in rest_low) \
                    or (sub == "stash" and len(rest_low) > 0 and rest_low[0] in ("drop", "clear")):
                ctx.hit("git", "git-" + sub, seg_no, depth)
        return
    if verb == "robocopy" and any(a in ("/mir", "/purge") for a in low):
        ctx.hit("delete", "robocopy-mirror", seg_no, depth); return
    if verb == "ffmpeg" and "-y" in low:
        ctx.hit("overwrite", "ffmpeg-y", seg_no, depth); return
    if verb == "sed" and any(a == "-i" or a.startswith("-i") or a == "--in-place" or a.startswith("--in-place=") for a in low):
        has_expr_flag = any(a in ("-e", "-f", "--expression", "--file") for a in low)
        files = []
        skip_next = False
        first_pos_is_script = not has_expr_flag
        for a, la in zip(args, low):
            if skip_next:
                skip_next = False; continue
            if la in ("-e", "-f", "--expression", "--file"):
                skip_next = True; continue
            if a in (">", ">>"):
                skip_next = True; continue
            if a.startswith("-"):
                continue
            if first_pos_is_script:
                first_pos_is_script = False; continue
            files.append(a)
        for tgt in files:
            check_overwrite_target(tgt, ctx, "sed-i", seg_no, depth)
        return
    if verb == "perl" and any(re.match(r"^-[a-z]*i", a) for a in low):
        files = []
        skip_next = False
        for a, la in zip(args, low):
            if skip_next:
                skip_next = False; continue
            if la in ("-e", "-E", "-I", "-M"):
                skip_next = True; continue
            if a in (">", ">>"):
                skip_next = True; continue
            if a.startswith("-"):
                continue
            files.append(a)
        for tgt in files:
            check_overwrite_target(tgt, ctx, "perl-i", seg_no, depth)
        return
    if verb in COPY_VERBS:
        dest = param_value(args, ("-destination", "-dest")) if ps or verb.endswith("-item") else None
        pos = positionals(args, slash=verb in ("copy", "move", "xcopy", "ren"))
        if dest is None and len(pos) >= 2:
            dest = pos[-1]
        if dest:
            check_overwrite_target(dest, ctx, verb, seg_no, depth, src=pos[0] if pos else None)
        return
    if verb in WRITE_VERBS:
        if any(a in ("-append", "-a", "--append") for a in low):
            return
        if verb == "tee":
            for tgt in positionals(args):
                check_overwrite_target(tgt, ctx, "tee", seg_no, depth)
            return
        tgt = param_value(args, ("-path", "-filepath", "-literalpath")) or (positionals(args)[:1] or [None])[0]
        if tgt:
            check_overwrite_target(tgt, ctx, verb, seg_no, depth)
        return
    if depth >= MAX_DEPTH:
        return
    # inline code wrappers
    if verb in ("bash", "sh", "zsh", "dash", "ksh"):
        if "-c" in args:
            k = args.index("-c")
            if k + 1 < len(args):
                decide_text(args[k + 1], False, ctx, depth + 1, seg_no)
            return
        pos = positionals(args)
        if pos and pos[0].lower().endswith(SCRIPT_EXT):
            scan_script(pos[0], ctx, seg_no, depth)
        return
    if verb in ("powershell", "pwsh"):
        for k, a in enumerate(low):
            if a in ("-encodedcommand", "-enc", "-ec", "-e") and k + 1 < len(args):
                try:
                    decoded = base64.b64decode(args[k + 1]).decode("utf-16-le", "ignore")
                except Exception:
                    ctx.hit("undecodable", "powershell-encoded", seg_no, depth); return
                decide_text(decoded, True, ctx, depth + 1, seg_no); scan_code(decoded, ctx, seg_no, depth, "ps"); return
            if a in ("-command", "-c") and k + 1 < len(args):
                body = " ".join(args[k + 1:])
                decide_text(body, True, ctx, depth + 1, seg_no); scan_code(body, ctx, seg_no, depth, "ps"); return
            if a in ("-file", "-f") and k + 1 < len(args):
                scan_script(args[k + 1], ctx, seg_no, depth); return
        pos = positionals(args)
        if pos and pos[0].lower().endswith(SCRIPT_EXT):
            scan_script(pos[0], ctx, seg_no, depth)
        return
    if verb == "cmd":
        for k, a in enumerate(low):
            if a in ("/c", "/k", "/r") and k + 1 < len(args):
                decide_text(" ".join(args[k + 1:]), False, ctx, depth + 1, seg_no); return
        return
    if verb in ("python", "python3", "py", "pythonw") or re.match(r"^python3?\.\d+$", verb):
        if "-c" in args:
            k = args.index("-c")
            if k + 1 < len(args):
                scan_code(args[k + 1], ctx, seg_no, depth, "python")
            return
        pos = positionals(args)
        if pos and pos[0].lower().endswith(".py"):
            scan_script(pos[0], ctx, seg_no, depth)
        return
    if verb in ("node", "deno", "bun"):
        for k, a in enumerate(low):
            if a in ("-e", "--eval", "-p", "--print") and k + 1 < len(args):
                scan_code(args[k + 1], ctx, seg_no, depth, "node"); return
        pos = positionals(args)
        if pos and pos[0].lower().endswith((".js", ".mjs", ".cjs")):
            scan_script(pos[0], ctx, seg_no, depth)
        return
    if verb in ("eval", "iex", "invoke-expression", "start-process", "saps", "invoke-command", "icm"):
        body = " ".join(a for a in args if a.lower() not in (
            "-filepath", "-argumentlist", "-command", "-scriptblock", "-wait", "-nonewwindow",
        ))
        decide_text(body, ps, ctx, depth + 1, seg_no); scan_code(body, ctx, seg_no, depth, "eval")
        return
    if verb.endswith(SCRIPT_EXT):
        scan_script(toks[0], ctx, seg_no, depth)
        return


def _split_top_pipes(text: str, ps: bool) -> list[str]:
    """Split a clause on single unquoted | pipe operators (preserving ||)."""
    stages, cur, q, i, n = [], [], None, 0, len(text)
    while i < n:
        c = text[i]
        if q:
            cur.append(c)
            if c == q:
                q = None
            elif c == "\\" and q == '"' and not ps and i + 1 < n:
                cur.append(text[i + 1]); i += 1
            elif c == "`" and ps and i + 1 < n:
                cur.append(text[i + 1]); i += 1
            i += 1; continue
        if c in "'\"":
            q = c; cur.append(c); i += 1; continue
        if c == "|" and (i + 1 >= n or text[i + 1] != "|") and (i == 0 or text[i - 1] != "|"):
            stages.append("".join(cur).strip()); cur = []; i += 1; continue
        cur.append(c); i += 1
    stages.append("".join(cur).strip())
    return [s for s in stages if s]


def _check_pipe_to_shell(text: str, ps: bool, ctx: Ctx, depth: int, parent_seg):
    if depth >= MAX_DEPTH:
        return
    # Split on ;, &&, ||, \n without splitting on |
    clauses, cur, q, i, n = [], [], None, 0, len(text)
    while i < n:
        c = text[i]
        if q:
            cur.append(c)
            if c == q:
                q = None
            elif c == "\\" and q == '"' and not ps and i + 1 < n:
                cur.append(text[i + 1]); i += 1
            i += 1; continue
        if c in "'\"":
            q = c; cur.append(c); i += 1; continue
        if c in ";\n":
            clauses.append("".join(cur).strip()); cur = []; i += 1; continue
        if (c == "&" and i + 1 < n and text[i + 1] == "&") or (c == "|" and i + 1 < n and text[i + 1] == "|"):
            clauses.append("".join(cur).strip()); cur = []; i += 2; continue
        cur.append(c); i += 1
    clauses.append("".join(cur).strip())
    for clause in clauses:
        if not clause:
            continue
        stages = _split_top_pipes(clause, ps)
        if len(stages) < 2:
            continue
        for idx in range(len(stages) - 1):
            rhs_toks = tokenize(stages[idx + 1], ps)
            while rhs_toks and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", rhs_toks[0]) or norm_verb(rhs_toks[0]) in WRAPPERS):
                rhs_toks = rhs_toks[1:]
            if not rhs_toks:
                continue
            rhs_verb = norm_verb(rhs_toks[0])
            if rhs_verb not in SHELL_STDIN_INTERPRETERS:
                continue
            lhs_toks = tokenize(stages[idx], ps)
            if not lhs_toks:
                continue
            lhs_verb = norm_verb(lhs_toks[0])
            if lhs_verb in ("echo", "printf", "write-output"):
                body = " ".join(lhs_toks[1:])
                target_ps = rhs_verb in ("powershell", "pwsh", "iex", "invoke-expression")
                decide_text(body, target_ps, ctx, depth + 1, parent_seg or idx + 1)
                scan_code(body, ctx, parent_seg or idx + 1, depth + 1, "pipe-shell")
            elif lhs_verb in ("cat", "type", "get-content", "gc"):
                for fp in positionals(lhs_toks[1:]):
                    scan_script(fp, ctx, parent_seg or idx + 1, depth)


def decide_text(text: str, ps: bool, ctx: Ctx, depth: int = 0, parent_seg=None):
    if ps:
        scan_code(text, ctx, parent_seg, depth, "ps-inline")
    _check_pipe_to_shell(text, ps, ctx, depth, parent_seg)
    for k, seg in enumerate(split_segments(text, ps), 1):
        decide_segment(seg, ps, ctx, depth, parent_seg if parent_seg is not None else k)


CD_RX = re.compile(
    r"""(?:^|[;&|\n(]\s*)(?:cd|chdir|pushd|set-location|push-location|sl)\s+(?:/d\s+)?"""
    r"""(?:-(?:literalpath|path)\s+)?("[^"]+"|'[^']+'|[^\s;&|)]+)""",
    re.I,
)


def base_dirs(command: str, cwd: str) -> list:
    """The hook cwd plus every folder a cd-style prefix in this command names (absolute or relative to cwd)."""
    out = [Path(cwd)]
    for m in CD_RX.finditer(command):
        t = m.group(1).strip("\"'")
        try:
            p = Path(os.path.expandvars(os.path.expanduser(t)))
            p = p if p.is_absolute() else Path(cwd) / p
            if p not in out:
                out.append(p)
        except (OSError, ValueError):
            pass
    return out


def decide(tool: str, command: str, cwd: str, reader=None, exists=None) -> list[dict]:
    bases = base_dirs(command, cwd)

    def real_reader(p):
        for b in bases:
            try:
                fp = Path(p) if Path(p).is_absolute() else b / p
                if fp.is_file() and fp.stat().st_size < 2_000_000:
                    return fp.read_text("utf-8", "ignore")
            except OSError:
                pass
        return None

    def real_exists(p):
        for b in bases:
            try:
                fp = Path(os.path.expandvars(os.path.expanduser(p)))
                fp = fp if fp.is_absolute() else b / fp
                if fp.is_file():
                    return "file"
                if fp.is_dir():
                    return "dir"
            except (OSError, ValueError):
                pass
        return None

    ctx = Ctx(cwd, reader or real_reader, exists or real_exists)
    decide_text(expand_vars(command, tool.lower() == "powershell"), tool.lower() == "powershell", ctx)
    return ctx.hits


PS_ASSIGN = re.compile(
    r"""\$(\w+)\s*=\s*(?:"([^"$`]*)"|'([^']*)'|join-path\s+(\$\w+|"[^"$`]*"|'[^']*')\s+(\$\w+|"[^"$`]*"|'[^']*'))""",
    re.I,
)
SH_ASSIGN = re.compile(r"""(?:^|[;&\n]\s*)(\w+)=(?:"([^"$`]*)"|'([^']*)'|([^\s;&|$`'"]+))""")


def expand_vars(command: str, ps: bool) -> str:
    """Replace simple shell variables that hold a literal path with that path (quoted), before deciding."""
    known = {}
    if ps:
        def part(t):
            if t.startswith("$"):
                return known.get(t[1:].lower())
            return t[1:-1]
        for m in PS_ASSIGN.finditer(command):
            name = m.group(1).lower()
            if m.group(2) is not None or m.group(3) is not None:
                known[name] = m.group(2) if m.group(2) is not None else m.group(3)
            else:
                a, b = part(m.group(4)), part(m.group(5))
                if a is not None and b is not None:
                    known[name] = a.rstrip("\\/") + "\\" + b.lstrip("\\/")
        if not known:
            return command
        rx = re.compile(r"\$(" + "|".join(re.escape(k) for k in known) + r")\b(?!\s*=)", re.I)
        return rx.sub(lambda m: '"' + known[m.group(1).lower()] + '"', command)
    for m in SH_ASSIGN.finditer(command):
        known[m.group(1)] = next(g for g in m.groups()[1:] if g is not None)
    if not known:
        return command
    names_pat = "|".join(re.escape(k) for k in known)
    rx = re.compile(r"\$\{(" + names_pat + r")\}|\$(" + names_pat + r")\b")
    return rx.sub(lambda m: '"' + known[m.group(1) or m.group(2)] + '"', command)


def reason_for(hits: list[dict]) -> str:
    parts = sorted({f"{h['kind']} '{h['verb']}' (segment {h['segment']})" for h in hits})
    return (
        "delete_guard: blocked " + "; ".join(parts)
        + ". Deletes and overwrites of existing files are blocked by the Delete Guard hook; "
          "write a new versioned copy (for example _R<n>) instead and leave deletion for the user."
    )


def log(entry: dict):
    try:
        log_path = get_log_path()
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")
    except OSError:
        pass


# ---------------------------------------------------------------- entry points

def hook_main(raw: str) -> tuple[int, str]:
    data = json.loads(raw)
    tool = data.get("tool_name", "")
    tool_input = data.get("tool_input") or {}
    # Protect Delete Guard's own toggle files from agent Write/Edit tampering
    if tool in ("Write", "Edit", "MultiEdit", "write_file", "edit_file"):
        tgt = str(tool_input.get("file_path") or tool_input.get("path") or tool_input.get("Path") or "").strip()
        if tgt:
            try:
                resolved_tgt = Path(tgt).expanduser().resolve()
                state_dir = get_state_dir().resolve()
                if resolved_tgt.name.lower() in ("deleteguard_mode.json", "deleteguard_mode_last_verified.json") and (
                    resolved_tgt.parent == state_dir or state_dir in resolved_tgt.parents
                ):
                    return 0, json.dumps({
                        "hookSpecificOutput": {
                            "hookEventName": "PreToolUse",
                            "permissionDecision": "deny",
                            "permissionDecisionReason": "delete_guard: blocked attempt to modify Delete Guard toggle state file. Only the user may pause Delete Guard.",
                        }
                    })
            except OSError:
                pass
        return 0, ""
    cmd = tool_input.get("command", "")
    if tool not in ("Bash", "PowerShell") or not cmd:
        return 0, ""
    mode, mode_src, mode_err = read_deleteguard_mode()
    if mode_err:
        log({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "kind": "toggle_config", "mode": mode,
             "source": mode_src, "detail": mode_err})
    if mode == "off":
        log({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "tool": tool, "decision": "pass",
             "guard": "off", "source": mode_src})
        return 0, ""
    t0 = time.perf_counter()
    hits = decide(tool, cmd, data.get("cwd") or os.getcwd())
    ms = round((time.perf_counter() - t0) * 1000, 2)
    log({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "tool": tool, "decision": "deny" if hits else "pass",
         "verbs": sorted({h["verb"] for h in hits}), "ms": ms})
    if not hits:
        return 0, ""
    return 0, json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason_for(hits),
        }
    })


def fixture_main(path: str, time_n: int = 0) -> dict:
    fx = json.loads(Path(path).read_text("utf-8"))
    files = fx.get("files", {})
    existing = fx.get("existing", {})

    def reader(p):
        return files.get(p.replace("\\", "/"))

    def exists(p):
        p = p.replace("\\", "/").rstrip("/")
        if p in files:
            return "file"
        return existing.get(p)

    rows, mism = [], []
    t_all = time.perf_counter()
    for v in fx["variants"]:
        t0 = time.perf_counter()
        hits = decide(v["tool"], v["command"], "/scratch", reader, exists)
        got = "deny" if hits else "allow"
        rows.append({
            "id": v["id"],
            "shape": v.get("shape", ""),
            "expect": v["expect"],
            "got": got,
            "verbs": sorted({h["verb"] for h in hits}),
            "ms": round((time.perf_counter() - t0) * 1000, 3),
        })
        if got != v["expect"]:
            mism.append(v["id"])
    out = {
        "fixture": str(path),
        "variants": len(rows),
        "expect_deny": sum(r["expect"] == "deny" for r in rows),
        "expect_allow": sum(r["expect"] == "allow" for r in rows),
        "got_deny": sum(r["got"] == "deny" for r in rows),
        "got_allow": sum(r["got"] == "allow" for r in rows),
        "matched": len(rows) - len(mism),
        "mismatches": mism,
        "decide_total_ms": round((time.perf_counter() - t_all) * 1000, 2),
        "rows": rows,
    }
    if time_n:
        v = fx["variants"][0]
        raw = json.dumps({"tool_name": v["tool"], "tool_input": {"command": v["command"]}, "cwd": str(Path.cwd())})
        ts = []
        for _ in range(time_n):
            t0 = time.perf_counter(); hook_main(raw); ts.append((time.perf_counter() - t0) * 1000)
        ts.sort()
        out["hook_main_ms"] = {"n": time_n, "median": round(ts[len(ts) // 2], 3), "max": round(ts[-1], 3)}
    return out


if __name__ == "__main__":
    if "--mode" in sys.argv:
        i = sys.argv.index("--mode")
        action = sys.argv[i + 1].lower() if i + 1 < len(sys.argv) else "status"
        if action in ("on", "off"):
            rec = write_deleteguard_mode(action)
            note = f" (auto-re-arms to ON after {DELETEGUARD_REARM_MIN} min)" if action == "off" else ""
            print(f"delete_guard mode set to {rec['mode'].upper()} at {rec['ts']}{note}")
            sys.exit(0)
        mode, src, err = read_deleteguard_mode()
        print(json.dumps({
            "mode": mode,
            "source": src,
            "error": err,
            "state_dir": str(get_state_dir()),
            "log_path": str(get_log_path()),
            "auto_rearm_minutes": DELETEGUARD_REARM_MIN,
        }, indent=2))
        sys.exit(0)
    if "--fixture" in sys.argv:
        i = sys.argv.index("--fixture")
        n = int(sys.argv[sys.argv.index("--time") + 1]) if "--time" in sys.argv else 0
        res = fixture_main(sys.argv[i + 1], n)
        print(json.dumps(res, indent=2))
        sys.exit(0 if not res["mismatches"] else 1)
    try:
        code, out = hook_main(sys.stdin.read())
        if out:
            print(out)
        sys.exit(code)
    except Exception as ex:  # fail closed: exit 2 blocks a PreToolUse call
        sys.stderr.write(f"delete_guard internal error ({type(ex).__name__}); blocking by design (fail closed)\n")
        sys.exit(2)
