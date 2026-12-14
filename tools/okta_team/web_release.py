"""Fail-closed, resumable ordinary-web release through the existing GitHub gates."""

import base64
import fcntl
import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

from store import Blocked, Stopped

REPO = "afinon999-rgb/Okta-Desk"
ROOT = "repos/" + REPO
REPO_ID = 1480515662
SOURCE = Path(__file__).resolve().parents[2]
WORKFLOWS = (
    "verify-candidate.yml",
    "storage-platforms.yml",
    "ios-keyboard.yml",
    "prepare-release-files.yml",
    "publish-release.yml",
    "reg-ru-stage.yml",
    "reg-ru-public.yml",
)
PINNED = [".github/workflows/" + name for name in WORKFLOWS] + [
    ".github/workflows/project-notes.yml",
    ".github/workflows/handoff-history.yml",
    "scripts/prepare-release-files.py",
    "scripts/verify-release-candidate.py",
    "scripts/update-release-definitions.sh",
    "scripts/ios/run-keyboard-tests.sh",
]


def require(condition, message):
    if not condition:
        raise Blocked(message)


def gh(job, endpoint, payload=None, method="GET", raw=False, stopping=False):
    """Only a fixed GitHub API endpoint, bounded disk output and interruptible process."""
    require(endpoint.startswith(ROOT + "/") and "\n" not in endpoint, "Недопустимый API endpoint.")
    if not stopping:
        job.check()
    args = [
        "gh",
        "api",
        "--hostname",
        "github.com",
        "-H",
        "X-GitHub-Api-Version: 2022-11-28",
        "-H",
        "Accept: application/octet-stream" if raw else "Accept: application/vnd.github+json",
        "--method",
        method,
        endpoint,
    ]
    if payload is not None:
        args += ["--input", "-"]
    token = os.environ.get("OKTA_TEAM_GITHUB_TOKEN")
    require(bool(token), "Не задан отдельный OKTA_TEAM_GITHUB_TOKEN для адаптера выпуска.")
    environment = {
        key: value
        for key, value in os.environ.items()
        if key in ("PATH", "HOME", "GH_CONFIG_DIR", "SSL_CERT_FILE", "SSL_CERT_DIR")
    }
    environment.update(GH_TOKEN=token, GH_PROMPT_DISABLED="1", GH_PAGER="cat", GH_HOST="github.com")
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as input_file:
        if payload is not None:
            input_file.write(json.dumps(payload).encode())
            input_file.seek(0)
        process = subprocess.Popen(
            args,
            stdin=input_file,
            stdout=output,
            stderr=subprocess.DEVNULL,
            env=environment,
            start_new_session=True,
        )
        start = time.monotonic()
        try:
            while process.poll() is None:
                if not stopping:
                    job.check()
                require(
                    time.monotonic() - start < 90,
                    "GitHub API превысил время ожидания. Состояние этапа сохранено.",
                )
                require(output.tell() <= 20 * 1024**2, "Ответ GitHub превышает предел.")
                time.sleep(0.2)
            require(
                process.returncode == 0,
                "GitHub API отклонил запрос. Проверьте права и состояние сохранённого этапа.",
            )
            output.seek(0)
            data = output.read(20 * 1024**2 + 1)
            require(len(data) <= 20 * 1024**2, "Ответ GitHub превышает предел.")
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()
    if raw:
        return data
    if not data.strip():
        return None
    try:
        return json.loads(data)
    except ValueError:
        raise Blocked("GitHub API вернул некорректный JSON.") from None


def pages(job, endpoint, field=None):
    values = []
    for number in range(1, 101):
        data = gh(job, endpoint + ("&" if "?" in endpoint else "?") + f"per_page=100&page={number}")
        chunk = data[field] if field else data
        require(isinstance(chunk, list), "GitHub вернул неверный список.")
        values.extend(chunk)
        if len(chunk) < 100:
            return values
    raise Blocked("Список GitHub превышает предел. Нужна ручная сверка.")


def content(job, path, sha):
    blob = gh(job, ROOT + "/contents/" + quote(path, safe="/") + "?ref=" + sha)
    require(blob.get("encoding") == "base64", "GitHub не вернул содержимое файла.")
    return base64.b64decode(blob["content"])


def journal_text(data):
    text = data.decode("utf-8")
    return re.sub(r"<!-- okta-git-log:start -->.*?<!-- okta-git-log:end -->", "", text, flags=re.S)


def unchanged_tree(job, before, after):
    if before == after:
        return
    comparison = gh(job, ROOT + f"/compare/{before}...{after}")
    require(
        comparison.get("status") in ("ahead", "identical"),
        "Основная ветка разошлась. Требуется новая приёмка.",
    )
    files = comparison.get("files", [])
    require(
        len(files) < 300
        and all(
            item["filename"] in ("agents.md", "project.md") and item["status"] == "modified" for item in files
        ),
        "Дерево приложения изменилось. Требуется новая приёмка.",
    )
    for commit in comparison.get("commits", []):
        if (
            any(parent["sha"] == before for parent in commit.get("parents", []))
            and commit.get("sha") == after
            and len(commit.get("parents", [])) == 2
        ):
            continue
        if not files:
            continue
        require(
            commit.get("author", {}).get("login") == "github-actions[bot]"
            and commit["commit"]["message"] == "Обновить журналы Okta-Desk",
            "Изменения основной ветки требуют новой приёмки.",
        )
    for item in files:
        path = item["filename"]
        require(
            journal_text(content(job, path, before)) == journal_text(content(job, path, after)),
            "Изменились ручные записи журнала. Требуется новая приёмка.",
        )


def pin_policy(job, sha):
    for path in PINNED:
        require(
            content(job, path, sha) == (SOURCE / path).read_bytes(),
            "Правила выпуска изменились. Обновите адаптер после проверки " + path + ".",
        )


def persist(path, state):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w") as stream:
        os.chmod(temporary, 0o600)
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


class Release:
    def __init__(self, job, path, state):
        self.job, self.path, self.state = job, path, state

    def save(self):
        persist(self.path, self.state)

    def guard(self):
        self.job.check()
        self.job.require_approval(self.state["approved"])

    def main(self):
        return gh(self.job, ROOT + "/git/ref/heads/main")["object"]["sha"]

    def dispatch(self, key, workflow, ref, sha, inputs, publishing=False):
        entry = self.state.setdefault("runs", {}).get(key)
        if entry is None:
            self.guard()
            unchanged_tree(self.job, self.state["source"], self.main())
            # Persist the intent before the request. An ambiguous response is never retried.
            entry = {"workflow": workflow, "sha": sha, "publishing": publishing, "intent": True}
            self.state["runs"][key] = entry
            self.save()
            self.guard()
            response = gh(
                self.job,
                ROOT + "/actions/workflows/" + workflow + "/dispatches",
                {"ref": ref, "inputs": inputs, "return_run_details": True},
                "POST",
            )
            require(
                isinstance(response, dict) and type(response.get("workflow_run_id")) is int,
                "Dispatch не вернул точный run ID. Повторный запуск запрещён. Нужна ручная сверка.",
            )
            entry["id"] = response["workflow_run_id"]
            self.save()
        require("id" in entry, "Предыдущий dispatch имеет неопределённый результат. Нужна ручная сверка.")
        return self.wait(entry)

    def wait(self, entry):
        deadline = time.monotonic() + 80 * 60
        while time.monotonic() < deadline:
            self.guard()
            run = gh(self.job, ROOT + f"/actions/runs/{entry['id']}")
            require(
                run["id"] == entry["id"]
                and run["head_sha"] == entry["sha"]
                and run["path"] == ".github/workflows/" + entry["workflow"]
                and run["repository"]["id"] == REPO_ID
                and run["head_repository"]["id"] == REPO_ID,
                "Run ID относится к другой ревизии или workflow.",
            )
            require(
                run["event"] == ("push" if entry.get("tag") else "workflow_dispatch"),
                "Неверное событие workflow.",
            )
            require(run["head_branch"] == (entry.get("tag") or "main"), "Workflow запущен на другой ветке.")
            if "attempt" not in entry:
                entry["attempt"] = run["run_attempt"]
                self.save()
            require(
                run["run_attempt"] == entry["attempt"], "Попытка workflow изменилась. Нужна повторная сверка."
            )
            if run["status"] == "completed":
                require(
                    run["conclusion"] == "success",
                    "Workflow завершился без успешной проверки: " + entry["workflow"],
                )
                jobs = pages(
                    self.job, ROOT + f"/actions/runs/{entry['id']}/attempts/{entry['attempt']}/jobs", "jobs"
                )
                require(
                    jobs and all(job["conclusion"] == "success" for job in jobs),
                    "Не все задания workflow успешно пройдены.",
                )
                if entry["workflow"] == "storage-platforms.yml":
                    require(
                        {job["name"] for job in jobs}
                        == {"platforms (windows)", "platforms (mac)", "platforms (android)"},
                        "Не подтверждены все три платформы.",
                    )
                if entry["workflow"] == "ios-keyboard.yml":
                    require(
                        {job["name"] for job in jobs} == {"safari (iPhone)", "safari (iPad)"},
                        "Не подтверждены iPhone и iPad.",
                    )
                entry["complete"] = True
                self.save()
                return entry
            # Short sleeps preserve stop responsiveness without busy polling GitHub.
            for _ in range(50):
                self.guard()
                time.sleep(0.2)
        raise Blocked("Ожидание workflow истекло. Сохранён точный run ID для сверки.")

    def cancel_checks(self):
        for entry in self.state.get("runs", {}).values():
            if "id" in entry and not entry.get("publishing") and not entry.get("complete"):
                try:
                    run = gh(self.job, ROOT + f"/actions/runs/{entry['id']}", stopping=True)
                    if (
                        run["status"] == "completed"
                        or run["path"] != ".github/workflows/" + entry["workflow"]
                        or run["head_sha"] != entry["sha"]
                    ):
                        continue
                    gh(self.job, ROOT + f"/actions/runs/{entry['id']}/cancel", {}, "POST", stopping=True)
                except Blocked:
                    pass


def release(job, pr_number, approved_sha, base_sha):
    require(
        type(pr_number) is int
        and pr_number > 0
        and all(re.fullmatch("[0-9a-f]{40}", value or "") for value in (approved_sha, base_sha)),
        "Неверный номер PR или SHA.",
    )
    job.check()
    job.require_approval(approved_sha)
    directory = Path(job.store.path).parent / "web-releases"
    directory.mkdir(mode=0o700, exist_ok=True)
    # Serialize every release, including calls from other task threads/processes.
    with (directory / "release.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked("Другой выпуск уже выполняется.") from None
        path = directory / f"pr-{pr_number}.json"
        if path.exists():
            state = json.loads(path.read_text())
            require(
                state["approved"] == approved_sha and state["base"] == base_sha,
                "Этот PR уже закреплён за другой приёмкой.",
            )
        else:
            state = {"approved": approved_sha, "base": base_sha, "pr": pr_number}
        flow = Release(job, path, state)
        try:
            return execute(flow)
        except Stopped:
            flow.cancel_checks()
            raise


def wait_for_ci(flow, pr):
    """Allow delayed check creation and GitHub's asynchronous mergeability calculation."""
    deadline = time.monotonic() + 20 * 60
    state, job = flow.state, flow.job
    while time.monotonic() < deadline:
        flow.guard()
        require(
            pr["head"]["sha"] == state["approved"] and pr["state"] == "open",
            "PR изменился во время ожидания. Требуется новая приёмка.",
        )
        shas = [state["approved"]]
        merge_sha = pr.get("merge_commit_sha")
        if merge_sha and merge_sha != state["approved"]:
            merge = gh(job, ROOT + "/git/commits/" + merge_sha)
            # pull_request workflows may report the tested merge SHA. Only accept
            # the exact synthetic merge whose parents are this PR head and base.
            if {parent["sha"] for parent in merge["parents"]} == {state["approved"], pr["base"]["sha"]}:
                shas.append(merge_sha)
        checks, handoff = [], []
        for sha in shas:
            checks.extend(pages(job, ROOT + f"/commits/{sha}/check-runs", "check_runs"))
            handoff.extend(
                pages(
                    job,
                    ROOT + f"/actions/workflows/project-notes.yml/runs?head_sha={sha}&event=pull_request",
                    "workflow_runs",
                )
            )
        require(
            not any(
                check["status"] == "completed"
                and check["conclusion"]
                in ("failure", "cancelled", "timed_out", "action_required", "startup_failure")
                for check in checks
            ),
            "CI завершился ошибкой. Требуется исправление и новая приёмка.",
        )
        green = bool(checks) and all(
            check["status"] == "completed" and check["conclusion"] in ("success", "neutral", "skipped")
            for check in checks
        )
        handed = any(
            run["head_sha"] in shas
            and run.get("event") == "pull_request"
            and run.get("path") == ".github/workflows/project-notes.yml"
            and run["repository"]["id"] == REPO_ID
            and run["status"] == "completed"
            and run["conclusion"] == "success"
            and run["name"] == "Project handoff"
            and any(item["number"] == state["pr"] for item in run.get("pull_requests", []))
            for run in handoff
        )
        require(pr.get("mergeable") is not False, "GitHub обнаружил конфликт слияния.")
        if green and handed and pr.get("mergeable_state") == "clean":
            return pr
        for _ in range(75):
            flow.guard()
            time.sleep(0.2)
        pr = gh(job, ROOT + f"/pulls/{state['pr']}")
    raise Blocked(
        "За 20 минут CI, Project handoff или разрешение слияния не подтверждены. Этап не выполнялся."
    )


def after_handoff(flow):
    """Wait for the automatic journal commit, before choosing a build SHA."""
    merge = flow.state["merged"]
    endpoint = ROOT + f"/actions/workflows/handoff-history.yml/runs?event=push&head_sha={merge}"
    for _ in range(60):
        flow.guard()
        runs = pages(flow.job, endpoint, "workflow_runs")
        for item in runs:
            if (
                item["head_sha"] == merge
                and item["head_branch"] == "main"
                and item["repository"]["id"] == REPO_ID
                and item["status"] == "completed"
            ):
                require(item["conclusion"] == "success", "Не прошло обновление журналов после слияния.")
                source = flow.main()
                unchanged_tree(flow.job, merge, source)
                return source
        for _ in range(25):
            flow.guard()
            time.sleep(0.2)
    raise Blocked("GitHub не подтвердил обновление журналов. Нужна повторная сверка main.")


def execute(flow):
    job, state = flow.job, flow.state
    flow.guard()
    require(gh(job, ROOT)["id"] == REPO_ID, "Неверный основной репозиторий.")
    pr = gh(job, ROOT + f"/pulls/{state['pr']}")
    require(
        pr["head"]["sha"] == state["approved"]
        and pr["base"]["ref"] == "main"
        and pr["base"]["repo"]["id"] == REPO_ID,
        "Голова или база PR изменилась. Требуется новая приёмка.",
    )
    files = pages(job, ROOT + f"/pulls/{state['pr']}/files")
    require(
        not any(
            item["filename"].startswith(("android/", "ios/", ".github/", "deploy/", "migrations/", "tools/"))
            or item.get("previous_filename", "").startswith(
                ("android/", "ios/", ".github/", "deploy/", "migrations/", "tools/")
            )
            for item in files
        ),
        "PR затрагивает нативный код или инфраструктуру. Нужен отдельный выпуск.",
    )
    if "merged" not in state:
        pr = wait_for_ci(flow, pr)
        require(
            pr["state"] == "open" and not pr["draft"], "PR закрыт, уже объединён или остаётся черновиком."
        )
        unchanged_tree(job, state["base"], flow.main())
        pin_policy(job, state["approved"])
        require(pr["mergeable_state"] == "clean", "GitHub пока не разрешает обычное слияние PR.")
        flow.guard()
        require(not state.get("merge_intent"), "Результат предыдущего merge неизвестен. Нужна ручная сверка.")
        state["merge_intent"] = True
        flow.save()
        flow.guard()
        merged = gh(
            job,
            ROOT + f"/pulls/{state['pr']}/merge",
            {"sha": state["approved"], "merge_method": "merge"},
            "PUT",
        )
        require(merged.get("merged") is True, "GitHub отклонил слияние с точным SHA.")
        state["merged"] = merged["sha"]
        flow.save()
    unchanged_tree(job, state["approved"], state["merged"])
    if "source" not in state:
        state["source"] = after_handoff(flow)
        flow.save()
    unchanged_tree(job, state["source"], flow.main())
    pin_policy(job, state["source"])
    if state.get("done"):
        return state["result"]
    if "version" not in state:
        refs = gh(job, ROOT + "/git/matching-refs/tags/web-v") + gh(
            job, ROOT + "/git/matching-refs/heads/release-candidates/web-v"
        )
        numbers = [
            int(match.group(1)) for ref in refs if (match := re.search(r"/web-v([1-9][0-9]*)$", ref["ref"]))
        ]
        state["version"] = max(numbers, default=0) + 1
        require(state["version"] < 10**9, "Номер выпуска превышает штатный порог.")
        flow.save()
    version, source = str(state["version"]), state["source"]
    tag = "web-v" + version
    candidate = flow.dispatch("candidate", "verify-candidate.yml", "main", source, {"version": version})
    artifacts = pages(job, ROOT + f"/actions/runs/{candidate['id']}/artifacts", "artifacts")
    matching = [
        item
        for item in artifacts
        if item["name"] == f"okta-desk-web{version}-{source}-{candidate['attempt']}"
    ]
    require(len(matching) == 1, "Нет единственного точного артефакта выпуска.")
    artifact = matching[0]
    require(
        not artifact["expired"]
        and 0 < artifact["size_in_bytes"] <= 16777216
        and artifact["workflow_run"]["id"] == candidate["id"]
        and artifact["workflow_run"]["head_sha"] == source
        and re.fullmatch("sha256:[0-9a-f]{64}", artifact.get("digest", "")),
        "Артефакт не соответствует проверенному запуску.",
    )
    archive = gh(job, ROOT + f"/actions/artifacts/{artifact['id']}/zip", raw=True)
    require(
        "sha256:" + hashlib.sha256(archive).hexdigest() == artifact["digest"], "SHA-256 артефакта не совпал."
    )
    # The pinned preparation workflow checks archive names, expansion limits, APK,
    # quarantine, source SHA, descriptor and exact ordered checksums again.
    flow.dispatch(
        "platforms",
        "storage-platforms.yml",
        "main",
        source,
        {"run_id": str(candidate["id"]), "platform": "all"},
    )
    flow.dispatch("safari", "ios-keyboard.yml", "main", source, {"runner": "macos-15", "device": "both"})
    flow.dispatch(
        "prepare",
        "prepare-release-files.yml",
        "main",
        source,
        {
            "version": version,
            "run_id": str(candidate["id"]),
            "attempt": str(candidate["attempt"]),
            "head_sha": source,
        },
    )
    commit = gh(job, ROOT + "/git/ref/heads/release-candidates/" + tag)["object"]["sha"]
    prepared = gh(job, ROOT + "/git/commits/" + commit)
    require(
        [parent["sha"] for parent in prepared["parents"]] == [source],
        "Родитель release-candidate отличается от проверенного SHA.",
    )
    comparison = gh(job, ROOT + f"/compare/{source}...{commit}")
    expected = {
        "distribution/RELEASE.md",
        "distribution/SHA256SUMS.txt",
        f"distribution/Okta-Desk-REG-RU-web{version}.tar.gz",
    }
    require(
        {item["filename"] for item in comparison["files"]} == expected
        and all(item["status"] == "added" for item in comparison["files"]),
        "Release-candidate содержит посторонние изменения.",
    )
    sums = content(job, "distribution/SHA256SUMS.txt", commit)
    notes = content(job, "distribution/RELEASE.md", commit)
    require(
        source.encode() in notes and f"/actions/runs/{candidate['id']}".encode() in notes,
        "Отчёт выпуска относится к другой проверке.",
    )
    require(
        len(sums.splitlines()) == 2
        and all(re.fullmatch(rb"[0-9a-f]{64}  [A-Za-z0-9_.-]+", line) for line in sums.splitlines()),
        "Некорректный файл контрольных сумм.",
    )
    if not state.get("tag_created"):
        require(
            not state.get("tag_intent"), "Создание тега имеет неопределённый результат. Нужна ручная сверка."
        )
        flow.guard()
        unchanged_tree(job, source, flow.main())
        state["tag_intent"] = commit
        flow.save()
        flow.guard()
        result = gh(job, ROOT + "/git/refs", {"ref": "refs/tags/" + tag, "sha": commit}, "POST")
        require(result["object"]["sha"] == commit, "GitHub создал другой тег.")
        state["tag_created"] = True
        flow.save()
    require(gh(job, ROOT + "/git/ref/tags/" + tag)["object"]["sha"] == commit, "Тег выпуска изменён.")
    if "publish" not in state.get("runs", {}):
        # A unique new tag is the correlation key for this push-triggered workflow.
        for _ in range(60):
            flow.guard()
            runs = pages(
                job,
                ROOT + f"/actions/workflows/publish-release.yml/runs?head_sha={commit}&event=push",
                "workflow_runs",
            )
            exact = [
                run
                for run in runs
                if run["head_branch"] == tag
                and run["head_sha"] == commit
                and run["path"] == ".github/workflows/publish-release.yml"
                and run["event"] == "push"
            ]
            require(len(exact) <= 1, "Несколько publish-запусков на одном теге. Нужна ручная сверка.")
            if exact:
                state.setdefault("runs", {})["publish"] = {
                    "id": exact[0]["id"],
                    "workflow": "publish-release.yml",
                    "sha": commit,
                    "publishing": True,
                    "tag": tag,
                }
                flow.save()
                break
            time.sleep(1)
        require(
            "publish" in state.get("runs", {}),
            "Для созданного тега не найден точный publish-run. Проверьте тип токена GitHub.",
        )
    flow.wait(state["runs"]["publish"])
    published = gh(job, ROOT + "/releases/tags/" + tag)
    require(
        not published["draft"] and not published["prerelease"] and published["tag_name"] == tag,
        "GitHub Release не опубликован как обычный выпуск.",
    )
    expected_assets = {}
    for line in sums.decode().splitlines():
        digest, name = line.split("  ")
        expected_assets[name] = digest
    expected_assets["SHA256SUMS.txt"] = hashlib.sha256(sums).hexdigest()
    require(
        {asset["name"] for asset in published["assets"]} == set(expected_assets),
        "Неверный комплект файлов GitHub Release.",
    )
    for asset in published["assets"]:
        downloaded = gh(job, ROOT + f"/releases/assets/{asset['id']}", raw=True)
        require(
            hashlib.sha256(downloaded).hexdigest() == expected_assets[asset["name"]],
            "Опубликованные байты отличаются от проверенного комплекта.",
        )
    # The transfer and activation steps verify pinned VPS keys, bundle digest,
    # returned OKTA_DESK_PUBLISHED, live browser descriptor, APK and guest denial.
    flow.dispatch(
        "transfer",
        "reg-ru-stage.yml",
        "main",
        source,
        {"release": tag, "publish": "false", "check_only": "false"},
        publishing=True,
    )
    flow.dispatch(
        "activate",
        "reg-ru-stage.yml",
        "main",
        source,
        {"release": tag, "publish": "true", "check_only": "false"},
        publishing=True,
    )
    flow.dispatch("https", "reg-ru-public.yml", "main", source, {"check_https": "true"}, publishing=True)
    state["result"] = (
        f"{tag} опубликован и проверен по HTTPS. Commit {commit}. Проверка {candidate['id']}, попытка {candidate['attempt']}."
    )
    state["done"] = True
    flow.save()
    return state["result"]
