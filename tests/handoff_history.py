import html
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


GENERATOR = Path(__file__).resolve().parents[1] / "scripts/update-project-notes.py"
TEMPLATE = "Заметки владельца\n<!-- okta-git-log:start -->\n<!-- okta-git-log:end -->\nКонец заметок\n"


class HandoffHistoryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "scripts").mkdir()
        shutil.copyfile(GENERATOR, self.root / "scripts/update-project-notes.py")
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        for name in ("agents.md", "project.md"):
            (self.root / name).write_text(TEMPLATE, encoding="utf-8")
        self.commit("Правила")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def commit(self, title):
        self.git("add", ".")
        self.git("commit", "-qm", title)
        return self.git("rev-parse", "HEAD")

    def generate(self, check=True):
        return subprocess.run([sys.executable, "scripts/update-project-notes.py"], cwd=self.root,
                              env={**os.environ, "GITHUB_REPOSITORY": "team/example"}, check=check,
                              capture_output=True, text=True)

    def test_refresh_tracks_relevant_commits_and_is_stable_after_a_bot_commit(self):
        rules = self.git("rev-parse", "HEAD")
        subject = "Задачи @team [текст](url) <code>"
        (self.root / "task.txt").write_text("1", encoding="utf-8")
        app = self.commit(subject)
        self.generate()
        project = (self.root / "project.md").read_text(encoding="utf-8")
        agents = (self.root / "agents.md").read_text(encoding="utf-8")
        self.assertIn(rules, agents)
        self.assertNotIn(app, agents)
        self.assertIn(f"https://github.com/team/example/commit/{app}", project)
        self.assertIn(subject, html.unescape(project))
        self.assertNotIn(subject, project)
        for value in (agents, project):
            self.assertTrue(value.startswith("Заметки владельца\n"))
            self.assertTrue(value.endswith("Конец заметок\n"))
        self.commit("Обновить журналы Okta-Desk")
        self.generate()
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_invalid_markers_do_not_partially_update_either_document(self):
        (self.root / "agents.md").write_text("Заметки без разделителя", encoding="utf-8")
        self.assertNotEqual(self.generate(check=False).returncode, 0)
        self.assertEqual((self.root / "project.md").read_text(encoding="utf-8"), TEMPLATE)


if __name__ == "__main__":
    unittest.main()
