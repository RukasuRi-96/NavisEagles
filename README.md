# NavisEagles Clash Viewer

A free Windows program that opens a Navisworks **NWD** file and shows the **Clash Detective** results saved in it, without Navisworks Manage.
It is meant for engineers who receive clash-checked NWDs from consultants and need to look at the clashes, find the elements in Revit and report back.

- No Autodesk software, account or licence is needed, and nothing is installed.
- It works offline: the file is read on your own PC and is never uploaded anywhere.
- It never changes the NWD file.

## What it shows

| | |
|---|---|
| **Clash tests** | Every test with its Selection A and B, tolerance, last run date and the count of clashes per status (New, Active, Reviewed, Approved, Resolved). |
| **Clash results** | Name, status, distance, level, date found, approved by, assigned to and comments. Filter by status, search, sort, and fold or unfold clash groups. |
| **3D view** | The two clashing items in red and green, the model around them in grey, and a yellow marker on the clash point. Orbit, pan and zoom, a see-through mode, and the camera saved in Navisworks. |
| **Item details** | The model file each item comes from, its path in the selection tree and all its properties. For Revit items, it shows the **Element ID**, category, family, type, level, workset and **IFC GUID**. |
| **Reports** | Excel (a summary sheet and a clash sheet), HTML with pictures, BCF 2.1 for Revit and other BIM tools, and CSV. You can export everything or only the current test. |

## For engineers: getting started

1. Get the **ClashViewer-win-x64** zip from your BIM coordinator, or from this repository's *Actions* tab (see [Building](#building)).
2. Unzip it to a folder on your own drive, such as `C:\Tools\ClashViewer`. It starts faster from a local folder than from Google Drive or a network share.
3. Double-click **ClashViewer.exe**.
   - The first time, Windows may warn that the app is from an unknown publisher, because it isn't code-signed. Click **More info → Run anyway**.
   - It needs the Microsoft Edge WebView2 Runtime, which is already part of Windows 10 and 11. If it is missing, the app says so; ask IT to install the "Evergreen" WebView2 Runtime.
4. Click **Open**, drag an NWD onto the window, or right-click an NWD and choose *Open with* → ClashViewer.exe.

A 330 MB NWD with 94 tests and 531 clashes opens in about 3 seconds.

### Working through clashes

- Pick a test on the left, then a clash in the list. **↑ / ↓** move to the previous or next clash.
- In the 3D view: left-drag to orbit, right-drag (or Shift + drag) to pan, and use the wheel to zoom.
  **C** gives a close view of the clash, **V** the camera saved in Navisworks, and **F** zooms to the two whole items.
- *Around* sets how much of the surrounding model is drawn (items only, or 1 to 20 m around the clash). *See-through* makes it transparent.
- Click a status at the top of the list to show or hide clashes with that status.
- Press **F1** for the built-in help.

### Finding a clash in Revit

- **By Element ID:** copy the Element ID from the *Item 1* or *Item 2* tab. In Revit, go to *Manage › Inquiry › Select by ID*, paste it and click *Show*.
  Check that the *Model* shown for the item is the Revit model you have open.
- **By BCF:** export a BCF file from Clash Viewer and open it in Revit with a BCF add-in (several free ones exist). Each clash becomes a BCF topic with the two elements, the saved camera, the clash status, the assignee and the comments.

## Limits

- **Read-only.** Clash Viewer shows the results as last saved in Navisworks. It can't re-run tests, and it can't save status changes or comments back into the NWD. Send your replies as Excel or BCF.
- **NWD only.** NWC and NWF files don't contain clash results.
- **The NWD format isn't published by Autodesk.** Clash Viewer reads it from what was learnt by studying NWD files, and so far it has been tested on one consultant NWD (December 2026).
  NWDs from other Navisworks versions may not open, or some values may be missing. If that happens, keep the file and report it.
- Some shapes may show as plain boxes when their geometry can't be read. Lines (such as centrelines) aren't drawn.
- Navisworks' *Grid Location* isn't shown yet; the level is.

## Command-line tool

The download also contains **clashview.exe**, for batch work such as a nightly Excel report:

```bash
clashview info   model.nwd
clashview export model.nwd --xlsx clashes.xlsx --bcf clashes.bcfzip --html clashes.html --csv clashes.csv
clashview props  model.nwd 12345
```

`export` without any options writes all four reports next to the NWD.

## Building

Each push that changes `ClashViewer/` runs the **Clash Viewer** workflow on a Windows runner. The workflow:
- builds the app and runs the unit tests;
- starts the packaged app in self-test mode and checks that it opens without errors;
- checks the command-line tool;
- uploads **ClashViewer-win-x64** (the folder to zip and share) and a self-test screenshot as artifacts.

To build it yourself you need the .NET 10 SDK:

```bash
cd ClashViewer
dotnet test tests/NavisEagles.Nwd.Tests
dotnet publish src/ClashViewer.App -c Release -r win-x64 --self-contained true -p:DebugType=none -o publish/ClashViewer
dotnet publish src/ClashViewer.Cli -c Release -r win-x64 --self-contained true -p:DebugType=none -o publish/ClashViewer
```

The app builds on Windows, macOS or Linux, but it only runs on Windows.
On other systems you can preview the interface in a browser with `dotnet run --project src/ClashViewer.Cli -- serve model.nwd` and open http://127.0.0.1:5178.

### Layout

| Folder | Contents |
|---|---|
| `ClashViewer/src/NavisEagles.Nwd` | The NWD reader (container, clash results, selection tree, properties, geometry), the reports and the API used by the interface. |
| `ClashViewer/src/ClashViewer.App` | The Windows program: a window that hosts the interface in WebView2 and serves it from memory, with no network port. |
| `ClashViewer/src/ClashViewer.Cli` | `clashview`, the command-line tool. |
| `ClashViewer/ui` | The interface (HTML, CSS and JavaScript, with three.js for the 3D view). |
| `ClashViewer/tests` | Unit tests. They use small synthetic files, so no project model is stored in the repository. |
| `docs/nwd-format.md` | Notes on the parts of the NWD format that Clash Viewer reads. |

Don't commit project models, NWDs or exported reports to this repository.
The list of recent files is kept in `%LOCALAPPDATA%\NavisEagles\ClashViewer`.

## Licences

The 3D view uses [three.js](https://threejs.org) (MIT licence, see `ClashViewer/ui/vendor/three-LICENSE.txt`), and the Windows program uses Microsoft's WebView2 SDK.
Navisworks, Revit and NWD are trademarks of Autodesk, Inc. This project is not affiliated with or endorsed by Autodesk.
