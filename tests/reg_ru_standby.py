"""Non-privileged tests. Never call systemd or change a host or network."""
import hashlib
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, call, Mock
from xml.etree import ElementTree

root = Path(__file__).resolve().parents[1]
folder = root / "deploy/reg-ru/ha"
loader = SourceFileLoader("desk_resource", str(folder / "okta-desk"))
agent = module_from_spec(spec_from_loader(loader.name, loader))
loader.exec_module(agent)


def status():
    return [dict(name="okta-desk", role="Primary", suspended=False,
                 devices=[dict(minor=12, quorum=True, **{"disk-state": "UpToDate"})],
                 connections=[{"peer-node-id": 1, "peer-role": "Secondary", "connection-state": "Connected"},
                              {"peer-node-id": 2, "peer-role": "Unknown", "connection-state": "Connecting"}],
                 **{"force-io-failures": False})]


class Admission(unittest.TestCase):
    def test_device(self):
        self.assertEqual(agent.primary_device(status()), Path("/dev/drbd12"))
        for path, key, value in [
            ([], "role", "Secondary"), ([], "name", "other"), ([], "suspended", True),
            ([], "force-io-failures", True), (["devices", 0], "disk-state", "Inconsistent"),
            (["devices", 0], "quorum", False), (["devices", 0], "quorum", "true"),
            (["devices", 0], "minor", -1), (["connections", 1], "peer-role", "Primary"),
            ([], "devices", []), ([], "connections", []),
            (["connections", 0], "connection-state", "Connecting"),
            (["connections", 0], "peer-node-id", 2),
        ]:
            with self.subTest(key=key):
                rows = status()
                item = rows[0]
                for part in path:
                    item = item[part]
                item[key] = value
                with self.assertRaises(agent.Refused):
                    agent.primary_device(rows)

    def test_wrong_device(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(agent.Refused):
                agent.verify_mount(Path(tmp))

    def test_manifest(self):
        bridge = folder.parent / "continuity/bridge.mjs"
        self.assertEqual(hashlib.sha256(bridge.read_bytes()).hexdigest(),
                         agent.FILES["restore167/bridge.mjs"])
        with tempfile.TemporaryDirectory() as tmp, patch.object(agent, "ROOT", Path(tmp)):
            first = Path(tmp) / next(iter(agent.FILES))
            first.parent.mkdir(parents=True)
            first.write_bytes(b"other")
            with self.assertRaises(agent.Refused):
                agent.verify_release()

    def test_no_automatic_boot(self):
        unit = (folder / agent.UNIT).read_text()
        self.assertIn("ConditionPathIsMountPoint=/var/lib/okta-desk", unit)
        self.assertIn("Restart=no", unit)
        self.assertNotIn("WantedBy=", unit)
        self.assertNotIn("StateDirectory=", unit)
        self.assertIn("okta-desk guard", unit)
        self.assertIn("okta-desk exec", unit)
        actions = ElementTree.fromstring(agent.META).findall("./actions/action")
        self.assertEqual({a.get("name") for a in actions},
                         {"start", "stop", "monitor", "meta-data", "validate-all"})

    def test_no_remote_or_write_during_probe(self):
        client = Mock()
        response = client.getresponse.return_value
        response.read.return_value = b"ok"
        response.status = 401
        self.assertEqual(agent.probe(client, "/api/state", 401), b"ok")
        self.assertEqual(client.request.call_args.args, ("GET", "/api/state"))
        client.close.assert_called_once()
        response.status = 200
        with self.assertRaises(agent.Refused):
            agent.probe(client, "/api/state", 401)

    def test_decline_stale_or_public(self):
        with patch.object(agent, "probe", return_value=b'{"build":"old"}'):
            with self.assertRaises(agent.Refused):
                agent.health()
        with patch.object(agent, "probe", return_value=b'{"build":"' + agent.BUILD.encode() + b'"}'):
            with self.assertRaises(agent.Refused):
                agent.health()


class Transitions(unittest.TestCase):
    def setUp(self):
        for name in ("command", "verify_release", "guard", "health", "unit_state"):
            mock = patch.object(agent, name)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)
        self.unit_state.return_value = "inactive"

    def test_passive_node_is_idle(self):
        self.assertEqual(agent.action("monitor"), agent.NOT_RUNNING)
        self.command.assert_not_called()
        self.guard.assert_not_called()
        self.health.assert_not_called()

    def test_takeover_and_return_of_old_node(self):
        self.unit_state.side_effect = ["inactive", "active", "active", "active", "active"]
        self.assertEqual(agent.action("start"), 0)
        self.assertEqual(agent.action("monitor"), 0)
        self.assertEqual(agent.action("start"), 0)
        self.command.assert_called_once_with("/usr/bin/systemctl", "start", agent.UNIT, timeout=20)
        self.assertEqual(self.guard.call_count, 5)
        self.assertEqual(self.health.call_count, 3)

    def test_fenced_or_stale_never_started(self):
        for reject in (self.verify_release, self.guard):
            reject.side_effect = agent.Refused("blocked")
            with self.assertRaises(agent.Refused):
                agent.action("start")
            self.command.assert_not_called()
            reject.side_effect = None

    def test_quorum_lost_during_start(self):
        self.unit_state.side_effect = ["inactive", "active"]
        self.guard.side_effect = [None, agent.Refused("lost")]
        with self.assertRaises(agent.Refused):
            agent.action("start")
        self.health.assert_called_once()
        self.command.assert_called_with("/usr/bin/systemctl", "stop", "--no-block", agent.UNIT)

    @patch.object(agent.time, "sleep")
    def test_gateway_warming_up(self, sleep):
        self.unit_state.side_effect = ["inactive", "active", "active"]
        self.health.side_effect = [agent.WarmingUp(), None]
        self.assertEqual(agent.action("start"), 0)
        sleep.assert_called_once_with(0.5)
        self.command.assert_called_once()

    def test_wrong_version_on_existing_service_does_not_stop_it(self):
        self.unit_state.return_value = "active"
        self.health.side_effect = agent.Refused("version")
        with self.assertRaises(agent.Refused):
            agent.action("start")
        self.command.assert_not_called()

    def test_lost_quorum_still_allows_stop(self):
        self.guard.side_effect = agent.Refused("lost")
        self.unit_state.side_effect = ["active", "inactive"]
        with self.assertRaises(agent.Refused):
            agent.action("monitor")
        self.assertEqual(agent.action("stop"), 0)
        self.assertEqual(self.command.call_args_list,
                         [call("/usr/bin/systemctl", "stop", agent.UNIT, timeout=53)])

    def test_unconfirmed_stop_is_error(self):
        self.unit_state.return_value = "deactivating"
        with self.assertRaises(agent.Refused):
            agent.action("stop")

    def test_dead_process_never_reported_ready(self):
        self.unit_state.side_effect = ["inactive", "failed"]
        with self.assertRaises(agent.Refused):
            agent.action("start")
        self.health.assert_not_called()


if __name__ == "__main__":
    unittest.main()
