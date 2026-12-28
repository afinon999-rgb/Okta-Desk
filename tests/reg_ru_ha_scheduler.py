"""Pacemaker 3.0 offline transition tests. No cluster connection, no agents run."""
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import runpy
import syslog
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
UP = ("-u", "east", "-u", "west", "-u", "witness")


def fixture(fencing=True, ingress=False):
    cib = ET.Element("cib", epoch="1", admin_epoch="0", num_updates="0",
                     **{"validate-with": "pacemaker-4.0", "have-quorum": "1"})
    config = ET.parse(ROOT / "deploy/reg-ru/ha/scheduler.xml").getroot()
    config.find(".//nvpair[@name='DESK_STANDBY']").set("value", "west")
    cib.append(config)
    nodes = ET.SubElement(config, "nodes")
    for number, name in enumerate(("east", "west", "witness"), start=1):
        node = ET.SubElement(nodes, "node", id=str(number), uname=name)
        if name != "witness":
            attrs = ET.SubElement(node, "instance_attributes", id=name + "-attrs")
            ET.SubElement(attrs, "nvpair", id=name + "-data", name="desk-data", value="yes")
    if fencing:
        ET.SubElement(config.find("resources"), "primitive", id="test-only",
                      **{"class": "stonith", "type": "fence_ipmilan"})
        ET.SubElement(config.find("constraints"), "rsc_location", id="test-only-exclude",
                      rsc="test-only", node="witness", score="-INFINITY")
    if ingress:
        ET.SubElement(config.find("resources/group"), "primitive", id="test-ingress",
                      **{"class": "ocf", "provider": "pacemaker", "type": "Dummy"})
    ET.SubElement(cib, "status")
    return cib


def score(cib, name, value):
    # Simulate the temporary promotion score published by the DRBD agent.
    node = cib.find(f"./status/node_state[@uname='{name}']")
    attrs = ET.SubElement(node, "transient_attributes", id=node.get("id"))
    scores = ET.SubElement(attrs, "instance_attributes", id=name + "-scores")
    ET.SubElement(scores, "nvpair", id=name + "-score", name="master-desk-drbd", value=str(value))


class Scheduler(unittest.TestCase):
    def simulate(self, cib, *events):
        with tempfile.TemporaryDirectory() as folder:
            ET.ElementTree(cib).write(Path(folder) / "in.xml")
            result = subprocess.run(["crm_simulate", "-x", "in.xml", "-S", "-G", "graph.xml",
                                     "-O", "out.xml", *events], cwd=folder,
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            graph = ET.parse(Path(folder) / "graph.xml")
            self.requires = {}
            self.tasks = {}
            for step in graph.findall("synapse"):
                action, = step.findall("action_set/*")
                task = action.get("id")
                self.requires[task] = {i.get("id") for i in step.findall("inputs/trigger/*")}
                if action.tag == "pseudo_event":
                    continue
                node = action.get("on_node")
                if not action.get("operation_key").startswith("test-only_"):
                    self.assertNotEqual(node, "witness")
                if action.get("operation") not in {"start", "stop", "promote", "demote", "stonith"}:
                    continue
                key = action.get("operation_key").split(":")[0]
                if key == "desk-drbd":
                    key += "_" + action.get("operation") + "_0"
                self.tasks.setdefault(key, []).append((task, node))
            return ET.parse(Path(folder) / "out.xml").getroot()

    def ordered(self, *steps):
        # Check actual causal dependencies, including through clone/group pseudo-events.
        previous = None
        for key, node in steps:
            self.assertIn(key, self.tasks)
            self.assertEqual([n for _, n in self.tasks[key]], [node])
            current = self.tasks[key][0][0]
            paths = self.requires[current].copy()
            seen = set()
            while paths:
                task = paths.pop()
                seen.add(task)
                paths.update(self.requires[task] - seen)
            if previous:
                self.assertIn(previous, seen, key)
            previous = current

    def blocked(self):
        for key in ("desk-drbd_promote_0", "desk-fs_start_0", "desk-app_start_0", "test-ingress_start_0"):
            self.assertNotIn(key, self.tasks)

    def running(self, *, ingress=False, standby=10000):
        cib = self.simulate(fixture(ingress=ingress), *UP)
        self.blocked()
        self.assertCountEqual([n for _, n in self.tasks["desk-drbd_start_0"]], ["east", "west"])
        score(cib, "east", 10000)
        if standby is not None:
            score(cib, "west", standby)
        cib = self.simulate(cib)
        self.ordered(("desk-drbd_promote_0", "east"), ("desk-fs_start_0", "east"),
                     ("desk-app_start_0", "east"))
        return cib

    def fenced(self, old, new):
        self.ordered((f"stonith-{old}-reboot", old), ("desk-drbd_promote_0", new),
                     ("desk-fs_start_0", new), ("desk-app_start_0", new))

    def test_loss_return_and_reverse_loss(self):
        cib = self.simulate(self.running(standby=1000), "-f", "east")
        self.fenced("east", "west")
        cib = self.simulate(cib, "-u", "east")
        self.ordered(("desk-drbd_start_0", "east"))
        self.blocked()
        self.assertNotIn("desk-app_stop_0", self.tasks)
        score(cib, "east", 10000)
        cib = self.simulate(cib)
        self.blocked()
        self.assertNotIn("desk-app_stop_0", self.tasks)
        self.simulate(cib, "-f", "west")
        self.fenced("west", "east")

    def test_monitor_failure_and_both_unhealthy(self):
        cib = self.simulate(self.running(ingress=True), "-i", "desk-app_monitor_10000@east=1")
        self.ordered(("test-ingress_stop_0", "east"), ("desk-app_stop_0", "east"),
                     ("desk-fs_stop_0", "east"), ("desk-drbd_demote_0", "east"),
                     ("desk-drbd_promote_0", "west"), ("desk-fs_start_0", "west"),
                     ("desk-app_start_0", "west"), ("test-ingress_start_0", "west"))
        self.simulate(cib, "-i", "desk-app_monitor_10000@west=1")
        self.ordered(("test-ingress_stop_0", "west"), ("desk-app_stop_0", "west"))
        self.blocked()

    def test_failed_stop(self):
        self.simulate(self.running(), "-i", "desk-app_stop_0@east=1")
        self.fenced("east", "west")

    def test_quorum_loss(self):
        cib = self.running()
        cib.set("have-quorum", "0")
        cib = self.simulate(cib)
        self.ordered(("desk-app_stop_0", "east"), ("desk-fs_stop_0", "east"),
                     ("desk-drbd_demote_0", "east"))
        self.blocked()
        self.simulate(cib)
        self.blocked()

    def test_no_fencing(self):
        cib = self.simulate(fixture(fencing=False), *UP)
        self.assertFalse(self.tasks)
        score(cib, "east", 10000)
        self.simulate(cib)
        self.assertFalse(self.tasks)

    def test_unready_replica(self):
        for value in (None, 0, 10, 999, 9999, "invalid", "1000x", "INFINITY"):
            with self.subTest(score=value):
                self.simulate(self.running(standby=value), "-f", "east")
                self.ordered(("stonith-east-reboot", "east"))
                self.blocked()


class Alerts(unittest.TestCase):
    def event(self, **changes):
        env = dict(CRM_alert_kind="resource", CRM_alert_rsc="desk-app", CRM_alert_task="start",
                   CRM_alert_status="0", CRM_alert_rc="0", CRM_alert_target_rc="0",
                   CRM_alert_node="west", DESK_STANDBY="west", CRM_alert_interval="0",
                   CRM_alert_desc="raw input", CRM_alert_timestamp="raw time")
        with patch.object(syslog, "openlog"), patch.object(syslog, "syslog") as log:
            report = runpy.run_path(str(ROOT / "deploy/reg-ru/ha/desk_alert.py"))["report"]
            report(env | changes)
            return log

    def test_only_success_on_designated_standby(self):
        log = self.event()
        log.assert_called_once()
        self.assertRegex(log.call_args.args[1], r"^[0-9T:+-]+ Приложение запущено на назначенном резерве$")
        for key, value in (("CRM_alert_node", "east"), ("DESK_STANDBY", ""),
                           ("CRM_alert_kind", "node"), ("CRM_alert_rc", "1"),
                           ("CRM_alert_status", "2"), ("CRM_alert_rsc", "desk-fs")):
            self.event(**{key: value}).assert_not_called()

    def test_monitor_error_but_not_probe_cancel_or_success(self):
        monitor = dict(CRM_alert_task="monitor", CRM_alert_interval="10000", CRM_alert_node="east")
        for change in (dict(CRM_alert_rc="7"), dict(CRM_alert_rc="1"), dict(CRM_alert_status="2")):
            log = self.event(**monitor, **change)
            log.assert_called_once()
            self.assertRegex(log.call_args.args[1], r"^[0-9T:+-]+ Ошибка проверки приложения$")
        self.event(**monitor).assert_not_called()
        self.event(**monitor, CRM_alert_status="1", CRM_alert_rc="1").assert_not_called()
        self.event(CRM_alert_task="monitor", CRM_alert_rc="7").assert_not_called()


if __name__ == "__main__":
    unittest.main()
