# Garden checks

Use Node.js 22.24.0 and a clean, trusted checkout. Build an earlier commit separately using its own lockfile. Keep both builds outside any public server. The comparison reads static output from two directories.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
node --test integration/workers.mjs
npm run build
npx --no-install playwright install chromium
GARDEN_BASE=/absolute/path/to/previous/dist npm run qa:garden
```

Set `GARDEN_BASE_SHA` and `GARDEN_HEAD_SHA` to the respective full Git revisions when comparing clean builds. [The comparison workflow](../.github/workflows/garden.yml) pins both checkouts and retains the screenshots and report for six days. On a pull request it uses the base commit and the proposed head. Pushes to main use the preceding commit. A manual run requires a base SHA.

## Read the results

Each run writes a fresh `output/garden/run-*` directory. Read `report.json` first. The four viewport entries describe the browser, locale, color scheme, pixel counts and selection marks. Inspect the pages and individual canvases together. The images use synthetic textures, a fixed clock and reduced motion. Pixel differences include intentional changes and antialiasing. Compare within a single run and review the affected regions before accepting a visual change.

- [compare.ts](compare.ts) moves between the oldest and newest entries with the keyboard. The selected mark must change at both edges, stay within the canvas and return to its initial position. It writes full pages, the two canvas states and a pixel diff.
- [interactions.ts](interactions.ts) exercises touch and pointer input, keyboard focus, stored preferences, invalid entries, recovery and navigation during a pending request. Clipboard writes are simulated. Empty calendars and year-long zero counts have different controls.
- [garden.qa.ts](garden.qa.ts) checks that the default Worker still responds with an uncached 503 without using the request budget. It then invokes the separate application handler locally with a synthetic upstream, quota stub and no real credentials. The browser intercepts requests and rejects unexpected destinations.
- [The integration tests](../integration/workers.mjs) also exercise the SQLite request budget in a local Worker. They do not authorize or perform publication.

Automated accessibility checks cover selected states. Check announcements with assistive technology, review enlarged text and verify the focus path manually when changing the controls. The fixtures do not establish production API compatibility, CDN availability or physical device behavior.
