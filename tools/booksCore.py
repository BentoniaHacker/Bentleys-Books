"""
booksCore.py  -  the engine behind Bentley's Books Admin.

Turns an .epub into plain JSON that ANY reader (Python or JavaScript) can load,
keeping the book's own look: fonts, sizes, alignment, indents, spacing, small caps.

    published/
      library.json                 every book (title, author, year, cover ...)
      books/<bookId>/
        book.json                  metadata + chapter list + embedded fonts
        ch001.json ...             chapters as styled "blocks"
        cover.jpg|png, images/, fonts/

A block:
    {"type": "p"|"h1"|"h2"|"h3"|"quote"|"li"|"pre"|"hr"|"img",
     "runs": [["text", "bi", {"size":1.2,"family":"Garamond","sc":true,"raise":0.3}], ...],
     "style": {"size":1.0,"family":"...","align":"justify","indent":1.2,
               "mt":0,"mb":0,"ml":0,"mr":0,"lh":1.5},
     "marker": "•", "pageBreak": true}
All lengths are in multiples of the base font size, so a reader can scale freely.

Standard library only.
"""
import hashlib
import html as htmlLib
import io
import json
import os
import posixpath
import re
import shutil
import sys
import time
import zipfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote


# ================================================================ paths + tiny helpers
def configPath():
    return Path.home() / "BentleysBooks" / "config.json"


def publishedDir():
    """Where books are published. Order: env var, then the folder chosen in the admin app, then the default."""
    override = os.environ.get("BENTLEYS_BOOKS_DIR")
    if override:
        return Path(override)
    try:
        chosen = json.loads(configPath().read_text(encoding="utf-8")).get("publishDir")
        if chosen:
            return Path(chosen)
    except (OSError, ValueError):
        pass
    return Path.home() / "BentleysBooks" / "published"


def setPublishDir(path):
    """Remember a folder (e.g. the 'published' folder inside the GitHub Pages site) for the admin app."""
    configPath().parent.mkdir(parents=True, exist_ok=True)
    configPath().write_text(json.dumps({"publishDir": str(path)}), encoding="utf-8")


def localName(tag):
    return tag.rsplit("}", 1)[-1]


def findAll(root, name):
    return [e for e in root.iter() if isinstance(e.tag, str) and localName(e.tag) == name]


def resolvePath(baseDir, href):
    href = unquote(href.split("#")[0])
    return posixpath.normpath(posixpath.join(baseDir, href))


def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40] or "book"


def writeJson(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def readText(z, path):
    try:
        return z.read(path).decode("utf-8", errors="replace")
    except KeyError:
        return ""


# ================================================================ mini CSS engine
sizeWords = {"xx-small": 0.6, "x-small": 0.75, "small": 0.89, "medium": 1.0, "large": 1.2,
             "x-large": 1.5, "xx-large": 2.0}


def parseLen(val):
    """-> ("rel", n) (multiple of the element's own size) or ("abs", n) (multiple of base size)."""
    m = re.match(r"^(-?[\d.]+)\s*(em|ex|rem|px|pt|pc|in|cm|mm|%)?$", val.strip().lower())
    if not m:
        return None
    n, unit = float(m.group(1)), m.group(2) or "px"
    if unit == "em":
        return ("rel", n)
    if unit == "ex":
        return ("rel", n * 0.5)
    if unit == "rem":
        return ("abs", n)
    if unit == "%":
        return ("abs", n / 100 * 34)          # percent of a ~34em text column
    perPx = {"px": 1, "pt": 4 / 3, "pc": 16, "in": 96, "cm": 37.8, "mm": 3.78}[unit]
    return ("abs", n * perPx / 16)


def parseSize(val, parentSize):
    val = val.strip().lower()
    if val in sizeWords:
        return sizeWords[val]
    if val == "smaller":
        return parentSize / 1.2
    if val == "larger":
        return parentSize * 1.2
    m = re.match(r"^([\d.]+)\s*(em|rem|%|px|pt|ex)?$", val)
    if not m:
        return parentSize
    n, unit = float(m.group(1)), m.group(2) or "px"
    if unit == "em":
        return parentSize * n
    if unit == "ex":
        return parentSize * n * 0.5
    if unit == "%":
        return parentSize * n / 100
    if unit == "rem":
        return n
    return n * (4 / 3 if unit == "pt" else 1) / 16


def parseDecls(body):
    decls = {}
    for part in body.split(";"):
        if ":" in part:
            prop, val = part.split(":", 1)
            val = re.sub(r"!important", "", val, flags=re.I).strip()
            if prop.strip() and val:
                decls[prop.strip().lower()] = val
    return decls


def parseSelector(sel):
    sel = sel.strip()
    if not sel or any(ch in sel for ch in ":[+~"):
        return None
    chain, comb = [], " "
    for part in re.findall(r">|[^\s>]+", sel):
        if part == ">":
            comb = ">"
            continue
        m = re.match(r"^([a-zA-Z0-9*]*)((?:[.#][\w-]+)*)$", part)
        if not m:
            return None
        ids = re.findall(r"#([\w-]+)", m.group(2))
        chain.append((comb, m.group(1).lower() or "*", set(re.findall(r"\.([\w-]+)", m.group(2))),
                      ids[0] if ids else None))
        comb = " "
    return chain


def specificity(chain):
    return sum((100 if c[3] else 0) + 10 * len(c[2]) + (1 if c[1] != "*" else 0) for c in chain)


ruleCounter = [0]


def parseCss(text, cssDir, fonts):
    """Returns a list of rules. @font-face blocks are collected into `fonts`."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    rules, i, n = [], 0, len(text)
    while i < n:
        j = text.find("{", i)
        if j < 0:
            break
        prelude = re.sub(r"@(?:import|charset|namespace)[^;]*;", "", text[i:j]).strip()
        depth, k = 1, j + 1
        while k < n and depth:
            depth += (text[k] == "{") - (text[k] == "}")
            k += 1
        body, i = text[j + 1:k - 1], k
        if prelude.startswith("@"):
            if prelude.startswith("@font-face"):
                d = parseDecls(body)
                url = re.search(r"url\(\s*[\"']?([^)\"']+)", d.get("src", ""))
                if url and d.get("font-family") and not url.group(1).startswith("data:"):
                    fonts.append({"family": d["font-family"].strip("'\" "), "path": resolvePath(cssDir, url.group(1)),
                                  "weight": d.get("font-weight", "normal"), "style": d.get("font-style", "normal")})
            continue
        decls = parseDecls(body)
        for sel in prelude.split(","):
            chain = parseSelector(sel)
            if chain:
                ruleCounter[0] += 1
                rules.append({"chain": chain, "spec": specificity(chain), "order": ruleCounter[0], "decls": decls})
    return rules


def compoundMatches(comp, el):
    _, tag, classes, elId = comp
    return (tag == "*" or tag == el["tag"]) and classes <= el["classes"] and (elId is None or elId == el["id"])


def chainMatches(chain, stack):
    def rec(ci, si):
        if not compoundMatches(chain[ci], stack[si]):
            return False
        if ci == 0:
            return True
        if chain[ci][0] == ">":
            return si > 0 and rec(ci - 1, si - 1)
        return any(rec(ci - 1, k) for k in range(si - 1, -1, -1))
    return rec(len(chain) - 1, len(stack) - 1)


uaCss = {
    "h1": "font-size:2em;font-weight:bold;margin-top:.67em;margin-bottom:.67em",
    "h2": "font-size:1.5em;font-weight:bold;margin-top:.83em;margin-bottom:.83em",
    "h3": "font-size:1.17em;font-weight:bold;margin-top:1em;margin-bottom:1em",
    "h4": "font-weight:bold;margin-top:1.33em;margin-bottom:1.33em",
    "h5": "font-size:.83em;font-weight:bold;margin-top:1.67em;margin-bottom:1.67em",
    "h6": "font-size:.67em;font-weight:bold;margin-top:2.33em;margin-bottom:2.33em",
    "p": "margin-top:1em;margin-bottom:1em",
    "blockquote": "margin:1em 2.5em",
    "figure": "margin:1em 2.5em",
    "ul": "margin-top:1em;margin-bottom:1em;padding-left:2.5em",
    "ol": "margin-top:1em;margin-bottom:1em;padding-left:2.5em",
    "dd": "margin-left:2.5em",
    "pre": "font-family:monospace;margin-top:1em;margin-bottom:1em",
    "b": "font-weight:bold", "strong": "font-weight:bold", "th": "font-weight:bold;text-align:center",
    "i": "font-style:italic", "em": "font-style:italic", "cite": "font-style:italic",
    "dfn": "font-style:italic", "var": "font-style:italic",
    "code": "font-family:monospace", "kbd": "font-family:monospace", "samp": "font-family:monospace",
    "tt": "font-family:monospace",
    "small": "font-size:.83em", "big": "font-size:1.17em",
    "sup": "font-size:.75em;vertical-align:super", "sub": "font-size:.75em;vertical-align:sub",
    "center": "text-align:center",
    "head": "display:none", "script": "display:none", "style": "display:none", "title": "display:none",
}
uaRules = {tag: parseDecls(css) for tag, css in uaCss.items()}

blockTags = {"p", "div", "section", "article", "aside", "header", "footer", "nav", "main", "figure",
             "figcaption", "blockquote", "ul", "ol", "li", "dl", "dt", "dd", "pre", "table", "tr",
             "h1", "h2", "h3", "h4", "h5", "h6", "body", "address", "center"}
voidTags = {"br", "img", "hr", "meta", "link", "input", "source", "wbr", "col", "area", "base", "image"}
inheritedKeys = ("size", "family", "bold", "italic", "sc", "align", "indent", "lh", "upper", "hidden",
                 "raise", "ml", "mr", "ws")


def rootStyle():
    return {"size": 1.0, "family": "", "bold": False, "italic": False, "sc": False, "align": "left",
            "indent": 0.0, "lh": 0.0, "upper": False, "hidden": False, "raise": 0.0, "ml": 0.0, "mr": 0.0,
            "ws": False, "float": "", "w": 0.0}


def inheritStyle(parent):
    s = {k: parent[k] for k in inheritedKeys}
    s.update({"mt": 0.0, "mb": 0.0, "pageBreak": False, "omt": None, "omb": None, "oml": None,
              "omr": None, "opl": None, "opr": None, "oindent": None, "pbAfter": False,
              "float": "", "ow": None, "w": 0.0})
    return s


def applyDecls(s, decls, parentSize):
    if "font-size" in decls:
        s["size"] = parseSize(decls["font-size"], parentSize)
    for prop, val in decls.items():
        v = val.lower()
        if prop == "font-family":
            s["family"] = val
        elif prop == "font-weight":
            s["bold"] = v in ("bold", "bolder") or (v.isdigit() and int(v) >= 600)
        elif prop == "font-style":
            s["italic"] = v in ("italic", "oblique")
        elif prop in ("font-variant", "font-variant-caps"):
            s["sc"] = "small-caps" in v
        elif prop == "text-align":
            s["align"] = {"left": "left", "start": "left", "right": "right", "end": "right",
                          "center": "center", "justify": "justify"}.get(v, s["align"])
        elif prop == "text-indent":
            s["oindent"] = parseLen(v)
        elif prop == "line-height":
            m = re.match(r"^([\d.]+)(em|%|px|pt)?$", v)
            if m:
                n, u = float(m.group(1)), m.group(2)
                s["lh"] = n if not u or u == "em" else n / 100 if u == "%" else 0.0
        elif prop == "text-transform":
            s["upper"] = v == "uppercase"
        elif prop == "display":
            if v == "none":
                s["hidden"] = True
        elif prop == "white-space":
            s["ws"] = v in ("pre", "pre-wrap", "break-spaces")
        elif prop in ("page-break-after", "break-after"):
            s["pbAfter"] = v in ("always", "page", "left", "right")
        elif prop == "float":
            s["float"] = v if v in ("left", "right") else ""
        elif prop == "width":
            s["ow"] = parseLen(v)
        elif prop in ("page-break-before", "break-before"):
            s["pageBreak"] = v in ("always", "page", "left", "right")
        elif prop == "vertical-align":
            s["raise"] = 0.35 if v in ("super", "text-top") else -0.15 if v in ("sub", "text-bottom") else 0.0
        elif prop == "margin":
            p = [parseLen(x) for x in v.split()[:4]]
            if p and all(p):
                top, right, bottom, left = {1: (0, 0, 0, 0), 2: (0, 1, 0, 1), 3: (0, 1, 2, 1), 4: (0, 1, 2, 3)}[len(p)]
                s["omt"], s["omr"], s["omb"], s["oml"] = p[top], p[right], p[bottom], p[left]
        elif prop in ("margin-top", "margin-bottom", "margin-left", "margin-right",
                      "padding-left", "padding-right"):
            key = {"margin-top": "omt", "margin-bottom": "omb", "margin-left": "oml", "margin-right": "omr",
                   "padding-left": "opl", "padding-right": "opr"}[prop]
            s[key] = parseLen(v) or ("abs", 0.0)


def finalizeStyle(s, parent):
    size = s["size"]

    def r(t):
        return 0.0 if t is None else (t[1] * size if t[0] == "rel" else t[1])
    s["mt"], s["mb"] = r(s["omt"]), r(s["omb"])
    s["ml"] = parent["ml"] + r(s["oml"]) + r(s["opl"])
    s["mr"] = parent["mr"] + r(s["omr"]) + r(s["opr"])
    if s["oindent"] is not None:
        s["indent"] = r(s["oindent"])
    s["w"] = r(s["ow"]) if s["ow"] and s["ow"][0] == "rel" else (s["ow"][1] if s["ow"] and s["ow"][1] < 34 else 0.0)


# ================================================================ chapter HTML -> styled blocks
class ChapterParser(HTMLParser):
    def __init__(self, chapterDir, mapImage, rules):
        super().__init__(convert_charrefs=True)
        self.chapterDir, self.mapImage, self.rules = chapterDir, mapImage, rules
        self.stack = [{"tag": "#root", "classes": set(), "id": None, "style": rootStyle(), "block": True}]
        self.blocks, self.runs = [], []
        self.curBlock, self.curKind = None, "p"
        self.lists, self.pendingMarker, self.pendingBreak = [], None, False

    # ---- element bookkeeping
    def makeElement(self, tag, attrs):
        parent = self.stack[-1]["style"]
        s = inheritStyle(parent)
        el = {"tag": tag, "classes": set(attrs.get("class", "").split()), "id": attrs.get("id"),
              "style": s, "block": tag in blockTags}
        applyDecls(s, uaRules.get(tag, {}), parent["size"])
        trial = self.stack + [el]
        matched = [r for r in self.rules if chainMatches(r["chain"], trial)]
        for rule in sorted(matched, key=lambda r: (r["spec"], r["order"])):
            applyDecls(s, rule["decls"], parent["size"])
        if attrs.get("style"):
            applyDecls(s, parseDecls(attrs["style"]), parent["size"])
        finalizeStyle(s, parent)
        return el

    def nearestBlock(self):
        for el in reversed(self.stack):
            if el["block"]:
                return el
        return self.stack[0]

    def kindFor(self, bel):
        tag = bel["tag"]
        if tag in ("h1", "h2", "h3"):
            return tag
        if tag in ("h4", "h5", "h6"):
            return "h3"
        tags = [e["tag"] for e in self.stack]
        if tag == "pre" or "pre" in tags:
            return "pre"
        if tag == "li" or "li" in tags:
            return "li"
        return "quote" if "blockquote" in tags else "p"

    def ensureBlock(self):
        if not self.runs:
            self.curBlock = self.nearestBlock()
            self.curKind = self.kindFor(self.curBlock)

    # ---- parser callbacks
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in voidTags:
            self.handleVoid(tag, attrs)
            return
        el = self.makeElement(tag, attrs)
        self.stack.append(el)
        if tag in ("td", "th") and self.runs:
            self.runs.append(["   ", ""])
        if tag in ("ul", "ol"):
            self.flush()
            self.lists.append({"tag": tag, "n": 0})
        if el["block"]:
            self.flush()
            if el["style"]["pageBreak"]:
                self.pendingBreak = True
            if tag == "li":
                if self.lists:
                    self.lists[-1]["n"] += 1
                    self.pendingMarker = "•" if self.lists[-1]["tag"] == "ul" else f'{self.lists[-1]["n"]}.'
                else:
                    self.pendingMarker = "•"

    def handleVoid(self, tag, attrs):
        s = self.stack[-1]["style"]
        if s["hidden"]:
            return
        if tag == "br":
            self.ensureBlock()
            self.runs.append(["\n", ""])
        elif tag == "hr":
            self.flush()
            self.blocks.append({"type": "hr", "style": {"mt": 0.8, "mb": 0.8}})
        elif tag in ("img", "image"):
            src = attrs.get("src") or attrs.get("xlink:href") or attrs.get("href")
            if src:
                self.flush()
                mapped = self.mapImage(resolvePath(self.chapterDir, src))
                if mapped:
                    holder = next((e["style"] for e in reversed(self.stack) if e["style"]["float"] or e["style"]["w"]), None)
                    bst = self.nearestBlock()["style"]
                    block = {"type": "img", "src": mapped, "alt": attrs.get("alt", ""),
                             "style": {"mt": 0.5, "mb": 0.5, "align": bst["align"]}}
                    if holder:
                        block["style"].update({"w": round(holder["w"], 3), "mt": round(holder["mt"], 3),
                                               "mb": round(holder["mb"], 3), "ml": round(holder["ml"], 3),
                                               "mr": round(holder["mr"], 3)})
                        if holder["float"]:
                            block["float"] = holder["float"]
                    if self.pendingBreak:
                        block["pageBreak"], self.pendingBreak = True, False
                    self.blocks.append(block)

    def handle_endtag(self, tag):
        if tag in voidTags or not any(e["tag"] == tag for e in self.stack[1:]):
            return
        while len(self.stack) > 1:
            el = self.stack.pop()
            if el["block"]:
                self.flush()
                if el["style"]["pbAfter"] and self.blocks:
                    self.blocks[-1]["breakAfter"] = True
            if el["tag"] in ("ul", "ol") and self.lists:
                self.lists.pop()
            if el["tag"] == tag:
                break

    def handle_data(self, data):
        s = self.stack[-1]["style"]
        if s["hidden"]:
            return
        pre = s["ws"] or any(e["tag"] == "pre" for e in self.stack)
        text = (data if pre else re.sub(r"\s+", " ", data)).replace("\ufffc", "").replace("\r", "")
        if not text:
            return
        if not self.runs and not text.strip() and not (s["ws"] and "\n" not in text):
            return
        self.ensureBlock()
        if s["upper"]:
            text = text.upper()
        bs = self.curBlock["style"]
        extra = {}
        if abs(s["size"] - bs["size"]) > 0.005:
            extra["size"] = round(s["size"], 3)
        if s["family"] != bs["family"]:
            extra["family"] = s["family"]
        if s["sc"]:
            extra["sc"] = True
        if s["raise"]:
            extra["raise"] = s["raise"]
        flags = ("b" if s["bold"] else "") + ("i" if s["italic"] else "")
        self.runs.append([text, flags, extra] if extra else [text, flags])

    # ---- turn pending runs into a block
    def flush(self):
        runs, bel, kind = self.runs, self.curBlock, self.curKind
        self.runs, self.curBlock = [], None
        keep = kind == "pre" or (bel is not None and bel["style"]["ws"])
        merged = []
        for run in runs:
            text = run[0]
            if merged and not keep and merged[-1][0][-1:] in (" ", "\n"):
                text = text.lstrip(" ")
            if not text:
                continue
            if merged and merged[-1][1:] == run[1:]:
                merged[-1][0] += text
            else:
                merged.append([text] + run[1:])
        if merged:
            if keep:
                merged[-1][0] = merged[-1][0].rstrip("\n")
            else:
                merged[0][0] = merged[0][0].lstrip()
                merged[-1][0] = merged[-1][0].rstrip()
        merged = [r for r in merged if r[0]]
        if not merged or bel is None:
            return
        st = bel["style"]
        block = {"type": kind, "runs": merged,
                 "style": {"size": round(st["size"], 3), "family": st["family"], "align": st["align"],
                           "indent": round(st["indent"], 3), "mt": round(st["mt"], 3), "mb": round(st["mb"], 3),
                           "ml": round(st["ml"], 3), "mr": round(st["mr"], 3), "lh": round(st["lh"], 3),
                           "ws": "pre" if st["ws"] else ""}}
        if kind == "li" and self.pendingMarker:
            block["marker"], self.pendingMarker = self.pendingMarker, None
        if self.pendingBreak or st["pageBreak"]:
            block["pageBreak"], self.pendingBreak = True, False
        self.blocks.append(block)


# ================================================================ pictures
def jpegSize(data):
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xC0, 0xC1, 0xC2):
            return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
        if marker == 0xD8 or marker == 0x01 or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        i += 2 + int.from_bytes(data[i + 2:i + 4], "big")
    return None


def prepareImage(data, ext, maxSide=1500):
    """JPEG and friends -> PNG, so the reader can show them with nothing extra installed.
    Uses Pillow if you have it, otherwise the sips tool that ships with macOS."""
    if ext in (".png", ".gif", ".svg"):
        return data, ext
    try:
        from PIL import Image, ImageOps
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
        im.thumbnail((maxSide, maxSide))
        if im.mode not in ("RGB", "RGBA", "L"):
            im = im.convert("RGB")
        out = io.BytesIO()
        im.save(out, "PNG")
        return out.getvalue(), ".png"
    except ImportError:
        pass
    except Exception:
        return data, ext
    if sys.platform == "darwin" and shutil.which("sips"):
        try:
            import subprocess
            import tempfile
            with tempfile.TemporaryDirectory() as folder:
                src, dst = Path(folder) / ("in" + (ext or ".jpg")), Path(folder) / "out.png"
                src.write_bytes(data)
                cmd = ["sips", "-s", "format", "png"]
                size = jpegSize(data) if ext in (".jpg", ".jpeg") else None
                if size and max(size) > maxSide:
                    cmd += ["--resampleHeightWidthMax", str(maxSide)]
                subprocess.run(cmd + [str(src), "--out", str(dst)], check=True, capture_output=True, timeout=90)
                return dst.read_bytes(), ".png"
        except Exception:
            pass
    return data, ext


# ================================================================ reading the EPUB map
def findCover(opf, manifest):
    for item in manifest.values():
        if "cover-image" in item["props"].split():
            return item
    for meta in findAll(opf, "meta"):
        if meta.get("name") == "cover" and meta.get("content") in manifest:
            return manifest[meta.get("content")]
    for key, item in manifest.items():
        if item["type"].startswith("image/") and "cover" in (key + item["href"]).lower():
            return item
    return None


def readToc(z, manifest):
    titles = {}

    def add(path, label):
        label = re.sub(r"<[^>]+>", "", label)
        label = re.sub(r"\s+", " ", htmlLib.unescape(label)).strip()
        if label and path not in titles:
            titles[path] = label

    for item in manifest.values():
        if "nav" in item["props"].split():
            base, text = posixpath.dirname(item["href"]), readText(z, item["href"])
            m = re.search(r'<nav[^>]*epub:type="toc"[^>]*>(.*?)</nav>', text, re.S)
            for href, label in re.findall(r'<a\b[^>]*href="([^"]+)"[^>]*>(.*?)</a>', m.group(1) if m else text, re.S):
                add(resolvePath(base, href), label)
    for item in manifest.values():
        if item["type"] == "application/x-dtbncx+xml":
            base, text = posixpath.dirname(item["href"]), readText(z, item["href"])
            for label, src in re.findall(r'<navPoint\b.*?<text>(.*?)</text>.*?<content[^>]*src="([^"]+)"', text, re.S):
                add(resolvePath(base, src), label)
    return titles


# ================================================================ the main event
def publishBook(epubPath, outDir=None, log=print, year=None):
    """Parse one EPUB and publish it to the shelf, filed under `year`."""
    outDir = Path(outDir) if outDir else publishedDir()
    epubPath = Path(epubPath)
    year = int(year) if year else time.localtime().tm_year
    log(f"Opening {epubPath.name}...")
    raw = epubPath.read_bytes()
    try:
        z = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        raise ValueError("That doesn't look like a real EPUB (it isn't a zip file).")

    with z:
        names = set(z.namelist())
        if "META-INF/container.xml" not in names:
            raise ValueError("This EPUB has no container.xml, so I can't find the book inside.")
        container = ET.fromstring(z.read("META-INF/container.xml"))
        opfPath = findAll(container, "rootfile")[0].get("full-path")
        opfDir = posixpath.dirname(opfPath)
        opf = ET.fromstring(z.read(opfPath))

        titleEls = [e for e in findAll(opf, "title") if (e.text or "").strip()]
        title = titleEls[0].text.strip() if titleEls else epubPath.stem
        authors = [e.text.strip() for e in findAll(opf, "creator") if (e.text or "").strip()]
        author = ", ".join(authors) or "Unknown author"
        langEls = findAll(opf, "language")
        language = (langEls[0].text or "").strip() if langEls else ""
        descEls = findAll(opf, "description")
        description = re.sub(r"<[^>]+>", "", htmlLib.unescape(descEls[0].text or "")).strip() if descEls else ""
        log(f'Found "{title}" by {author}')

        manifest = {}
        for item in findAll(opf, "item"):
            manifest[item.get("id")] = {"href": resolvePath(opfDir, item.get("href", "")),
                                        "type": item.get("media-type", ""), "props": item.get("properties", "")}
        spine = [i.get("idref") for i in findAll(opf, "itemref")]
        tocTitles = readToc(z, manifest)

        bookId = slugify(title) + "-" + hashlib.sha1(raw).hexdigest()[:6]
        booksDir = outDir / "books"
        tmpDir, finalDir = booksDir / (".tmp-" + bookId), booksDir / bookId
        if tmpDir.exists():
            shutil.rmtree(tmpDir)
        (tmpDir / "images").mkdir(parents=True)

        imageMap = {}

        def mapImage(zipPath):
            if zipPath not in names:
                return None
            if zipPath not in imageMap:
                data, ext = prepareImage(z.read(zipPath), Path(zipPath).suffix.lower())
                flat = os.path.splitext(re.sub(r"[^A-Za-z0-9._-]", "_", zipPath))[0] + ext
                (tmpDir / "images" / flat).write_bytes(data)
                imageMap[zipPath] = "images/" + flat
            return imageMap[zipPath]

        # ---- stylesheets (cached per file, so every chapter shares the book's look)
        fontFaces, cssCache = [], {}

        def rulesForChapter(htmlText, chapterPath):
            chapterDir = posixpath.dirname(chapterPath)
            found = []
            for tag in re.findall(r"<link\b[^>]*>", htmlText, re.I):
                if "stylesheet" in tag.lower():
                    href = re.search(r"href=[\"']([^\"']+)", tag)
                    if href:
                        path = resolvePath(chapterDir, href.group(1))
                        if path not in cssCache:
                            cssCache[path] = parseCss(readText(z, path), posixpath.dirname(path), fontFaces)
                        found += cssCache[path]
            for css in re.findall(r"<style\b[^>]*>(.*?)</style>", htmlText, re.S | re.I):
                found += parseCss(css, chapterDir, fontFaces)
            return found

        chapters, totalWords = [], 0
        for idref in spine:
            item = manifest.get(idref)
            if not item or ("html" not in item["type"] and "xml" not in item["type"]):
                continue
            htmlText = readText(z, item["href"])
            parser = ChapterParser(posixpath.dirname(item["href"]), mapImage, rulesForChapter(htmlText, item["href"]))
            parser.feed(htmlText)
            parser.close()
            parser.flush()
            blocks = parser.blocks
            if not blocks:
                continue
            chTitle = tocTitles.get(item["href"])
            if not chTitle:
                heads = [b for b in blocks if b["type"] in ("h1", "h2")]
                chTitle = "".join(r[0] for r in heads[0]["runs"]).strip()[:80] if heads else ""
            if not chTitle and (all(b["type"] == "img" for b in blocks) or "cover" in (idref + item["href"]).lower()) \
                    and not chapters:
                chTitle = "Cover"
            chTitle = chTitle or f"Section {len(chapters) + 1}"
            words = sum(len("".join(r[0] for r in b["runs"]).split()) for b in blocks if "runs" in b)
            totalWords += words
            fileName = f"ch{len(chapters) + 1:03d}.json"
            writeJson(tmpDir / fileName, {"index": len(chapters), "title": chTitle, "blocks": blocks})
            chapters.append({"title": chTitle, "file": fileName, "words": words})
            log(f"  chapter {len(chapters)}: {chTitle}")

        if not chapters:
            shutil.rmtree(tmpDir, ignore_errors=True)
            raise ValueError("I couldn't find any readable chapters. This book may be DRM-protected.")

        # ---- embedded fonts (kept for the web version; the Python reader maps them to installed fonts)
        fonts, seen = [], set()
        for f in fontFaces:
            if f["path"] in names and f["path"] not in seen:
                seen.add(f["path"])
                flat = re.sub(r"[^A-Za-z0-9._-]", "_", f["path"])
                (tmpDir / "fonts").mkdir(exist_ok=True)
                (tmpDir / "fonts" / flat).write_bytes(z.read(f["path"]))
                fonts.append({"family": f["family"], "file": "fonts/" + flat, "weight": f["weight"], "style": f["style"]})

        coverRel = None
        coverItem = findCover(opf, manifest)
        if coverItem and coverItem["href"] in names:
            data, ext = prepareImage(z.read(coverItem["href"]), Path(coverItem["href"]).suffix.lower() or ".jpg")
            coverRel = "cover" + ext
            (tmpDir / coverRel).write_bytes(data)
            log("Grabbed the cover")

        writeJson(tmpDir / "book.json", {
            "id": bookId, "title": title, "author": author, "language": language, "description": description,
            "year": year, "cover": coverRel, "wordCount": totalWords, "chapters": chapters, "fonts": fonts})
        if finalDir.exists():
            shutil.rmtree(finalDir)
        os.replace(tmpDir, finalDir)

    entry = {"id": bookId, "title": title, "author": author, "year": year, "cover": coverRel,
             "chapterCount": len(chapters), "wordCount": totalWords, "addedOn": int(time.time())}
    books = [b for b in listBooks(outDir) if b["id"] != bookId]
    writeJson(outDir / "library.json", {"format": 2, "updatedAt": time.time(), "books": [entry] + books})
    log(f'Shelved "{title}" under {year}')
    return entry


def listBooks(outDir=None):
    path = (Path(outDir) if outDir else publishedDir()) / "library.json"
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("books", [])
    except (OSError, ValueError):
        return []


def removeBook(bookId, outDir=None):
    outDir = Path(outDir) if outDir else publishedDir()
    shutil.rmtree(outDir / "books" / bookId, ignore_errors=True)
    books = [b for b in listBooks(outDir) if b["id"] != bookId]
    writeJson(outDir / "library.json", {"format": 2, "updatedAt": time.time(), "books": books})


def setYear(bookId, year, outDir=None):
    outDir = Path(outDir) if outDir else publishedDir()
    books = listBooks(outDir)
    for b in books:
        if b["id"] == bookId:
            b["year"] = int(year)
    writeJson(outDir / "library.json", {"format": 2, "updatedAt": time.time(), "books": books})
    bookPath = outDir / "books" / bookId / "book.json"
    try:
        info = json.loads(bookPath.read_text(encoding="utf-8"))
        info["year"] = int(year)
        writeJson(bookPath, info)
    except (OSError, ValueError):
        pass
