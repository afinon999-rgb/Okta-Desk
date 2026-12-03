"""Build a Google Sheets batchUpdate for the separate staff workbook. No network calls.

See --help for the input files. Check the site export revision immediately
before applying the marker-guarded atomic batch, then verify with --readback.
"""
import argparse
import calendar
import datetime as dt
import hashlib
import json
import os
import re
import sys
import unicodedata
import uuid
from collections import defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo

PREP_KITCHEN = "internal:prep-kitchen"
LEGACY_PREP_TITLE = "Заготовочный цех"
BRANCHES = {
    "kirova": ("Кирова", "795C92"),
    "oktyabrya": ("40 лет Октября", "25242B"),
    "essentuki": ("Ессентуки", "3B6382"),
    PREP_KITCHEN: ("ЗЦ", "805437"),
}
AREAS = {"bar": "Бар", "kitchen": "Кухня"}
UNPAID_MORNING_HALF = "0.5УНЕОПЛ"
UNPAID_FULL = "1НЕОПЛ"
UNPAID_FULL_CELL = "1 · Не оплачивается"
UNPAID_CELL = "0.5у · Не оплачивается"
GOOGLE_CODES = {
    "bar": {"У", "В", "УО", "ВО", "ФО", "ФБ", "Р", "У+ВО", "УО+В"},
    "kitchen": {"1", "0.5", "0.5У", "0.5В", UNPAID_MORNING_HALF, UNPAID_FULL, "ЗЦ"},
}
DESK_CODES = {
    "bar": {"У": "07:00–15:00", "В": "15:00–23:00"},
    "kitchen": {"1": "Полный день", "0.5": "Половина дня"},
}
COLUMNS = ("day", "branch", "source", "area", "code", "name")
EPOCH = dt.date(1899, 12, 30)
REVISION_NAME = "OKTA_SYNC_REVISION"
NOTE_PREFIX = "Okta-Desk sync: "
META_FIELDS = ("revision", "digest", "row_count", "first_day", "end_day")


class InvalidSnapshot(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise InvalidSnapshot(message)


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def month_window(today):
    month = today.month + 2
    year, month = today.year + month // 12, month % 12 + 1
    end = today.replace(year=year, month=month, day=min(today.day, calendar.monthrange(year, month)[1]))
    return today.isoformat(), end.isoformat()


def valid_name(name):
    if not isinstance(name, str) or not (0 < len(name.encode("utf-16-le")) <= 200) or re.search(r"(?:https?|www)\.", name, re.I):
        return False
    parts = name.split(" ")
    if len(parts) > 1 and parts[-1] in tuple("123456789"):
        parts.pop()
    return 1 <= len(parts) <= 5 and all(word and word[0].isalpha()
        and all(ch.isalpha() or unicodedata.category(ch).startswith("M") or ch in "’'.‑–-" for ch in word) for word in parts)


def comparison_code(code):
    mark = re.sub(r" *\+ *", "+", code.upper().replace(",", "."))
    return "1" if mark == "1.0" else mark


def valid_google_code(area, code):
    return isinstance(code, str) and len(code.encode("utf-16-le")) <= 24 and code == code.strip() and not re.search(r"[\r\n\t]", code) and comparison_code(code) in GOOGLE_CODES[area]


def valid_export_name(name, source, area):
    if valid_name(name):
        return True
    if source != "google" or area != "kitchen" or not isinstance(name, str):
        return False
    # The publisher distinguishes equal kitchen names with their actual source row.
    match = re.fullmatch(r"(.+) \(строка (?:[1-9][0-9]{0,3}|10000)\)", name)
    return bool(match and valid_name(match[1]))


def checked_rows(export, now, managed):
    meta, rows = export["meta"], export["rows"]
    bounds = month_window(now.astimezone(ZoneInfo("Europe/Moscow")).date())
    require((meta["first_day"], meta["end_day"]) == bounds, "Site export is outside the current Moscow window")
    require(type(meta["revision"]) is int and meta["revision"] >= 1, "Missing site export revision")
    require(isinstance(rows, list) and type(meta["row_count"]) is int and len(rows) == meta["row_count"], "Incomplete site export")
    # If queried in pages, the connector must supply the metadata it read again
    # after the last row; a changed revision invalidates the snapshot.
    final_meta = export["metaAfterRead"]
    require(all(meta[key] == final_meta[key] for key in META_FIELDS), "Site export changed during the read")
    rows = sorted(rows, key=lambda row: row["row_no"])
    packed = []
    for number, row in enumerate(rows, 1):
        require(set(row) == {"row_no", *COLUMNS} and type(row["row_no"]) is int and row["row_no"] == number, "Unexpected site export columns or row sequence")
        day, branch, source, area, code, name = [row[key] for key in COLUMNS]
        require(dt.date.fromisoformat(day).isoformat() == day and bounds[0] <= day < bounds[1], "Date outside the site publication window")
        require(branch in managed and area in AREAS and source in {"google", "desk"}, "Unrecognised or unconfigured roster source, venue or department")
        require(branch != PREP_KITCHEN or (source, area) == ("google", "kitchen"), "Invalid prep workshop assignment")
        valid = valid_google_code(area, code) if source == "google" else isinstance(code, str) and code in DESK_CODES[area]
        require(valid, "Unexpected roster mark")
        require(valid_export_name(name, source, area), "Invalid employee display name")
        packed.append([day, branch, source, area, code, name])
    digest = hashlib.sha256(compact([*bounds, packed]).encode()).hexdigest()
    require(digest == meta["digest"], "Site export digest mismatch")
    return rows, bounds


def destination_ids(config, metadata, blank=None, may_update_workshop=False):
    dest = config["destinationSpreadsheetId"]
    require(isinstance(dest, str) and re.fullmatch(r"[\w-]+", dest, re.ASCII)
            and dest == metadata["spreadsheetId"] and dest != config.get("sourceSpreadsheetId"), "Incorrect destination workbook")
    ids = config["managedSheetIds"]
    require(isinstance(ids, dict) and set(ids) in (set(BRANCHES), set(BRANCHES) - {PREP_KITCHEN})
            and all(type(v) is int and 0 <= v < 2**31 for v in ids.values())
            and len(set(ids.values())) == len(ids), "Invalid managed tab configuration")
    tabs = [sheet["properties"] for sheet in metadata["sheets"]]
    require(all(tab.get("sheetType", "GRID") == "GRID" and not tab.get("hidden") for tab in tabs), "Destination contains an unexpected tab")
    if blank is None:
        actual = {tab["sheetId"]: tab["title"] for tab in tabs}
        wanted = {sid: BRANCHES[k][0] for k, sid in ids.items()}
        workshop = ids.get(PREP_KITCHEN)
        if may_update_workshop and actual.get(workshop) == LEGACY_PREP_TITLE:
            actual[workshop] = BRANCHES[PREP_KITCHEN][0]
        # All other managed IDs and titles still have to match.
        eligible = may_update_workshop and workshop is not None and actual == {sid: title for sid, title in wanted.items() if sid != workshop}
        require(len(tabs) == len(actual) and (actual == wanted or eligible), "Unexpected destination tab IDs or titles")
    else:
        require(len(tabs) == 1 and tabs[0]["sheetId"] == ids["kirova"], "Initial destination is not a new workbook")
        inspected = metadata["sheets"][0]
        require("data" in inspected and not any(meta.get("rowData") for meta in inspected["data"])
                and not any(inspected.get(key) for key in ("merges","charts","conditionalFormats","protectedRanges"))
                and not metadata.get("namedRanges"), "Inspect the unmodified blank destination grid before initialization")
        require(blank.get("spreadsheetId") == dest, "Incorrect readback of initial destination")
        values = blank["valueRanges"]
        require(len(values) == 1 and not values[0].get("values"), "Initial destination is not empty")
        check_entire_tab(values[0]["range"], tabs[0]["title"], tabs[0]["gridProperties"])
    return ids


def grid_cell(sheet, row, column):
    for block in sheet.get("data", []):
        r = row - block.get("startRow", 0)
        c = column - block.get("startColumn", 0)
        rows = block.get("rowData", [])
        if 0 <= r < len(rows) and 0 <= c < len(rows[r].get("values", [])):
            return rows[r]["values"][c]
    return {}


def checked_uuid(token):
    require(isinstance(token, str) and str(uuid.UUID(token)) == token, "Invalid staff workbook revision marker")
    return token


def revision_marker(metadata, first_sheet):
    managed = next(sheet for sheet in metadata["sheets"] if sheet["properties"]["sheetId"] == first_sheet)
    note = grid_cell(managed, 0, 0).get("note", "")
    require(not note or note.startswith(NOTE_PREFIX), "Unexpected note on the revision cell")
    mirrored = checked_uuid(note[len(NOTE_PREFIX):]) if note else None
    if "namedRanges" not in metadata:
        # Some native connectors omit namedRanges, but do return cell notes.
        # A stale or fabricated ID cannot consume a missing range in batchUpdate.
        return mirrored, bool(mirrored)
    markers = metadata["namedRanges"]
    require(len(markers) <= 1 and all(m.get("name") == REVISION_NAME for m in markers), "Unexpected named ranges in the staff workbook")
    if not markers:
        require(not mirrored, "Revision note does not match the stored named ranges")
        return None, False
    marker = markers[0]
    cell = marker["range"]
    require(cell["sheetId"] == first_sheet and cell.get("startRowIndex", 0) == cell.get("startColumnIndex", 0) == 0
            and cell.get("endRowIndex") == cell.get("endColumnIndex") == 1, "Revision marker is not on managed A1")
    token = checked_uuid(marker["namedRangeId"])
    require(not mirrored or mirrored == token, "Revision note and named range disagree")
    return token, mirrored == token


def guarded_requests(config, previous, mirrored, changes):
    if previous and mirrored and not changes:
        return []
    # Concurrent unmarked workbooks propose the same first ID, in addition to
    # Sheets' unique range name. Later writers must consume an exact unique ID.
    token = uuid.uuid4() if previous else uuid.uuid5(uuid.NAMESPACE_URL, config["destinationSpreadsheetId"] + "/" + REVISION_NAME)
    cell = {"sheetId": config["managedSheetIds"]["kirova"], "startRowIndex": 0, "endRowIndex": 1, "startColumnIndex": 0, "endColumnIndex": 1}
    proposed = {"name": REVISION_NAME, "namedRangeId": str(token), "range": cell}
    guard = [{"deleteNamedRange": {"namedRangeId": previous}}] if previous else []
    mirror = {"updateCells": {"start": {"sheetId": cell["sheetId"], "rowIndex": 0, "columnIndex": 0},
              "rows": [{"values": [{"note": NOTE_PREFIX + str(token)}]}], "fields": "note"}}
    return guard + [{"addNamedRange": {"namedRange": proposed}}] + changes + [mirror]


def last_column(count):
    letters = ""
    while count:
        count, remainder = divmod(count - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def check_entire_tab(range_text, title, grid):
    label, sep, cells = range_text.partition("!")
    require(sep and label.strip("'").replace("''", "'") == title
            and cells == f"A1:{last_column(grid['columnCount'])}{grid['rowCount']}", "Readback must cover the entire tab")


def rgb(value):
    return {key: int(value[i:i+2], 16) / 255 for key, i in zip(("red", "green", "blue"), (0, 2, 4))}


def staff_grid(entries, bounds):
    roster, local = defaultdict(dict), []
    for record in entries:
        area, name, day, code = (record[k] for k in ("area", "name", "day", "code"))
        if record["source"] == "google":
            person = roster[area, name]
            require(day not in person, "Ambiguous Google roster cell")
            person[day] = code
        else:
            local.append(record)
    days = sorted({day for person in roster.values() for day in person})
    start, end = map(dt.date.fromisoformat, bounds)
    header = ["Период графика", f"{start:%d.%m.%Y} — {end-dt.timedelta(days=1):%d.%m.%Y}",
              "Только опубликованные даты" if entries else "Назначений на период пока нет"]
    values = [header, ["Направление", "Сотрудник"] + [(dt.date.fromisoformat(d)-EPOCH).days for d in days]]
    for (area, name), person in sorted(roster.items(), key=lambda p: (AREAS[p[0][0]], p[0][1].casefold())):
        marks = [person.get(d, "") for d in days]
        values.append([AREAS[area], name] + [
            {UNPAID_MORNING_HALF: UNPAID_CELL, UNPAID_FULL: UNPAID_FULL_CELL}.get(comparison_code(mark), mark) if area == "kitchen" else mark for mark in marks
        ])
    local_start = None
    if local:
        local_start = len(values) + 1
        values.extend([[], ["Назначения в Okta-Desk"], ["Дата", "Сотрудник", "Направление", "Смена", "Сверка"]])
        # The export omits staff IDs. Equal names can represent different people.
        for row in sorted(local, key=lambda e: (e["day"], e["area"], e["name"].casefold(), e["code"], e["row_no"])):
            area, name, day, code = (row[k] for k in ("area", "name", "day", "code"))
            google = roster.get((area, name), {}).get(day)
            note = "" if not google else "То же имя и отметка в графике" if comparison_code(google) == code else "То же имя, другая отметка"
            values.append([(dt.date.fromisoformat(day)-EPOCH).days, name, AREAS[area], DESK_CODES[area][code], note])
    return values, len(days), local_start


def google_cell(value):
    if value == "":
        return {}
    return {"userEnteredValue": {"numberValue" if type(value) is int else "stringValue": value}}


def sheet_batch(branch, sid, entries, bounds, create):
    title, tint = BRANCHES[branch]
    values, day_count, local = staff_grid(entries, bounds)
    nrows = max(4, len(values))
    ncols = max(3, max(map(len, values)))
    dims = {"rowCount": nrows, "columnCount": ncols, "frozenRowCount": 2, "frozenColumnCount": 2, "hideGridlines": True}
    props = {"sheetId": sid, "title": title, "gridProperties": dims, "tabColorStyle": {"rgbColor": rgb(tint)}}
    requests = [{"addSheet": {"properties": props}} if create else
                {"updateSheetProperties": {"properties": props, "fields": "title,gridProperties,tabColorStyle"}}]
    requests.append({"updateCells": {"range": {"sheetId": sid, "startRowIndex": 0, "endRowIndex": nrows, "startColumnIndex": 0, "endColumnIndex": ncols},
                    "rows": [{"values": [google_cell(v) for v in row]} for row in values], "fields": "userEnteredValue,userEnteredFormat,textFormatRuns,note,dataValidation"}})

    def fmt(style, **range_fields):
        requests.append({"repeatCell": {"range": {"sheetId": sid, **range_fields}, "cell": {"userEnteredFormat": style}, "fields": "userEnteredFormat"}})

    def width(start, end, pixels, dimension="COLUMNS"):
        requests.append({"updateDimensionProperties": {"range": {"sheetId": sid, "dimension": dimension, "startIndex": start, "endIndex": end},
                         "properties": {"pixelSize": pixels}, "fields": "pixelSize"}})

    base = {"backgroundColor": rgb("FBF6EA"), "textFormat": {"foregroundColor": rgb("143C59"), "fontFamily": "Arial", "fontSize": 10}, "verticalAlignment": "MIDDLE"}
    header = {**base, "backgroundColor": rgb(tint), "textFormat": {**base["textFormat"], "bold": True, "foregroundColor": rgb("FFFFFF")}}
    dates = {"type": "DATE", "pattern": "ddd dd.MM"}
    fmt(base)
    fmt({**base, "backgroundColor": rgb("EBE3D3")}, startRowIndex=0, endRowIndex=1)
    fmt(header, startRowIndex=1, endRowIndex=2)
    width(0, 1, 137)
    width(1, 2, 184)
    width(0, 2, 32, "ROWS")
    if day_count:
        fmt({**header, "horizontalAlignment": "CENTER", "numberFormat": dates}, startRowIndex=1, endRowIndex=2, startColumnIndex=2, endColumnIndex=2+day_count)
        fmt({**base, "horizontalAlignment": "CENTER"}, startRowIndex=2, endRowIndex=local or nrows, startColumnIndex=2, endColumnIndex=2+day_count)
        width(2, ncols, 84)
    else:
        width(2, 3, 214)
    if local is not None:
        fmt(header, startRowIndex=local, endRowIndex=local+2)
        fmt({**base, "numberFormat": dates}, startRowIndex=local+2, endRowIndex=nrows, startColumnIndex=0, endColumnIndex=1)
        width(2, 4, 118)
        width(4, 5, 184)
    annotated_columns = {column for row in values for column, value in enumerate(row) if value in (UNPAID_CELL, UNPAID_FULL_CELL)}
    for column in sorted(annotated_columns):
        width(column, column+1, 180)
    if nrows > 4:
        requests.append({"updateBorders": {"range": {"sheetId": sid, "startRowIndex": 2, "endRowIndex": nrows, "startColumnIndex": 0, "endColumnIndex": ncols},
                         "innerHorizontal": {"style": "SOLID", "colorStyle": {"rgbColor": rgb("E1DACB")}}}})
    return requests, values, dims


def canonical(values):
    rows = []
    for source in values:
        row = ["" if value is None else value for value in source]
        while row and row[-1] == "":
            row.pop()
        rows.append(row)
    while rows and not rows[-1]:
        rows.pop()
    return rows


def matching_tabs(metadata, expected, actual, previous, first_sheet):
    require(actual.get("spreadsheetId") == metadata["spreadsheetId"], "Readback is not from the staff workbook")
    results = actual["valueRanges"]
    by_title = {entry["range"].split("!")[0].strip("'"): entry for entry in results}
    require(len(results) == len(metadata["sheets"]) and set(by_title) == {s["properties"]["title"] for s in metadata["sheets"]}, "Incomplete readback")
    matching = set()
    tint_by_title = {title: rgb(tint) for title, tint in BRANCHES.values()}
    for sheet in metadata["sheets"]:
        matched = True
        props = sheet["properties"]
        title, grid = props["title"], props["gridProperties"]
        entry = by_title[title]
        check_entire_tab(entry["range"], title, grid)
        target_title = BRANCHES[PREP_KITCHEN][0] if title == LEGACY_PREP_TITLE else title
        values, dims = expected[target_title]
        actual_color = props.get("tabColorStyle", {}).get("rgbColor")
        if actual_color is None:
            header = grid_cell(sheet, 1, 0).get("userEnteredFormat", {})
            actual_color = header.get("backgroundColorStyle", {}).get("rgbColor", header.get("backgroundColor", {}))
        color_matches = all(abs(actual_color.get(channel, 0) - color) < 0.0001 for channel, color in tint_by_title[target_title].items())
        if not color_matches or any(grid.get(key) != value for key, value in dims.items()) or canonical(entry.get("values", [])) != canonical(values):
            matched = False
        # A formula can have the same value as a literal; a note can be invisible
        # in values.batchGet. Inspect the saved grid before declaring a match.
        require("data" in sheet, "Fetch destination grid data with notes and userEnteredValue for verification")
        date_cells = {(r, c) for r, row in enumerate(values) for c, value in enumerate(row) if type(value) is int}
        for block in sheet["data"]:
            for r, row in enumerate(block.get("rowData", []), block.get("startRow", 0)):
                for c, cell in enumerate(row.get("values", []), block.get("startColumn", 0)):
                    note = cell.get("note")
                    allowed_note = bool(previous and props["sheetId"] == first_sheet and (r, c) == (0, 0) and note == NOTE_PREFIX + previous)
                    if (note and not allowed_note) or cell.get("hyperlink") or cell.get("textFormatRuns") or cell.get("dataValidation") or "formulaValue" in cell.get("userEnteredValue", {}):
                        matched = False
                    date_format = cell.get("userEnteredFormat", {}).get("numberFormat", {})
                    if date_format.get("type") == "DATE" and date_format.get("pattern") == "ddd dd.MM":
                        date_cells.discard((r, c))
        if date_cells:
            matched = False
        if matched:
            matching.add(target_title)
    return matching


def read_json(path):
    return json.loads(path.read_text())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Trusted site snapshot {meta,rows,metaAfterRead}; read metadata before and after all rows")
    parser.add_argument("--config", required=True, type=Path, help="Private destinationSpreadsheetId, pinned managedSheetIds (three cafes and optional internal:prep-kitchen), optional sourceSpreadsheetId")
    parser.add_argument("--metadata", required=True, type=Path, help="Destination spreadsheets.get response including spreadsheetId, tab type/title/ID and gridProperties")
    parser.add_argument("--latest-meta", type=Path, help="Latest D1 export metadata read immediately before generating an atomic write")
    parser.add_argument("--expected-batch", type=Path, help="Exact batch sent to Sheets; verifies the marker installed by this writer")
    parser.add_argument("--initialize", type=Path, help="Only for a new, empty workbook; provide the fresh entire single tab values.batchGet response")
    parser.add_argument("--readback", type=Path, help="Verify a post-write values.batchGet of every managed tab in full using UNFORMATTED_VALUE")
    parser.add_argument("--current-values", type=Path, help="Compare whole current tabs before writing; matching grids produce an empty request list")
    parser.add_argument("--output", type=Path, help="Private JSON output file for one atomic spreadsheets.batchUpdate")
    args = parser.parse_args()
    require(not (args.initialize and (args.readback or args.current_values)) and not (args.readback and args.current_values)
            and bool(args.output) != bool(args.readback) and bool(args.output) == bool(args.latest_meta)
            and bool(args.readback) == bool(args.expected_batch) and (args.readback or args.initialize or args.current_values),
            "Select initialization, generation against current values, or verification of the exact sent batch")
    now = dt.datetime.now(dt.timezone.utc)
    config = read_json(args.config)
    metadata = read_json(args.metadata)
    ids = destination_ids(config, metadata, read_json(args.initialize) if args.initialize else None, may_update_workshop=bool(args.current_values))
    previous, mirrored = revision_marker(metadata, ids["kirova"])
    present = {s["properties"]["sheetId"] for s in metadata["sheets"]}
    expanding = not args.initialize and PREP_KITCHEN in ids and ids[PREP_KITCHEN] not in present
    renaming = bool(args.current_values) and any(s["properties"]["sheetId"] == ids.get(PREP_KITCHEN)
        and s["properties"]["title"] == LEGACY_PREP_TITLE for s in metadata["sheets"])
    require(not (expanding or renaming) or (previous and mirrored), "Only a verified staff workbook can add or rename the prep workshop")
    export = read_json(args.input)
    rows, bounds = checked_rows(export, now, ids)
    if args.latest_meta:
        latest = read_json(args.latest_meta)
        require(all(latest[k] == export["meta"][k] for k in META_FIELDS), "Site export changed before writing")
    batches, expected = {}, {}
    for branch, (title, _) in BRANCHES.items():
        if branch not in ids:
            continue
        batch, grid, dims = sheet_batch(branch, ids[branch], [row for row in rows if row["branch"] == branch], bounds, ids[branch] not in present)
        batches[title] = batch
        expected[title] = grid, dims
    matches = set()
    if args.readback or args.current_values:
        matches = matching_tabs(metadata, expected, read_json(args.readback or args.current_values), previous, ids["kirova"])
    unchanged = matches == set(expected) and not renaming
    if args.readback:
        require(unchanged and previous and mirrored, "Published grid or destination marker does not match the verified export")
        sent = read_json(args.expected_batch)["requests"]
        markers = [q["addNamedRange"]["namedRange"] for q in sent if "addNamedRange" in q]
        require(not sent or len(markers) == 1 and markers[0]["namedRangeId"] == previous, "Another writer has already changed the destination marker")
    else:
        changes = [] if unchanged else [request for title, batch in batches.items()
            if not (expanding or renaming) or title not in matches for request in batch]
        prep_title = BRANCHES[PREP_KITCHEN][0]
        if renaming and prep_title in matches:
            changes.append({"updateSheetProperties": {"properties": {"sheetId": ids[PREP_KITCHEN], "title": prep_title}, "fields": "title"}})
        requests = guarded_requests(config, previous, mirrored, changes)
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf8") as out:
            os.fchmod(out.fileno(), 0o600)
            out.write(compact({"requests": requests}))
    print(compact({"from": bounds[0], "toExclusive": bounds[1], "rows": len(rows), "verified": bool(args.readback), "unchanged": bool(previous and mirrored and unchanged)}))


if __name__ == "__main__":
    try:
        main()
    except InvalidSnapshot as exc:
        sys.exit("Staff workbook operation stopped: " + str(exc))
    except (KeyError, TypeError, ValueError, OSError):
        sys.exit("Staff workbook operation stopped: invalid private input")
