"""Install the controller alongside the existing REG.RU systemd service."""

import argparse
import base64
import getpass
import hashlib
import http.client
import json
import os
import platform
import pwd
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PREFIX = Path("/opt/okta-team")
CONFIG = Path("/etc/okta-team")
DATA = Path("/var/lib/okta-team")
RUNTIME = Path("/run/okta-team")
UNITS = Path("/etc/systemd/system")
NAME = "okta-team"
IMAGE = "localhost/okta-team-checks:1"
CLI_VERSION = "0.177.4"
# SHA-512 from the two platform packages of @openai/codex on npm.
PACKAGES = {
    "x86_64": (
        "x64",
        "DRvCCqRt4krDATyxcEYVHHniCshGkSlDOAyZXp0APe1y9F3ZFlDnNKZSnGVtQVUPhjR/h5t4GeT8jCp/kUnfFw==",
    ),
    "aarch64": (
        "arm64",
        "vjnkpPe0ZsQRgJSin3gjQ7pxkwXwjNKl6JCVna1aATurelz76ezktRGvjhkZY+T8GK/bGsjFiBgVAtOXt1nM1Q==",
    ),
}


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def command(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def output(*args):
    return subprocess.check_output(args, text=True, cwd=ROOT).strip()


def write(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        os.fchmod(handle.fileno(), mode)
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(handle.name, path)


def as_team(*args, **options):
    path = f"{PREFIX}/cli/bin:{PREFIX}/cli/codex-path:/usr/local/bin:/usr/bin:/bin"
    return subprocess.run(
        ["runuser", "-u", NAME, "--", "env", "PATH=" + path, "XDG_RUNTIME_DIR=" + str(RUNTIME), *args],
        **options,
    )


def install_cli():
    machine = platform.machine()
    arch, expected = PACKAGES[machine]
    cli = PREFIX / "cli"
    if (cli / "bin/codex").is_file() and output(cli / "bin/codex", "--version") == "codex-cli " + CLI_VERSION:
        return
    url = f"https://registry.npmjs.org/@openai/codex/-/codex-{CLI_VERSION}-linux-{arch}.tgz"
    with tempfile.TemporaryFile() as archive:
        digest = hashlib.sha512()
        with urllib.request.urlopen(url, timeout=60) as response:
            while chunk := response.read(1024 * 1024):
                require(archive.tell() < 250 * 1024**2, "Слишком большой пакет CLI.")
                digest.update(chunk)
                archive.write(chunk)
        require(digest.digest() == base64.b64decode(expected), "Не совпала подпись целостности npm.")
        archive.seek(0)
        with tarfile.open(fileobj=archive, mode="r:gz") as package:
            for name in ("bin/codex", "bin/codex-code-mode-host", "codex-path/rg", "codex-resources/bwrap"):
                entry = package.getmember(f"package/vendor/{machine}-unknown-linux-musl/{name}")
                require(entry.isfile(), "Недопустимый файл CLI.")
                destination = cli / name
                destination.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                with (
                    package.extractfile(entry) as source,
                    tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as target,
                ):
                    shutil.copyfileobj(source, target)
                    os.fchmod(target.fileno(), 0o755)
                os.replace(target.name, destination)
        require(
            output(cli / "bin/codex", "--version") == "codex-cli " + CLI_VERSION, "Версия CLI отличается."
        )


def prepare_user():
    try:
        user = pwd.getpwnam(NAME)
    except KeyError:
        command(
            "useradd",
            "--user-group",
            "--create-home",
            "--home-dir",
            str(DATA),
            "--shell",
            "/usr/sbin/nologin",
            NAME,
        )
        user = pwd.getpwnam(NAME)
    require(
        user.pw_dir == str(DATA)
        and user.pw_uid > 0
        and not DATA.is_symlink()
        and DATA.stat().st_uid == user.pw_uid,
        "Конфликт пользователя okta-team.",
    )
    require(
        not any(user.pw_uid == pwd.getpwnam(name).pw_uid for name in ("root", "okta-desk")),
        "Требуется отдельный пользователь службы.",
    )
    for path in ("/etc/subuid", "/etc/subgid"):
        require(
            any(
                row.startswith(NAME + ":") and int(row.split(":")[2]) >= 65536
                for row in Path(path).read_text().splitlines()
            ),
            "Для rootless Podman нужен диапазон subuid и subgid пользователя okta-team.",
        )
    DATA.chmod(0o700)
    require(not RUNTIME.is_symlink(), "Недопустимый каталог процесса.")
    RUNTIME.mkdir(mode=0o700, exist_ok=True)
    os.chown(RUNTIME, user.pw_uid, user.pw_gid)


def prepare(sha):
    missing = [
        package
        for binary, package in (
            ("gh", "gh"),
            ("podman", "podman"),
            ("newuidmap", "uidmap"),
            ("slirp4netns", "slirp4netns"),
            ("fuse-overlayfs", "fuse-overlayfs"),
        )
        if not shutil.which(binary)
    ]
    if missing:
        require(shutil.which("apt-get"), "Установите пакеты " + ", ".join(missing))
        command("apt-get", "update")
        command("apt-get", "install", "--no-install-recommends", "--no-remove", "-y", *missing)
    prepare_user()
    install_cli()
    release = PREFIX / sha
    if not release.exists():
        with tempfile.TemporaryDirectory(dir=PREFIX) as temporary:
            staging = Path(temporary)
            with tempfile.TemporaryFile() as archive:
                command("git", "archive", sha, cwd=ROOT, stdout=archive)
                archive.seek(0)
                command("tar", "--no-same-owner", "-x", "-C", staging, stdin=archive)
            staging.chmod(0o755)
            staging.rename(release)
    os.chdir(release)
    as_team("python3", "-B", "-m", "unittest", "discover", "-s", "tools/okta_team", check=True)
    as_team(
        "podman",
        "build",
        "--pull=missing",
        "--tag",
        IMAGE,
        "--file",
        "tools/okta_team/Containerfile",
        ".",
        check=True,
    )
    with tempfile.TemporaryDirectory(dir=PREFIX) as tmp:
        folder = Path(tmp)
        folder.chmod(0o755)
        archive = folder / "candidate.tar"
        command("git", "archive", sha, "--output=" + str(archive), cwd=ROOT)
        archive.chmod(0o644)
        as_team(
            "podman",
            "run",
            "--rm",
            "--network=none",
            "--cgroups=disabled",
            "--read-only",
            "--pull=never",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--tmpfs",
            "/tmp:rw,size=512m",
            "-v",
            str(archive) + ":/candidate.tar:ro",
            IMAGE,
            check=True,
        )
    return release


def ready(control):
    settings = dict(line.split("=", 1) for line in control.read_text().splitlines() if "=" in line)
    conn = http.client.HTTPConnection("127.0.0.1", 8765, timeout=2)
    try:
        conn.request("GET", "/control", headers={"Authorization": "Bearer " + settings["OKTA_TEAM_TOKEN"]})
        response = conn.getresponse()
        return response.status == 200 and json.loads(response.read(1024**2)).get("enabled") is True
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def github_access():
    print("GitHub потребуется для отправки изменений и выпуска сайта.")
    print(
        "Нажмите Enter для входа через браузер. Можно ввести токен только для Okta-Desk или минус для пропуска."
    )
    value = getpass.getpass("GitHub: ").strip()
    if value == "-":
        return ""
    if not value:
        # Use the normal GitHub device flow without altering the administrator's gh account.
        with tempfile.TemporaryDirectory() as profile:
            login_env = {"PATH": os.environ["PATH"], "GH_CONFIG_DIR": profile, "GH_HOST": "github.com"}
            command(
                "gh",
                "auth",
                "login",
                "--hostname",
                "github.com",
                "--git-protocol",
                "https",
                "--web",
                env=login_env,
            )
            value = subprocess.check_output(
                ["gh", "auth", "token", "--hostname", "github.com"], env=login_env, text=True
            ).strip()
    require(re.fullmatch(r"[a-zA-Z0-9_]{20,300}", value), "Проверьте доступ GitHub.")
    access = subprocess.run(
        [
            "gh",
            "api",
            "repos/afinon999-rgb/Okta-Desk",
            "--jq",
            ".id == 1480515662 and .permissions.push == true",
        ],
        env={"GH_TOKEN": value, "PATH": os.environ["PATH"], "GH_PROMPT_DISABLED": "1"},
        capture_output=True,
        text=True,
    )
    require(
        access.returncode == 0 and access.stdout.strip() == "true", "GitHub не подтвердил доступ к проекту."
    )
    return value


def record_contract(release):
    # Pin only checksums of the application runtime. Never copy the production database or settings.
    contract = Path("/srv/okta-desk-publish/contract.json")
    if not contract.is_file():
        return
    files = json.loads(contract.read_text())
    paths = {name: value for name, value in files.items() if name.startswith("drizzle/")}
    if paths and all(re.fullmatch("[a-f0-9]{64}", value) for value in paths.values()):
        write(release / "schema-checksums.json", json.dumps(paths, sort_keys=True).encode(), 0o644)


def connect(release):
    os.chdir(release)
    require(sys.stdin.isatty(), "Для подключения нужен личный интерактивный терминал.")
    if as_team("codex", "login", "status", capture_output=True).returncode:
        as_team("codex", "login", "--device-auth", check=True)
    as_team("python3", "-B", "tools/okta_team/team.py", "doctor", check=True)
    private = CONFIG / "private.env"
    if not private.exists():
        token = github_access()
        settings = []
        if token:
            settings.extend(("OKTA_TEAM_GITHUB_TOKEN=" + token, "OKTA_TEAM_AUTO_WEB=1"))
        bot = getpass.getpass("Токен отдельного Telegram-бота (Enter для пропуска): ").strip()
        if bot:
            owner = input("Ваш числовой Telegram ID: ").strip()
            require(
                re.fullmatch(r"\d+:[A-Za-z0-9_-]{20,128}", bot) and re.fullmatch(r"[1-9]\d{0,15}", owner),
                "Проверьте параметры Telegram.",
            )
            settings.extend(("OKTA_TELEGRAM_BOT_TOKEN=" + bot, "OKTA_TELEGRAM_OWNER_ID=" + owner))
        write(private, ("\n".join(settings) + "\n").encode())
    record_contract(release)
    control = CONFIG / "control.env"
    if not control.exists():
        write(
            control,
            (
                "OKTA_TEAM_URL=http://127.0.0.1:8765/control\nOKTA_TEAM_TOKEN="
                + secrets.token_urlsafe(40)
                + "\n"
            ).encode(),
        )
    current = PREFIX / "current"
    require(
        not current.exists() or current.resolve() == release,
        "Установлена другая версия. Завершите активные задания перед обновлением службы.",
    )
    if not current.exists():
        current.symlink_to(release)
    unit = UNITS / "okta-team.service"
    write(unit, (release / "tools/okta_team/okta-team.service").read_bytes(), 0o644)
    command("systemctl", "daemon-reload")
    command("systemctl", "enable", "--now", "okta-team.service")
    for _ in range(25):
        if subprocess.run(
            ["systemctl", "is-active", "--quiet", "okta-team.service"]
        ).returncode == 0 and ready(control):
            break
        time.sleep(0.5)
    else:
        raise SystemExit("Служба не ответила. Проверьте systemctl status okta-team.")
    drop = UNITS / "okta-desk.service.d"
    drop.mkdir(mode=0o755, exist_ok=True)
    write(drop / "50-okta-team.conf", b"[Service]\nEnvironmentFile=-/etc/okta-team/control.env\n", 0o644)
    command("systemctl", "daemon-reload")
    print(
        "Контроллер отвечает на loopback. Панель появится при запуске проверенного веб-выпуска с этим модулем."
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--connect", action="store_true")
    args = parser.parse_args()
    require(
        os.getuid() == 0 and sys.version_info >= (3, 11) and platform.machine() in PACKAGES,
        "Нужны root, Linux x86_64 или aarch64 и Python 3.11+.",
    )
    require(
        re.fullmatch(r"[a-f0-9]{40}", args.commit)
        and output("git", "rev-parse", "HEAD") == args.commit
        and not output("git", "status", "--porcelain", "--untracked-files=no"),
        "Сверьте чистое дерево и SHA.",
    )
    require(
        output("systemctl", "show", "-p", "User", "--value", "okta-desk.service") == "okta-desk",
        "Нет ожидаемой службы Okta-Desk. Проверьте выбранный VPS.",
    )
    require(
        not (PREFIX / "current").exists() or (PREFIX / "current").resolve() == PREFIX / args.commit,
        "Для обновления действующей службы требуется отдельное окно обслуживания.",
    )
    for path, mode in ((PREFIX, 0o755), (CONFIG, 0o700)):
        path.mkdir(mode=mode, exist_ok=True)
        require(
            stat.S_ISDIR(path.lstat().st_mode)
            and path.stat().st_uid == 0
            and not path.stat().st_mode & 0o022,
            "Проверьте владельца и права системного каталога.",
        )
        path.chmod(mode)
    if args.connect:
        release = PREFIX / args.commit
        require(
            release.is_dir() and (PREFIX / "checked" / args.commit).exists(), "Сначала завершите подготовку."
        )
        connect(release)
    else:
        prepare(args.commit)
        (PREFIX / "checked").mkdir(mode=0o700, exist_ok=True)
        write(PREFIX / "checked" / args.commit, b"ok\n")
        print("Стенд проверен. Следующий шаг — запуск с --connect в личной консоли.")


if __name__ == "__main__":
    main()
