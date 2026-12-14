"""
Runs inside GitHub Actions (see .github/workflows/publish.yml).

Looks in inbox/ for
  inbox/<year>/<name>.epub          a book dropped on the Admin page  -> converted into published/
  inbox/_commands/<name>.json       {"op":"remove","id":...} or {"op":"setYear","id":...,"year":...}
Everything it handles is deleted from inbox/. Results are written to published/status.json so the
Admin page can show them.
"""
import json
import sys
import time
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))
import booksCore  # noqa: E402

root = here.parent
published = root / "published"
inbox = root / "inbox"
published.mkdir(exist_ok=True)
if not (published / "library.json").exists():
    booksCore.writeJson(published / "library.json", {"format": 2, "updatedAt": time.time(), "books": []})

results = []


def note(name, ok, message):
    print(("OK   " if ok else "FAIL ") + name + " - " + message)
    results.append({"name": name, "ok": ok, "message": message, "at": int(time.time())})


# 1) commands (remove / change year), oldest first
for cmdFile in sorted((inbox / "_commands").glob("*.json")):
    try:
        cmd = json.loads(cmdFile.read_text(encoding="utf-8"))
        if cmd.get("op") == "remove":
            booksCore.removeBook(cmd["id"], published)
            note(cmd["id"], True, "removed")
        elif cmd.get("op") == "setYear":
            booksCore.setYear(cmd["id"], int(cmd["year"]), published)
            note(cmd["id"], True, f'moved to {int(cmd["year"])}')
        else:
            note(cmdFile.name, False, "unknown command")
    except Exception as e:  # keep going no matter what
        note(cmdFile.name, False, f"{type(e).__name__}: {e}")
    cmdFile.unlink(missing_ok=True)

# 2) new books
for epub in sorted(inbox.glob("*/*.epub")):
    year = int(epub.parent.name) if epub.parent.name.isdigit() else None
    try:
        booksCore.publishBook(epub, outDir=published, log=print, year=year)
        note(epub.name, True, "added to the library")
    except Exception as e:
        note(epub.name, False, f"{type(e).__name__}: {e}")
    epub.unlink(missing_ok=True)

if results:
    status = {"updatedAt": int(time.time()), "results": results[-20:]}
    (published / "status.json").write_text(json.dumps(status, indent=1), encoding="utf-8")
