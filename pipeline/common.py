"""Settings and small helpers shared by every pipeline step."""
import datetime as dt
import json
import os
import time

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.environ.get("PULSE_DATA", os.path.join(ROOT, "data"))

# Languages we follow. Order = order on the site.
LANGS = {
    "en": ("English", "English"),
    "ar": ("Arabic", "العربية"),
    "es": ("Spanish", "Español"),
    "fr": ("French", "Français"),
    "de": ("German", "Deutsch"),
    "ru": ("Russian", "Русский"),
    "ja": ("Japanese", "日本語"),
    "pt": ("Portuguese", "Português"),
}

BACKFILL_DAYS = int(os.environ.get("PULSE_BACKFILL_DAYS", 365))   # history kept for the daily tables
HOURLY_KEEP = 48          # hours of hourly data kept
HOURLY_TOP = 500          # pages kept per language per hour
HOURLY_MAX_PER_RUN = int(os.environ.get("PULSE_HOURLY_MAX", 8))   # catch-up limit per run

# Wikimedia asks every client to say who it is.
USER_AGENT = "WikipediaPulse/1.0 (https://github.com/AliZaid008/wikipedia-pulse; student data project)"
REST = "https://wikimedia.org/api/rest_v1/metrics/pageviews"
DUMPS = "https://dumps.wikimedia.org/other/pageviews"

_session = None
_log_lines = []


def session():
    global _session
    if _session is None:
        _session = requests.Session()
        _session.headers["User-Agent"] = USER_AGENT
    return _session


def get(url, params=None, stream=False, tries=4):
    """GET with a few retries. Returns None on 404 (data not published yet)."""
    for attempt in range(tries):
        try:
            r = session().get(url, params=params, timeout=60, stream=stream)
            if r.status_code == 404:
                return None
            if r.status_code == 429 or r.status_code >= 500:
                raise requests.HTTPError(f"{r.status_code} for {url}")
            r.raise_for_status()
            return r
        except (requests.RequestException, requests.HTTPError) as exc:
            if attempt == tries - 1:
                raise
            wait = 2 ** attempt
            log(f"  retry in {wait}s: {exc}")
            time.sleep(wait)


def log(msg):
    line = f"{dt.datetime.now(dt.timezone.utc).replace(tzinfo=None):%Y-%m-%d %H:%M:%S} {msg}"
    print(line, flush=True)
    _log_lines.append(line)


def save_log():
    """Keep the last runs' messages next to the data, so problems are easy to read later."""
    path = os.path.join(DATA, "log.txt")
    old = open(path, encoding="utf-8").read().splitlines() if os.path.exists(path) else []
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join((old + ["---"] + _log_lines)[-1500:]) + "\n")


def path(*parts):
    p = os.path.join(DATA, *parts)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    return p


def read_json(name, default):
    p = os.path.join(DATA, name)
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    return default


def write_json(name, obj):
    with open(path(name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1, default=str)


def today_utc():
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).date()
