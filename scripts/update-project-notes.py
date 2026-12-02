"""Refresh the Git history in the handoff documents without changing the editorial notes."""

import os
from pathlib import Path
import re
import subprocess
from datetime import datetime
from zoneinfo import ZoneInfo


ROOT = Path(__file__).resolve().parents[1]
START = "<!-- okta-git-log:start -->"
END = "<!-- okta-git-log:end -->"
JOURNAL_COMMIT = "Обновить журналы Okta-Desk"
MOSCOW = ZoneInfo("Europe/Moscow")
# A commit subject is plain text, including GitHub mentions, HTML and Markdown punctuation.
SUBJECT_ESCAPES = str.maketrans({char: f"&#{ord(char)};" for char in "&<>[]*_~`@#!|\\"})
RULE_FILES = (
    "agents.md", "AGENTS.md", ".codex", ".github/workflows",
    ".github/copilot-instructions.md", "scripts/update-project-notes.py",
)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf-8")


def repository():
    slug = os.environ.get("GITHUB_REPOSITORY")
    if not slug:
        origin = git("remote", "get-url", "origin").strip()
        slug = origin.removeprefix("https://github.com/").removeprefix("git@github.com:").removesuffix(".git")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]*/[a-zA-Z0-9_.-]+", slug):
        raise ValueError("Set GITHUB_REPOSITORY to the GitHub owner/repository")
    return slug


def entries(slug, limit, paths):
    # The reserved documentation commit is omitted so running twice yields the same files.
    log = git("log", "--date-order", "--invert-grep", "--grep=^" + JOURNAL_COMMIT + "$",
              "--max-count=" + str(limit), "--format=%H%x00%ct%x00%s", "HEAD", "--", *paths)
    rows = []
    lines = log.removesuffix("\n").split("\n") if log else []
    for line in lines:
        sha, timestamp, subject = line.split("\0", 2)
        day = datetime.fromtimestamp(int(timestamp), MOSCOW).strftime("%d.%m.%Y")
        rows.append(f"- {day} · <code>{subject.translate(SUBJECT_ESCAPES)}</code> [{sha[:8]}](https://github.com/{slug}/commit/{sha})")
    rows.extend(["", f"[Вся история на GitHub](https://github.com/{slug}/commits/main/)"])
    return "\n".join(rows)


def replace_log(document, body):
    if document.count(START) != 1 or document.count(END) != 1 or document.index(START) > document.index(END):
        raise ValueError("The handoff document needs one ordered pair of Git log markers")
    before, _, rest = document.partition(START)
    _, _, after = rest.partition(END)
    return before + START + "\n\n" + body + "\n\n" + END + after


def main():
    slug = repository()
    updates = {}
    for name, limit, paths in (("project.md", 20, ()), ("agents.md", 8, RULE_FILES)):
        path = ROOT / name
        current = path.read_text(encoding="utf-8")
        updated = replace_log(current, entries(slug, limit, paths))
        if updated != current:
            updates[path] = updated
    for path, updated in updates.items():
        path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()
