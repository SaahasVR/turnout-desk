"""Export the attendee workbook to raw CSV seed files, verbatim.

No de-duplication, no filtering, no renaming of values: import-retry duplicates,
internal/staff/test people and denied check-ins all stay in the files. Every rule
is applied later, in one place, by the sem.* views (db/views.sql).

Timestamps in the workbook are Asia/Kolkata wall-clock values (the source guide
says "All source timestamps include +05:30"), so they are written as ISO text
with an explicit +05:30 offset. activity_date and the event history dates are
plain dates.

Usage: python3 -I scripts/export_seed.py [workbook.xlsx] [out_dir]
Defaults: $WORKBOOK or /home/claude/data/Attendee_Dataset.xlsx, db/seed
"""
import hashlib, json, os, sys
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
workbook = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("WORKBOOK", "/home/claude/data/Attendee_Dataset.xlsx")
out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "..", "db", "seed")
os.makedirs(out, exist_ok=True)

SHEETS = {  # sheet name -> seed table (load order used by scripts/db-setup.mjs)
    "Event": "event",
    "Targets": "targets",
    "Campaigns": "campaigns",
    "Daily Marketing": "campaign_daily",
    "People": "people",
    "Interest and Engagement": "interactions",
    "Registrations": "registrations",
    "Registration History": "registration_history",
    "Check-ins": "checkins",
}
DATE_ONLY = {"activity_date", "history_start", "history_end"}

book = pd.read_excel(workbook, sheet_name=None)
manifest = {}
for sheet, name in SHEETS.items():
    df = book[sheet].copy()
    for col in df.columns:
        if str(df[col].dtype).startswith("datetime"):
            fmt = "%Y-%m-%d" if col in DATE_ONLY else "%Y-%m-%dT%H:%M:%S+05:30"
            df[col] = df[col].dt.strftime(fmt)
    path = os.path.join(out, f"{name}.csv")
    df.to_csv(path, index=False, lineterminator="\n")
    manifest[name] = {
        "sheet": sheet,
        "rows": int(len(df)),
        "columns": list(df.columns),
        "sha256": hashlib.sha256(open(path, "rb").read()).hexdigest(),
    }
    print(f"{name:22s} {len(df):6d} rows")
with open(os.path.join(out, "manifest.json"), "w") as f:
    json.dump(manifest, f, indent=1)
    f.write("\n")
print("total rows", sum(m["rows"] for m in manifest.values()))
