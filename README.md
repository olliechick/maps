# Maps

Big, sun-readable bike navigation for routes you load yourself. A static PWA with no backend: routes are parsed in the browser and kept in that browser's IndexedDB. **Your routes never leave your phone.**

Live at https://maps.olliechick.co.nz (once deployed).

## What works

- Load routes from a file (GPX, GeoJSON, or the [route format](docs/route-format.md)), drag and drop, a `?route=<https url>` link (fetched in the browser, CORS needed), or the Android share sheet.
- Auto-loading: a one-time setup link (`/#feed=<https url>`) points this browser at a [route list](docs/route-format.md#route-lists) in a private folder. New routes then load whenever you open the app. The address is kept in this browser only.
- Saved routes: rename, delete, export GPX for OsmAnd (path-choice waypoints only), export the route file, back up and restore everything.
- Ride screen: follows GPS (move or zoom the map and it waits for **Recentre**, or 100 m of riding without touching it, then follows again at the zoom you left it on), keeps the screen awake, heading-up or north-up, a large next-turn panel, path-choice banner with a zoomed inset, roads and paths beside the route greyed out with red crosses and a no-entry sign where one splits off, "Stay on the …" banners for parallels the route file flags (with "Wrong lane" if you drift onto one), "Dead end: ride to the end and come back", an off-route warning past 25 m with a dashed purple line back, and optional spoken prompts.
- **Just ride**: a map that follows you without a route, showing your Wandrer roads and a blue trail of where you've been. The latest trail is kept in this browser, and carries on if you come back within 3 hours. `/?free=1` opens it directly.
- Wandrer roads: open a [Wandrer roads file](docs/route-format.md#wandrer-roads) like a route file, and every road shows light green if you've ridden it or light red if not. It stays in this browser, works offline, and can be hidden in Settings. A newer file replaces it.
- Offline: the whole app is saved when it installs. Each route's map (zoom 10–14 within 500 m of the line) is saved when you add it, and **Offline → Save** keeps the whole Christchurch map (about 18 MB). Saved maps survive map-data updates and are pruned when routes are deleted.
- A plain GPX has no turns, so it rides in "Follow the line" mode.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Node's built-in runner)
npm run build      # type-check and build to dist/
```

To try the ride screen without riding, load the demo route and pick **⋯ → Simulate ride**. Use **+** and **−** on the map to change the simulated speed, and drag the progress bar to jump along the route.

The map uses [OpenFreeMap](https://openfreemap.org) vector tiles (free, no key) with OpenStreetMap data. The service worker keeps up to 4000 recently seen tiles, plus saved maps, which it never trims.

## Private data

A route list's address works like a password: anyone who has it can read the routes. Never commit one.

Never commit personal routes, home or work locations, planner settings or Wandrer exports. Keep them in `routes/`, `private/` or `out/`, which `.gitignore` excludes.

## Deploy

1. **GitHub**: create the repo yourself (for example `olliechick/maps`) and decide whether it is public. Then:
   ```bash
   git remote add origin git@github.com:olliechick/maps.git
   git push -u origin main
   ```
2. **Netlify**: Add new site → Import from Git → pick the repo. `netlify.toml` sets the build (`npm run build`, publish `dist`).
3. **DNS at OnlyDomains**: add a `CNAME` record `maps` → `<new-site>.netlify.app`.
4. **Netlify → Domain management**: add `maps.olliechick.co.nz` as a custom domain and let Netlify issue the HTTPS certificate. GPS needs HTTPS.
