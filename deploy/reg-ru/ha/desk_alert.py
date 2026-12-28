#!/usr/bin/python3 -I
"""Local Pacemaker resource alerts. Never log the supplied event or environment."""
from datetime import datetime, timezone
import os
import syslog


def report(env):
    if (env.get("CRM_alert_kind") != "resource" or env.get("CRM_alert_rsc") != "desk-app"
            or env.get("CRM_alert_target_rc") != "0" or not env.get("CRM_alert_node")):
        return
    operation = (env.get("CRM_alert_task"), env.get("CRM_alert_interval"))
    status, rc = env.get("CRM_alert_status"), env.get("CRM_alert_rc")
    if operation == ("start", "0") and (status, rc) == ("0", "0"):
        if env["CRM_alert_node"] != env.get("DESK_STANDBY"):
            return
        level, message = syslog.LOG_NOTICE, "Приложение запущено на назначенном резерве"
    elif operation == ("monitor", "10000") and (
        (status == "0" and rc in {"1", "2", "3", "4", "5", "6", "7", "8", "9"})
        or status in {"2", "3", "4"}
    ):
        level, message = syslog.LOG_ERR, "Ошибка проверки приложения"
    else:
        return
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    syslog.openlog("okta-desk-ha", facility=syslog.LOG_DAEMON)
    syslog.syslog(level, f"{now} {message}")


if __name__ == "__main__":
    report(os.environ)
