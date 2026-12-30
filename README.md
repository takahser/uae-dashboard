# UAE attack dashboard

Static dashboard of the Iran conflict's impact on the UAE and the Gulf
(attack interceptions, flight traffic, market data). Data is fetched by
scripts, committed to this repo, and published via GitHub Pages.

## Tweet cache

The daily "Update Attack Data" workflow
(`.github/scripts/parse-attack-data.js`) reads ministry tweets from
`.github/scripts/tweet-cache/{country}.json`.

That cache is written by `.github/scripts/sync-kb-to-tweet-cache.mjs`, which
reads MoD account tweets from the xpost-automation KB database on the Mac
Mini:

```sh
node .github/scripts/sync-kb-to-tweet-cache.mjs
# KB_DB overrides the database path
# (default: ~/repos/xpost-automation/memory/kb.db)
```

The result must be **committed and pushed** — the workflow only sees what is
in git.

Nothing schedules the sync yet. Until it runs regularly, the workflow fails
on purpose once the cache is over 3 days old (it prints
`STALE tweet cache for <country>` and exits 1), so a frozen pipeline shows up
red instead of silently staying green.
