"""Which titles are real articles?

Every Wikipedia has its main page and pages like Special:Search or File:x.jpg, with
names in its own language (Spezial:, خاص:, 特別:...). We ask each wiki for its list of
namespace names once and keep it, then drop any title that starts with one of them.
"""
from .common import LANGS, get, log, read_json, write_json

EXTRA = {"-", "Undefined", "undefined", "Null"}


def load():
    cached = read_json("namespaces.json", {})
    changed = False
    for lang in LANGS:
        if lang in cached:
            continue
        r = get(f"https://{lang}.wikipedia.org/w/api.php", params={
            "action": "query", "meta": "siteinfo", "siprop": "general|namespaces|namespacealiases",
            "format": "json", "formatversion": "2"})
        q = r.json()["query"]
        prefixes = set()
        for ns in q["namespaces"].values():
            if ns["id"] != 0:
                for name in (ns.get("name"), ns.get("canonical")):
                    if name:
                        prefixes.add(name.replace(" ", "_"))
        for alias in q.get("namespacealiases", []):
            if alias["id"] != 0:
                prefixes.add(alias["alias"].replace(" ", "_"))
        cached[lang] = {"main": q["general"]["mainpage"].replace(" ", "_"), "prefixes": sorted(prefixes)}
        changed = True
        log(f"namespaces {lang}: {len(prefixes)} prefixes, main page {cached[lang]['main']}")
    if changed:
        write_json("namespaces.json", cached)
    return cached


def is_article(lang, title, ns):
    if not title or title in EXTRA or title == ns[lang]["main"]:
        return False
    if title[0].isalpha() and title[0].islower():
        return False                  # Wikipedia capitalises every article title, so this is not one
    head, sep, _ = title.partition(":")
    if sep and (head in ns[lang]["_set"] or head.lower() in ns[lang]["_set"]):
        return False
    return True


def prepare(ns):
    for lang in ns:
        ns[lang]["_set"] = set(ns[lang]["prefixes"]) | {p.lower() for p in ns[lang]["prefixes"]}
    return ns
