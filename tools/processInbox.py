"""
Runs inside GitHub Actions (see .github/workflows/publish.yml).

Looks in inbox/ for
  inbox/<sectionId>/<name>.epub     a book dropped on the Admin page -> converted into published/
  inbox/_commands/<name>.json       {"op":"remove","id":...}
Everything it handles is deleted from inbox/. Results are written to published/status.json so the
Admin page can show them. Sections (names + order) live in published/library.json and are edited by
the Admin page directly; this script only keeps them intact.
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
libraryPath = published / "library.json"


def readLibrary():
    try:
        return json.loads(libraryPath.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"format": 2, "updatedAt": 0, "books": []}


start = readLibrary()
sections = start.get("sections")                       # None for an older library with no sections yet
sectionOf = {b["id"]: b.get("section") for b in start.get("books", [])}
results = []


def note(name, ok, message):
    print(("OK   " if ok else "FAIL ") + name + " - " + message)
    results.append({"name": name, "ok": ok, "message": message, "at": int(time.time())})


# 1) commands, oldest first
for cmdFile in sorted((inbox / "_commands").glob("*.json")):
    try:
        cmd = json.loads(cmdFile.read_text(encoding="utf-8"))
        if cmd.get("op") == "remove":
            booksCore.removeBook(cmd["id"], published)
            sectionOf.pop(cmd["id"], None)
            note(cmd["id"], True, "removed")
        else:
            note(cmdFile.name, False, "unknown command")
    except Exception as e:
        note(cmdFile.name, False, f"{type(e).__name__}: {e}")
    cmdFile.unlink(missing_ok=True)

# 2) new books. The folder name is the section id ("other" = no section; a bare year makes/uses a section of that name)
for epub in sorted(inbox.glob("*/*.epub")):
    folder = epub.parent.name
    try:
        entry = booksCore.publishBook(epub, outDir=published, log=print)
        if folder.isdigit():
            if sections is None:
                sections = []
            sid = "y" + folder
            if not any(s["id"] == sid for s in sections):
                sections.append({"id": sid, "name": folder})
            sectionOf[entry["id"]] = sid
        elif folder == "other":
            sectionOf[entry["id"]] = ""
        else:
            sectionOf[entry["id"]] = folder
        note(epub.name, True, "added to the library")
    except Exception as e:
        note(epub.name, False, f"{type(e).__name__}: {e}")
    epub.unlink(missing_ok=True)

# 3) put the sections back (the converter rewrites library.json without them)
lib = readLibrary()
if sections is not None:
    lib["sections"] = sections
for b in lib.get("books", []):
    if b["id"] in sectionOf and sectionOf[b["id"]] is not None:
        b["section"] = sectionOf[b["id"]]
if lib.get("books") is not None and (sections is not None or results):
    booksCore.writeJson(libraryPath, lib)

if results:
    status = {"updatedAt": int(time.time()), "results": results[-20:]}
    (published / "status.json").write_text(json.dumps(status, indent=1), encoding="utf-8")
