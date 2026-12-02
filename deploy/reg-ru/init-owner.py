"""Initialize a new Okta-Desk instance from a terminal without putting a password in argv, env or history."""
import getpass
import os
from pathlib import Path
import subprocess
import sys

if __name__ == "__main__":
    if len(sys.argv) != 2 or not sys.stdin.isatty():
        sys.exit("В терминале укажите путь к новому каталогу приложения.")
    email = os.environ.get("TEAM_OWNER_EMAIL") or input("Почта владельца Okta-Desk: ").strip()
    password = getpass.getpass("Пароль владельца Okta-Desk: ")
    if getpass.getpass("Повторите пароль: ") != password:
        sys.exit("Пароли различаются.")
    entry = Path(__file__).resolve().parents[2] / "dist" / "reg-ru" / "fresh.mjs"
    sys.exit(subprocess.run(["node", str(entry), sys.argv[1]], input=password, text=True,
                            env={**os.environ, "TEAM_OWNER_EMAIL": email}).returncode)
