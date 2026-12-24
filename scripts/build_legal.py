#!/usr/bin/env python3
"""Build the website's Terms and Privacy pages from legal/*.md.

Sources: legal/terms-en.md, legal/terms-th.md, legal/privacy-en.md, legal/privacy-th.md.
Output: web/terms/index.html, web/privacy/index.html and the same files under
site/public/ (the copy Cloudflare Pages serves). The page shell (head, nav,
footer, scripts) is taken from the current web/privacy/index.html, so both pages
always match the rest of the site.

Needs the "markdown" package (pip install markdown). Run from the repo root:
    python3 scripts/build_legal.py
"""
import html
import pathlib
import re
import sys

import markdown

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHELL = ROOT / "web" / "privacy" / "index.html"

PAGES = {
    "terms": {
        "title": "Terms of service",
        "desc": "The terms that apply when your business uses ThuraGirl.",
        "h1_en": "Terms of service",
        "h1_th": '<span class="nw">ข้อกำหนด</span><span class="nw">การใช้บริการ</span>',
        "lead_en": "The agreement between your business and ThuraGirl.",
        "lead_th": "ข้อตกลงระหว่างธุรกิจของคุณกับธุระเกิร์ล",
    },
    "privacy": {
        "title": "Privacy",
        "desc": "How ThuraGirl collects, uses and protects personal data, on the website and in the app.",
        "h1_en": "Your privacy",
        "h1_th": '<span class="nw">ความเป็นส่วนตัว</span><span class="nw">ของคุณ</span>',
        "lead_en": "How ThuraGirl collects, uses and protects personal data, on the website and in the app.",
        "lead_th": "ธุระเกิร์ลเก็บ ใช้ และคุ้มครองข้อมูลส่วนบุคคลอย่างไร ทั้งบนเว็บไซต์และในแอป",
    },
}

STYLE = (
    "<style>"
    "html .prose.legal h2{font-size:clamp(21px,2.2vw,26px);margin:40px 0 8px;letter-spacing:-.02em}"
    ".legal p{font-size:17px;margin-top:10px}"
    ".legal .up{color:var(--mute);font-size:15px;margin:0 0 8px}"
    ".legal a{color:var(--deep);font-weight:600;overflow-wrap:anywhere}"
    ".legal ul,.legal ol{margin:10px 0 0;padding-left:1.3em}"
    ".legal li{font-size:17px;margin-top:6px}"
    ".legal .tw{margin-top:14px;overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:14px;background:var(--paper)}"
    ".legal table{border-collapse:collapse;width:100%;min-width:520px;font-size:15px;line-height:1.5}"
    ".legal th,.legal td{text-align:left;vertical-align:top;padding:10px 14px;border-top:1px solid var(--line)}"
    ".legal thead th{border-top:0;background:var(--soft);font-weight:700}"
    "@media (max-width:640px){.legal .tw{overflow:visible}.legal table{min-width:0}.legal thead{display:none}"
    ".legal tr,.legal td{display:block}.legal tr{padding:12px 14px;border-top:1px solid var(--line)}.legal tbody tr:first-child{border-top:0}"
    ".legal td{border:0;padding:2px 0}.legal td:first-child{font-weight:700;font-size:16px;padding-bottom:4px}"
    ".legal td[data-label]:not(:first-child)::before{content:attr(data-label);display:block;color:var(--mute);font-size:13px;margin-top:4px}}"
    ".legal mark.todo{background:#FFE7A8;color:var(--ink);border-radius:4px;padding:0 4px}"
    "</style>"
)

EMAIL = re.compile(r"(?<![\w.:/@>\"])([a-z0-9._-]+@thuragirl\.com)(?![^<]*</a>)")


def label_cells(m: re.Match) -> str:
    """Wrap a table for scrolling and give each cell its column name, so phones can stack rows."""
    t = m.group(0)
    heads = [re.sub(r"<[^>]+>", "", x) for x in re.findall(r"<th[^>]*>(.*?)</th>", t, flags=re.S)]

    def row(r: re.Match) -> str:
        i = iter(heads)
        return re.sub(r"<td([^>]*)>", lambda c: f'<td{c.group(1)} data-label="{html.escape(next(i, ""))}">', r.group(0))

    t = re.sub(r"<tr>.*?</tr>", row, t, flags=re.S)
    return f'<div class="tw">{t}</div>'


def render(md_text: str, lang: str) -> tuple[str, str]:
    """Return (version line HTML, body HTML) for one language."""
    lines = md_text.strip().split("\n")
    assert lines[0].startswith("# "), "first line must be the document title"
    version = lines[2].strip()
    # Drop the drafting note "(draft ..., not published)" / "(ร่าง ... ยังไม่เผยแพร่)".
    version = re.sub(r"\s*\((?:draft|ร่าง)[^)]*\)", "", version)
    body_md = "\n".join(lines[3:])
    # Notes to ourselves (<!-- ... -->) stay in the source, never on the page.
    body_md = re.sub(r"<!--.*?-->\n?", "", body_md, flags=re.S)
    md = markdown.Markdown(extensions=["tables", "sane_lists"])
    body = md.convert(body_md)
    version_html = markdown.markdown(version)[3:-4]  # strip <p></p>

    def fix(h: str) -> str:
        h = re.sub(r"<strong>\[((?:TO FILL|กรอก)[^\]]*)\]</strong>", r'<mark class="todo">[\1]</mark>', h)
        h = re.sub(r"<table>.*?</table>", label_cells, h, flags=re.S)
        h = EMAIL.sub(r'<a href="mailto:\1">\1</a>', h)
        h = h.replace("www.pdpc.or.th", '<a href="https://www.pdpc.or.th" rel="noopener" target="_blank">www.pdpc.or.th</a>')
        h = h.replace("LINE Official Account @thuragirl", '<a href="https://line.me/R/ti/p/@thuragirl" rel="noopener" target="_blank">LINE Official Account @thuragirl</a>')
        if lang == "en":
            h = h.replace("in Cookie settings,", 'in <a href="#cookie-settings" data-cookies>Cookie settings</a>,', 1)
        else:
            h = h.replace('ที่ลิงก์ "ตั้งค่าคุกกี้"', 'ที่ลิงก์ "<a href="#cookie-settings" data-cookies>ตั้งค่าคุกกี้</a>"', 1)
        return h

    return fix(version_html), fix(body)


def build(name: str, shell: str) -> str:
    p = PAGES[name]
    v_en, b_en = render((ROOT / "legal" / f"{name}-en.md").read_text(), "en")
    v_th, b_th = render((ROOT / "legal" / f"{name}-th.md").read_text(), "th")

    head, rest = shell.split('<main id="main">', 1)
    _, tail = rest.split("</main>", 1)
    url = f"https://thuragirl.com/{name}/"
    title = f"{p['title']} · ThuraGirl"
    head = re.sub(r"<title>.*?</title>", f"<title>{html.escape(title)}</title>", head, count=1)
    head = re.sub(r'(<meta name="description" content=")[^"]*', r"\g<1>" + p["desc"], head, count=1)
    head = re.sub(r'(<meta property="og:description" content=")[^"]*', r"\g<1>" + p["desc"], head, count=1)
    head = re.sub(r'(<meta property="og:title" content=")[^"]*', r"\g<1>" + title, head, count=1)
    head = re.sub(r'(<link rel="canonical" href=")[^"]*', r"\g<1>" + url, head, count=1)
    head = re.sub(r'(<meta property="og:url" content=")[^"]*', r"\g<1>" + url, head, count=1)

    main = (
        '<main id="main">\n'
        + STYLE
        + '<section class="sub-hero"><div class="sub-card"><i class="blob b1"></i><i class="blob b2"></i>\n'
        + f'  <h1><span class="en">{p["h1_en"]}</span><span class="th">{p["h1_th"]}</span></h1>'
        + f'<p class="lead"><span class="en">{p["lead_en"]}</span><span class="th">{p["lead_th"]}</span></p></div></section>\n'
        + '<section class="wrap" style="padding-bottom:clamp(80px,10vw,140px)"><div class="prose legal">\n'
        + f'  <div class="en" lang="en"><p class="up">{v_en}</p>\n{b_en}\n  </div>\n'
        + f'  <div class="th" lang="th"><p class="up">{v_th}</p>\n{b_th}\n  </div>\n'
        + "</div></section>\n"
        + "</main>"
    )
    return head + main + tail


def main() -> int:
    shell = SHELL.read_text()
    out = {name: build(name, shell) for name in PAGES}
    for base in ("web", "site/public"):
        for name, page in out.items():
            f = ROOT / base / name / "index.html"
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(page)
            print("wrote", f.relative_to(ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
