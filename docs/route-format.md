# Route format (`maps-route`, version 1)

A route is one JSON file. Any tool can write one; the app also reads plain GPX and GeoJSON.

```json
{
  "format": "maps-route",
  "version": 1,
  "name": "Commute via the river",
  "created": "2026-12-15T07:30:00Z",
  "line": [[172.6271, -43.5308], [172.6265, -43.5301]],
  "distance_m": 9420,
  "new_m": 3150,
  "segments": [{ "from": 0, "to": 41, "new": false }, { "from": 41, "to": 88, "new": true, "name": "Example St" }],
  "turns": [{ "i": 41, "type": "left", "street": "Example St", "instruction": "Turn left onto Example St" }],
  "pathChoices": [{ "i": 120, "chosen": "fine gravel by the river", "chosenSurface": "fine_gravel", "other": "sealed path", "otherSurface": "asphalt", "otherSide": "left" }],
  "deadEnds": [{ "from": 200, "turn": 214, "to": 228, "street": "Example Pl" }],
  "parallels": [{ "i": 300, "j": 340, "use": "river path", "avoid": "Example Rd", "avoidSide": "right", "avoidLine": [[172.63, -43.52], [172.631, -43.521]], "new_m": 420 }],
  "nearby": [{ "i": 300, "j": 340, "line": [[172.63, -43.52], [172.631, -43.521]], "kind": "road", "name": "Example Rd", "new": false }]
}
```

Everything points into `line` by **vertex index**, not by distance, so tools don't have to agree on how to measure distance.

| Field | Required | Meaning |
|---|---|---|
| `format`, `version` | yes | Always `"maps-route"` and `1`. |
| `name` | yes | Shown in the route list. |
| `line` | yes | `[longitude, latitude]` pairs (WGS84, GeoJSON order), at least two. |
| `created`, `source` | no | ISO date; free-text producer name. |
| `distance_m`, `new_m` | no | Total and new metres. The app computes `distance_m` from `line` if missing, and `new_m` from `segments`. |
| `segments` | no | Ranges of vertices (`from` ≤ `to`) flagged `new: true` for roads not yet ridden (e.g. Wandrer "untravelled"). Gaps count as not new. |
| `turns` | no | Manoeuvres at vertex `i`. `type` is one of `depart`, `straight`, `slight-left`, `left`, `sharp-left`, `slight-right`, `right`, `sharp-right`, `keep-left`, `keep-right`, `u-turn`, `roundabout`, `arrive`. `street` is the street you turn onto; `exit` is the roundabout exit (1-based); `instruction` overrides the generated text. Without turns the app shows "Follow the line". |
| `pathChoices` | no | Where two paths run side by side. `chosen` and `other` are short descriptions; `otherSide` (`left`/`right`) is where the path *not* to take is, relative to the direction of travel. `*Surface` uses OSM `surface` values. |
| `deadEnds` | no | Out-and-backs on no-exit streets: enter at `from`, turn around at `turn`, leave at `to`. The app says "Dead end: ride to the end and come back" instead of a generic U-turn. |
| `parallels` | no | Where vertices `i`–`j` run right beside another road or path and the rider must keep to the route's one. `use` names the route's lane, `avoid` the other; `avoidSide` (`left`/`right`) is where the other one is; `avoidLine` is its geometry, drawn crossed out on the map and used to spot a rider in the wrong lane. `new_m` is the new metres in the section. |
| `nearby` | no | Every road or path beside vertices `i`–`j` (within about 18 m, running the same way) that the route does not take, including any also in `parallels`. `kind` is `road` or `path`; `name` and `new` (not ridden yet) are optional and not shown yet. The app draws these greyed and crossed out. Leave the whole field out to have the app find them in OpenStreetMap; an empty list means there are none. |

Unknown fields are ignored. Indices outside `line` are clamped. Loading a route again with the same `line` and `turns` updates the saved one.

## GPX export

The app exports a plain track plus one waypoint per path choice, for OsmAnd and similar apps. It adds no turn waypoints, because OsmAnd reads every waypoint aloud.

## Wandrer roads

A separate file that colours every road, whichever route you're riding. It holds ride history, so never commit one.

```json
{ "format": "maps-wandrer", "version": 1, "date": "2026-12-29", "done": [[[172.6, -43.5], [172.61, -43.5]]], "new": [] }
```

`done` (ridden) and `new` (not ridden) are lists of `[lon, lat]` lines. `date` is when it was taken from Wandrer.

## Route lists

For auto-loading. The list and its files sit in one folder with a long random name, served over HTTPS with CORS allowed for the app.

```json
{ "format": "maps-feed", "version": 1, "files": [{ "file": "example.json", "hash": "3f2a9c" }] }
```

`file` is a route file or Wandrer roads file in the same folder. `hash` is any text that changes when the file does; each version loads once, so a route deleted in the app stays deleted.
