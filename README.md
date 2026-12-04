# NavisEagles

View, federate and review Navisworks **NWD**, **NWC** and **NWF** files in a web browser, with no Navisworks licence.
It works like the Navisworks review tools (selection tree, properties, hide and isolate, sectioning,
measuring, saved viewpoints, redlines, tags and comments). Your team opens the same project from their own
browsers and adds comments to it.

![Workspace](docs/workspace.png)

## How it works

NWD, NWC and NWF are closed Autodesk formats, and only Autodesk software can read them. NavisEagles uses
**Autodesk Platform Services (APS)**, Autodesk's developer cloud:

1. When you open a file, it is uploaded to a private storage bucket in **your own** APS account.
2. APS converts it once into a streaming format (SVF2). A large NWD can take a few minutes to convert.
   After that it opens in seconds, because the viewer only downloads the parts you are looking at.
3. The Autodesk Viewer shows the converted model. Several converted models can be overlaid in one view
   (federation).
4. Projects, viewpoints, redlines, tags and comments are saved on the machine that runs NavisEagles, in
   the `data/` folder.

> **Your data:** model files are uploaded to Autodesk's cloud (US or EU region, as you choose). Check
> that your company and the client allow this before you use the app on live projects.

## What it can do

| Navisworks feature | NavisEagles |
|---|---|
| Open NWD / NWC | ✅ Open, or drag and drop onto the page. RVT, IFC, DWG, DGN, FBX, SKP and STEP also work. |
| Open NWF | ✅ Reads the list of files the NWF links to. Choose the NWF together with those files, or reuse files already in the model library. |
| Append / federate | ✅ A **project** is a federation, like an NWF. Models with different units line up automatically, and **Units & Transform** moves, rotates or scales a model that doesn't line up. |
| Selection Tree | ✅ With search, per-node visibility and reveal-selection. Loads branches as you open them, so it stays fast on very large models. |
| Properties | ✅ Grouped by category, filterable, copy a value, "find similar", export to CSV |
| Find Items, Selection Sets, Search Sets | ✅ Search conditions (contains, =, ≠, >, <, wildcard, defined, undefined), with *match all* or *match any* |
| Hide, Hide Unselected, Unhide All, ghosting | ✅ Shortcuts: `H`, `I`, `Shift+H` |
| Saved Viewpoints | ✅ Saves the camera, section planes, visibility, selection and redline, in folders, with thumbnails. You can copy a link to a viewpoint. |
| Viewpoints from inside the NWD | ✅ Shown under the model in the Models panel, if the conversion kept them |
| Redline (cloud, arrow, rectangle, ellipse, freehand, line, text, highlight) | ✅ |
| Tags and comments | ✅ Numbered pins on objects, comment threads with New / Active / Approved / Resolved status, filter by status. Teammates see new comments without reloading. |
| Sectioning (planes, box, box around selection) | ✅ |
| Measure (distance, angle, area, shortest distance, point location) | ✅ Change units and precision with the **Units** button (Review tab). |
| Navigation (orbit, free orbit, pan, zoom, walk, ViewCube, perspective / orthographic, field of view) | ✅ |
| Render style (edges, shadows, lighting presets, background) | ✅ |
| Appearance Profiler, override colour | ✅ Colour objects by property value. |
| Export image / print | ✅ PNG up to 5000 px, with or without the redline |
| Export viewpoints | ✅ **Navisworks viewpoints XML**, which Navisworks Manage / Simulate can import with comments; **BCF 2.1** for Revit, BIMcollab, Solibri and others; **HTML report** (print to PDF); **comments CSV** |
| Import viewpoints | ✅ Navisworks viewpoints XML and BCF |
| Federation file | ✅ Export or import a project (models, transforms, viewpoints, sets) as JSON, to back it up or move it to another NavisEagles server that uses the same Autodesk app |

### Limitations (be aware)

- **It cannot create NWD or NWF files.** No public tool can write those formats. You share a **project
  link** instead: everyone on your server opens the same federation and adds comments to it. To get the
  review back into Navisworks, export **Navisworks viewpoints XML** or **BCF**.
- Not included: Clash Detective, TimeLiner, Animator, Quantification, Scripter.
- NWF: only the list of linked files is read. Viewpoints, appearance overrides and sets saved inside the
  NWF are not read. NWDs keep their saved viewpoints if the conversion preserves them.
- A redline is drawn over the screen image. It lines up best when the viewpoint is opened in a window with
  a similar shape to the one it was drawn in. Moving the camera hides it.
- Converting files uses Autodesk's **Model Derivative API**, which is a paid ("rated") API with a free
  monthly allowance. Check the current allowance on the [APS pricing page](https://aps.autodesk.com/pricing).
  Each file is converted only once (and again when you upload a new version), not every time it is opened.

## Setup (about 15 minutes)

### 1. Create a free Autodesk developer app

1. Go to <https://aps.autodesk.com> and sign in with an Autodesk account. A free account works.
2. Open your profile menu (top right), choose **Applications**, then **Create application**.
3. Name it `NavisEagles` and choose the type **Server-to-Server App**. Model conversion only works with this type.
4. If it asks which APIs to enable, tick **Data Management API** and **Model Derivative API**. If it asks
   for a callback URL, enter `http://localhost:8080`; the app does not use it.
5. Copy the **Client ID** and **Client Secret**.

### 2. Install and configure

You need [Node.js](https://nodejs.org) 18.17 or newer (the 22 LTS version is recommended).

```bash
git clone https://github.com/RukasuRi-96/NavisEagles.git
```

```bash
cd NavisEagles
```

```bash
npm install
```

```bash
cp .env.example .env
```

Open `.env` in a text editor. Paste your **Client ID** and **Client Secret**, and set an `APP_ACCESS_CODE`
(see below).

### 3. Run

```bash
npm start
```

Open <http://localhost:8080>. Click **Open NWD / NWC…**, or drop files onto the page.

## Sharing with your team

Run NavisEagles on a machine your team can reach, such as an office PC, a server or a small cloud VM, and
send them the address, for example `http://pc-name:8080`.

- Set **`APP_ACCESS_CODE`** in `.env`. Everyone enters this code once in each browser. Without it, anyone
  who can reach the port can open your models.
- If the app is reachable from the internet, put it behind HTTPS, for example with Caddy, nginx or a
  Cloudflare Tunnel.
- Each person enters their name the first time (Settings). Comments and viewpoints show who wrote them.
- **Share** copies the project link. **Copy link** on a viewpoint opens that exact view.
- Back up the `data/` folder. It holds every project, comment and snapshot.

### Docker

```bash
docker build -t naviseagles .
```

```bash
docker run -d --name naviseagles -p 8080:8080 --env-file .env -v naviseagles-data:/data naviseagles
```

## Tips for heavy models

- Open each model once and let it convert. After that it streams, and opening it again takes seconds.
- Keep **Smooth Navigation** on (Viewpoint tab). Detail is reduced while the camera moves and restored when
  it stops.
- Turn off **Ambient Shadows** and **Edges** on very large federations or slow laptops.
- Hide models you don't need with the checkboxes in the **Models** panel. Hidden models are not drawn, so navigation stays fast.
- Use Chrome or Edge with hardware acceleration turned on.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `H` / `Shift+H` | Hide selected / unhide all |
| `I` | Isolate (hide unselected) |
| `F` | Zoom to selection |
| `Home` | Home view |
| `V` | Save viewpoint |
| `T` | Add tag |
| `R` | Redline |
| `M` | Measure distance |
| `Ctrl+F` | Quick find |
| `Esc` | Leave the current tool, or clear the selection |

## Configuration reference (`.env`)

| Variable | Default | |
|---|---|---|
| `APS_CLIENT_ID`, `APS_CLIENT_SECRET` | – | Required. From your APS app. |
| `APS_BUCKET` | derived from the client ID | Storage bucket name (must be unique across all of APS). |
| `APS_REGION` | `US` | `US` or `EMEA`: where files are stored and converted. |
| `APP_ACCESS_CODE` | – | Shared code everyone must enter. Strongly recommended. |
| `PORT` | `8080` | |
| `DATA_DIR` | `./data` | Where projects, comments and snapshots are saved. |
| `VIEWER_VERSION` | `7.133` | Autodesk Viewer version. The app is tested with 7.133. |

## Development

```bash
npm run dev
```

```bash
npm test
```

The browser smoke test drives the whole UI with a synthetic model and needs no Autodesk account:

```bash
npm install --no-save playwright && npx playwright install chromium
```

```bash
npm run test:e2e
```

Layout:

- `server/`: Express server. `aps.js` (Autodesk auth, upload, conversion), `api.js` (REST API),
  `store.js` (project storage), `nwf.js` (reads the files an NWF links to)
- `public/js/viewer/host.js`: wrapper around the Autodesk Viewer (federation, coordinates, visibility, cameras)
- `public/js/workspace.js`: workspace commands. `public/js/ui/`: panels, ribbon, redline, tags
- `public/js/export/`: BCF, Navisworks XML, ZIP, CSV and HTML report writers and readers
