# Pulse: what the world reads on Wikipedia

**Live site:** https://alizaid008.github.io/wikipedia-pulse/

![The last hour on eight Wikipedias](screenshots/dashboard.jpg)

![Sudden spikes over the last 60 days](screenshots/spikes.jpg)

A live data pipeline and dashboard over Wikipedia pageviews in eight languages: English, Arabic,
Spanish, French, German, Russian, Japanese and Portuguese. Every hour it downloads the newest
pageview data, finds pages whose readership suddenly jumps, forecasts the next week of views,
and publishes everything as a static site. The whole thing runs for free on GitHub: Actions does
the processing, Pages serves the site, and the database runs inside the visitor's browser.

## What the site shows

| View | What it answers |
|---|---|
| **Now** | Views per hour for each language over the last 48 hours, and the pages climbing fastest right now |
| **Spikes** | Which pages suddenly got 3x their usual readers, day by day for 60 days, and which stories spread across languages |
| **Compare** | Any five pages, in any of the eight languages, on one chart |
| **Forecast** | The next 7 days of views for each language's most-read pages, and how accurate the model really is |
| **Languages** | What each Wikipedia read most this week, and how much attention the languages share |
| **SQL** | A SQL editor over all the tables, running on DuckDB in the browser |

## How it works

```
Wikimedia (hourly dump files, pageviews API, interlanguage links)
        │  every hour, GitHub Actions
        ▼
pipeline/  (Python, DuckDB, pandas, scikit-learn)
  daily.py      top 1000 pages per language per day, about a year, one Parquet file per month
  hourly.py     raw hourly dumps (every page on every Wikimedia site) cut down to the top 500 per language
  titles.py     English title for every non-English page, through Wikipedia's interlanguage links
  spikes.py     daily spikes, stories in several languages, pages rising this hour
  forecast.py   gradient-boosting forecast, tested against simple baselines
        │
        ▼
data branch (Parquet + JSON, replaced on every run)  ──►  GitHub Pages
                                                          site/  (DuckDB-WASM + D3)
```

Some decisions worth explaining:

- **No server.** The site is static. DuckDB, compiled to WebAssembly, loads the Parquet files in the
  browser, so every chart is a SQL query and the SQL view can query the same tables. A few kilobytes
  of summary (`pulse.json`) draw the first chart before the database has finished loading.
- **The repository does not grow.** Data lives on a separate `data` branch that is replaced with a
  single commit on every run. Committing hourly data to `main` would add gigabytes of history a year.
- **Honest numbers.** The daily data only lists each language's top 1000 pages. When a page is missing
  on a day, the spike detector assumes it had as many views as the number 1000 page that day. That
  overestimates its usual level, so every "x times its usual views" on the site is a lower bound.
- **Bots and junk are filtered.** Each wiki's own namespace names (Special:, Spezial:, خاص: and so on) and
  main page are read from its API. Titles starting with a lowercase letter are not articles. In the hourly
  data, busy pages with almost no mobile readers are automated traffic, because people read Wikipedia on
  their phones 40 to 80 percent of the time. Pages caught that way in two different hours are removed from every table,
  the past year included. A few crawler targets that slip past that rule are listed by hand, with the
  reason, in `pipeline/exclude.txt`.
- **Adult pages are left out.** Porn performers, porn sites and sex-act articles are real traffic but not
  what this site is about. A page is dropped when its English article sits in a category for adult
  performers, porn sites, studios or sex acts (`pipeline/adult.py`), plus a short hand-kept list for what
  categories miss (`pipeline/adult.txt`). That list includes two Arabic pages, "Dog (genus)" and
  "Horse (genus)": "جنس" means both "genus" and "sex", and since September 2026 they get 10 to 15
  times their usual readers, mostly after midnight, from people searching for the other meaning.
- **The forecast is tested, not just shown.** The model is trained without the last 28 days, then
  predicts them, and its error is compared with "same as yesterday" and "same day last week". The site
  shows the result whichever way it goes.
- **Gentle on Wikimedia.** Requests identify the project, run two at a time, wait when asked to (HTTP 429),
  and the year-long backfill is spread over several runs, newest days first.

## Tables

| Table | Rows (roughly) | Contents |
|---|---|---|
| `daily` | 2.9 million | date, lang, rank, title, views: top 1000 per language per day |
| `hourly` | 190,000 | hour, lang, title, views: top 500 per language per hour, last 48 hours |
| `spikes` | thousands | date, lang, title, ratio, views, baseline, rank, new, score, en_title |
| `stories` | hundreds | date, en_title, langs, n_langs, views, score |
| `rising` | 320 | the newest hour's fastest risers, with a 25-hour sparkline |
| `titles` | grows | lang, title, en_title |
| `series` | about 130,000 | full daily history of the forecast pages |
| `forecast` | about 11,000 | backtest (last 28 days) and next 7 days, with an 80% range |

## Run it yourself

Python 3.11 or newer.

```
pip install -r requirements.txt
PULSE_BACKFILL_DAYS=30 python -m pipeline.run      # writes data/
python -m http.server -d site                       # after copying data/ into site/data
```

`tests/fake_run.py` runs the whole pipeline against a fake Wikimedia with weekly rhythms, spikes and
junk titles, so it can be tested without internet:

```
PULSE_DATA=/tmp/pulse_test PULSE_BACKFILL_DAYS=120 python -m tests.fake_run
```

## Data and credits

Pageview data: [Wikimedia Foundation](https://dumps.wikimedia.org/other/pageviews/), released into the
public domain (CC0). This is an independent project and is not run by the Wikimedia Foundation.
Built with [DuckDB](https://duckdb.org) (MIT), [D3](https://d3js.org) (ISC) and
[Readex Pro](https://fonts.google.com/specimen/Readex+Pro) (OFL). Licences are in `site/vendor/`.
Intro keyboard sounds: "Keyboard clicking typing Cherry Red Mechanical" by handygaber,
[freesound.org/s/499773](https://freesound.org/s/499773/) (CC0).

By [Ali Zaid Hamandi](https://alizaid008.github.io/Ali_portfolio/).
