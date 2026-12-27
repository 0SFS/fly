# Development

This page is for people who want to change the code. If you just want to fly, open
[0sfs.github.io/fly](https://0sfs.github.io/fly/) — it is the same build, always current, and needs no setup.

See [CONTRIBUTING.md](https://github.com/0SFS/.github/blob/main/CONTRIBUTING.md) for review
expectations and asset provenance rules before opening a pull request.

## Requirements

- Node.js 22.18 or newer
- npm
- The 0SFS repositories fly links, checked out beside it
- Checkouts of [FOSS Earth](https://github.com/foss-earth)'s repositories
- Checkouts of shared [g-AI](https://github.com/g-AI-org) packages (`tabs-ui`, `ui`, and
  [versioning](https://github.com/g-AI-org/versioning))
- A checkout of [gamepad-tools](https://github.com/Felipegalind0/gamepad-tools), built before
  installing fly
- Optional: a Google Maps Tiles API key with the Map Tiles API enabled

fly is the app that assembles the simulator. The aircraft, engines, controls, phone controller,
sound and the rest are packages in their own repositories, which `package.json` links as
`file:../<repository>`. FOSS Earth's app (`file:../../foss-earth/app`) and its packages, and
gamepad-tools, are linked the same way, and FOSS Earth links gamepad-tools as well. So the checkouts
must sit at these relative paths:

```text
parent-directory/
├── 0sfs/                    the 0SFS repositories, side by side
│   ├── fly/                 this repository
│   ├── aircraft/, rc/, sound/, …   every repository package.json links
│   └── 0sfs.github.io/      the website: the landing page, and the site build and deploy
├── foss-earth/              FOSS Earth's repositories: app/ and the ones its package.json links
├── g-ai/                    shared g-AI packages: tabs-ui/, ui/, versioning/
└── Felipegalind0/
    └── gamepad-tools/
```

gamepad-tools does not commit its compiled output, and its package exports point at it, so build it
before installing here:

```sh
git clone https://github.com/Felipegalind0/gamepad-tools.git Felipegalind0/gamepad-tools
(cd Felipegalind0/gamepad-tools && npm install && npm run build)
# FOSS Earth: clone app and the repositories its package.json links into foss-earth/.
mkdir 0sfs && cd 0sfs
for repo in fly aircraft autopilot C172 controls engines exhaust F-35B F135 FJ33 fuel g-forces \
  ground-contact IO320 logging logo rc SF-50 sound; do
  git clone "https://github.com/0SFS/$repo.git" "$repo"
done
git clone https://github.com/0SFS/0SFS.github.io.git 0sfs.github.io
cd fly
npm install
```

Only fly has a `node_modules` folder. The linked repositories have none, and fly's checks cover
them: `npm test` runs their tests and `npm run lint` lints them.

## Running locally

```sh
npm run dev
```

Vite serves source changes directly, the linked repositories' sources included; no production build
is needed first. Open the URL it prints. The flight simulator is `/fly/`, and `/` goes there: the
site's landing page is the website's, in
[0SFS.github.io](https://github.com/0SFS/0SFS.github.io), which also builds and previews the whole
site.

```text
http://127.0.0.1:7470/fly/?mapSource=osm-standard
```

To use Google Photorealistic 3D Tiles, pass your own key once, or paste it in Map → Source:

```text
http://127.0.0.1:7470/fly/?key=YOUR_GOOGLE_MAPS_API_KEY
```

FOSS Earth's settings registry saves the key in this origin's local storage and removes it from the
address bar, so later visits need no `?key=` and copied links do not carry it. The basemap and
elevation provider chosen in the Map tab are written back to the URL as `mapSource` and
`elevationSource`.

Development and preview use port `7470`. Running `npm run dev` again with no options
prints the link to an existing Fly development server and exits. Other port conflicts
stop startup. Override the port explicitly with
`npm run dev -- --port <number>` or `npm run preview -- --port <number>`. Dev and preview
share the default port, so give one an override to run both together. UMN Tour uses `8660`
and FOSS Earth uses `3600`; [Local app ports](development-ports.md) records the full decision
and verification. Browser settings and keys saved at an old port remain on that old origin.

`/rc/` loads the phone controller route on its own. `?mode=flight` redirects to `/fly/`
and `?mode=remote` redirects to `/rc/`, keeping other
query parameters and the invitation hash. `?mode=globe` leaves 0SFS and opens
[foss-earth.github.io](https://foss-earth.github.io/), the standalone globe.

Restart `npm run dev` after changing the FOSS Earth package manifest or exports.

### Flying in VS Code's built-in browser

VS Code's built-in browser injects a script into every page that adds a `keydown` listener to
`window` before the page's own scripts run. It hands VS Code every key press the page has not
already called `preventDefault()` on, if the press is a Ctrl or Cmd chord, Escape, a function key or
a media key, or, outside the Mac, an Alt chord. The page still receives the key. A modifier pressed
alone is not handed on. On a Mac, Option chords, Ctrl+Space, and Cmd with A, C, V, X, Z, an arrow,
Backspace or Delete also stay with the page. A page listener added to `window` later runs
after VS Code's, so the page prevents the key too late: holding Ctrl to throttle down while pressing
W opened VS Code's window switcher (Ctrl+W on a Mac), and Ctrl+R for flaps up opened Open Recent.

So every flight key listener on `window` runs in the capture phase,
`addEventListener("keydown", handler, { capture: true })`, and calls `preventDefault()` on the keys
it handles. A capture listener on `window` runs before any bubbling listener there, whenever
it was added. A new keyboard shortcut needs the same pattern. Keys typed into a text field are not
prevented, so they reach VS Code as they should. A key rebound in gamepad-tools away from the default
flight keys is not prevented. If one of those chords gets in the way, unbind it in VS Code's
Keyboard Shortcuts: Ctrl+W is `workbench.action.switchWindow`.

The script is `out/vs/platform/browserView/electron-browser/preload-browserView.js` inside the
VS Code app; this was read from version 1.140. VS Code's main process forwards keys itself only while
the browser view is hidden, crashed or paused in the debugger.

## Quality checks

```sh
npm run lint
npm run test
npm run build
```

Or all three with `npm run ci`. Tests cover coordinate and attitude transforms, keyboard and throttle
behavior, engine bootstrap sequencing, controller profiles through gamepad-tools' sampling and
evaluation (`controls/tests/gamepadProfiles.test.ts`), and real JSBSim/WASM C172 propulsion. They
include the linked repositories' tests. `npm run test:watch` reruns on change.

To run a few files, including a linked repository's, run from fly:

```sh
npx vitest run --configLoader native src/flight/physics/fixedStepLoop.test.ts ../ground-contact/tests/terrainRelocation.test.ts
```

Vitest hides what a passing test prints. To see a probe's numbers, have a temporary test append
them to a file under `build/` (`appendFileSync`), read that file, then delete the test.

Any Node from 22.18 works, and a machine may have more than one, such as Node 22 first on the
`PATH` and Homebrew's Node 26. Their zlib versions compress the same PNG differently, so generated images
are compared by their pixels; see F135's
[plume validation](https://github.com/0SFS/F135/blob/main/docs/validation/f135-plume-spatial.md).

### Committing one piece of work from a shared working tree

Several sessions often leave uncommitted work in the same files. To commit one piece without the
others, and without touching the working tree:

1. Write `git diff -U0 -- <file>` to a log under `build/` and pick out your hunks. Where another
   session's lines sit next to yours, one hunk holds both, and only some of its added lines are
   yours.
2. Build HEAD's copy of the file plus your lines under `build/`. Stage it with
   `git hash-object -w <copy>` and `git update-index --cacheinfo <mode>,<hash>,<path>`. The index
   gets your change and the working tree keeps everyone's.
3. Confirm the split: `git diff --cached` shows nothing of anyone else's, and `git diff` no longer
   shows any of your lines.
4. Check the commit on its own. `npm run ci` checks the working tree, which is not the commit.
   - Export the index with `git ls-files -z -- src public/jsbsim-data scripts 'tsconfig*.json'
     vite.config.ts package.json index.html | git checkout-index -z --stdin --prefix=<folder under build/>/`.
   - Give the export a `node_modules` folder of links to each entry of the real one, except
     `.tmp`, `.cache`, `.vite` and `.vite-temp`, so its typecheck and Vite caches are its own.
   - In the export, `vite.config.ts` allows `../foss-earth`, which there points into `build/`: give
     the export's copy FOSS Earth's absolute path.
   - Link `public/aircraft` into the export, which the F135 tests read.
   - Run `npm run typecheck` and `npx vitest related --run` there.

### Looking at one component in Chrome, without a server

A panel or control can be seen and driven in headless Chrome without starting the dev server.
Write an entry that imports the component and its stylesheets and mounts it into a page, build it
with Vite's API as a library in `iife` format into a folder under `build/`, write an `index.html`
beside it that loads the bundle with a plain `<script>`, and open it as a `file://` URL through
`openHeadlessChrome` from `scripts/headless-chrome.mjs`. Chrome refuses module scripts from
`file://`, which is why the bundle has to be `iife`. The Chrome DevTools Protocol then takes the
screenshots (`Page.captureScreenshot`) and real pointer input (`Input.dispatchMouseEvent`). Close
Chrome with `chrome.close()` in a `finally`. The throttle lever and the Fuel tab were checked this
way, including holding and dragging them.

### Testing on a real phone

```sh
npm run dev:lan          # HTTPS on this machine's LAN address
npm run dev -- --host    # HTTPS on the LAN through the shared dev plugin
```

Either one serves the site to other devices on the network, and the phone-controller QR then points
at this machine instead of the deployed site — so pairing can be tested without deploying.
Both default to port `7470`. For `npm run dev -- --host`, `FOSS_EARTH_DEV_HTTPS=off`
keeps plain HTTP, which does not provide the phone's secure context.

`dev:lan` adds a self-signed certificate for the LAN address and `localhost`, and listens on both:
open `https://localhost:7470/fly/` on the computer, and the QR still sends the phone to the LAN
address. That matters when something needs a secure context: the screen wake lock and the clipboard
button are secure-only and silently do nothing over plain HTTP, and the phone controller's QR scanner
cannot open the camera without one. Flight control itself does not need one. The certificate is
self-signed, so **open the printed address on the phone once and accept the warning before scanning
a QR** — a camera-launched tab cannot show the warning and the failure looks like a pairing problem.
The computer's browser warns once too.
`npm run dev:lan -- --print` shows the address and command without starting anything.

Both work because `vite.config.ts` injects the address the server is reachable on
(`window.__OSFS_LAN_ORIGIN__`), and only when it is bound to something other than loopback. A browser
cannot discover its own LAN address, so without that the QR would have nothing to point at.

### Phone controller layout

```sh
npm run check:phone-layout
```

jsdom has no layout engine, so the phone controller's geometry is checked in headless Chrome instead.
The check is the phone controller's, in the rc repository: `scripts/phone-layout/render.tsx` renders
the real `PhoneController` with the real stylesheet, and
[`scripts/check-phone-layout.mjs`](https://github.com/0SFS/rc/blob/main/scripts/check-phone-layout.mjs)
measures it at three phone sizes and exits non-zero when a rule breaks. Screenshots land in rc's
gitignored `build/phone-layout/`; `--keep-html` also keeps the rendered pages.

The same run also renders the desktop flight HUD, so the two can be compared: the phone controller is
the HUD rearranged, and they share a stylesheet.
[Phone controller UI](https://github.com/0SFS/rc/blob/main/docs/phone-controller-ui.md) explains that
arrangement, the rules this script enforces and why, and the layout traps already paid for.

`render.tsx` is deliberately not named `*.test.tsx`: it writes files, so it must not be collected by
`npm run test`. Its own config opts it in.

## The FOSS Earth dependency

`package.json` declares local file dependencies for FOSS Earth and the shared g-AI packages:

```json
"foss-earth": "file:../../foss-earth/app",
"@foss-earth/renderer": "file:../../foss-earth/renderer",
"@g-ai/tabs-ui": "file:../../g-ai/tabs-ui",
"@g-ai/ui": "file:../../g-ai/ui",
"@g-ai/versioning": "file:../../g-ai/versioning"
```

The lockfile links these dependencies to their checkouts. FOSS Earth provides the Babylon.js globe
renderer, Google/raster map selection, and application bar. `@g-ai/tabs-ui` provides windowing and
diagnostics, `@g-ai/ui` provides shared settings controls, and
[`@g-ai/versioning`](https://github.com/g-AI-org/versioning) provides the shared Git-based
versioning standard and checkout identity helpers. 0SFS owns the flight physics,
aircraft rendering, controls, and instruments.

See [FOSS Earth relationship](foss-earth-relationship.md) for architectural background.

### Bringing in FOSS Earth changes

Update FOSS Earth's checkouts first, in each of its repositories:

```sh
cd ../../foss-earth/app
git switch main
git pull --ff-only
```

Then refresh and validate fly:

```sh
cd ../../0sfs/fly
npm install
npm run ci
```

Because the dependency is linked, source edits under `../../foss-earth` are normally visible to Vite
immediately. Restart Vite if dependency optimization caches an older module. Run `npm install`
whenever package manifests, exports, or the lockfile relationship change.

When both applications need new shared functionality:

1. Implement and export it from FOSS Earth through its `package.json` `exports` map.
2. Test it in the FOSS Earth repository.
3. Import the public package path from 0SFS instead of copying it.
4. Run `npm run ci` in 0SFS and manually verify flight mode.

Note that FOSS Earth's stylesheets are exported as separate entry points. 0SFS imports
`foss-earth/shell.css` and `foss-earth/input-mode.css` but **not** its `base.css`, so any CSS custom
property a shell rule depends on has to be defined within the entry point that ships it — otherwise
the declaration is invalid at computed-value time here and silently falls back to its initial value.

## The gamepad-tools dependency

`package.json` links gamepad-tools from its own folder:

```json
"@felipegalind0/gamepad-tools": "file:../../Felipegalind0/gamepad-tools"
```

FOSS Earth declares the same link, so one checkout serves both applications. gamepad-tools provides
controller and keyboard sampling, binding profiles and their evaluation, the binding editor shown in
the flight panel's **Controls** tab, and the optional 3D controller view.

0SFS keeps the flight-specific half in the controls repository's `src/gamepadToolsAdapter.ts`: the catalog of
flight actions, the built-in **Xbox** and **Classic** profiles including their keyboard defaults, and
the adapter that turns binding intents into flight controls. Reusable input work belongs in
gamepad-tools instead.

### Rebuilding gamepad-tools

Its package exports point at `dist/`, which is not committed, so rebuild it after changing its
source:

```sh
cd ../../Felipegalind0/gamepad-tools
npm run build
```

Because the dependency is linked, the rebuilt output is picked up without reinstalling here; restart
Vite if it keeps serving an older module. Its `styles.css` export is read straight from `src/` and
needs no rebuild. Run `npm install` here when its package manifest or exports change.

## Project layout

```text
src/compat/         Compatibility re-exports for existing package subpaths
src/flight/         The flight: JSBSim runtime, physics, aircraft fleet, HUD, settings, and the
                    wiring of the linked packages into one app
src/main.tsx        Route selection: /fly/ the flight, /rc/ the phone controller (the rc package)
index.html          The page /fly/ and /rc/ are built from (scripts/pages-html.mjs)
public/             The app's own files; scripts/link-packs.mjs links the packages' files in
scripts/            Build, verification and headless Chrome tools
deps/               The JSBSim WebAssembly package fly installs
```

Aircraft and engine packages keep the files they serve, such as models and JSBSim definitions, under
their own `public/`. `scripts/link-packs.mjs` links each into fly's `public/` at the path it is served
from, whenever Vite starts; those links are gitignored.

## Running your own copy

You generally should not need to. The hosted site is the same code, it updates automatically, and
self-hosting gains you nothing unless you are modifying the source. If you are — or you want a copy
that will not change under you — build the static bundle:

```sh
npm run build
npm run preview
```

`dist/` is a plain static directory that any static host will serve, so long as Vite's `base` matches
the path it is served from and `VITE_PHONE_CONTROLLER_URL` points at your own deployment. Its `/`
goes to `/fly/`. The website repository adds the landing page and publishes the whole site to GitHub
Pages: see its README and
[Deploying to GitHub Pages](https://github.com/0SFS/0SFS.github.io/blob/main/docs/deploying.md).

Note the terms in [NOTICE](../NOTICE) before publishing a modified copy: 0SFS is licensed under
[g-licence v1.0](../LICENSE), so a network-accessible deployment must offer its users the
corresponding source, and commercial use exceeding US$1,000/month (or closed-source use) requires a
separate [Commercial License](../COMMERCIAL_LICENSE.md). Bundled aircraft and other assets carry
their own terms — see [ASSET_LICENSES.md](../ASSET_LICENSES.md) and
[THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md).
