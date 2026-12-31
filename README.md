# NavisEagles

A free Windows program that opens a Navisworks **NWD** file and shows the **Clash Detective** results saved in it, without Navisworks Manage.
It is meant for engineers who receive clash-checked NWDs from consultants and need to look at the clashes, find the elements in Revit and report back.

- No Autodesk software, account or licence is needed, and nothing is installed.
- It works offline: the file is read on your own PC and is never uploaded anywhere.
- It never changes the NWD file.

## What it shows

| | |
|---|---|
| **Clash tests** | Every test with its Selection A and B, tolerance, last run date and the count of clashes per status (New, Active, Reviewed, Approved, Resolved). Tests kept in folders (Navisworks 2027) are listed in their folders; click a folder to see all the clashes of its tests. |
| **Clash results** | Name, status, distance, level, date found, approved by, assigned to and comments. Priority (High, Medium, Low, set on clash groups in Navisworks 2026 or later). Filter by status, assignee, model file, level and priority; search; sort; group by clash group, model file, assignee, level, priority, status or test; choose the columns and drag their edges to resize them. *All tests* lists every clash in the file together. |
| **3D view** | *Clash view*: the two items in red and green with the model around them in grey. *Navisworks view*: the camera saved with the clash and the model in its own colours. Section planes or a section box in either view (the same tool as in Review), with *Box around* the clash, either item or the whole model. Orbit, pan, zoom and a see-through mode in both. **Several clashes together**: a whole clash group (or any heading of the list, or the clashes you pick) in one view, with a dot at each clash point. |
| **Newer models** | Add a newer NWD of the same models (*＋ Newer model…* at the top), and each clash of the report is checked against it: *Resolved*, *Still clashing*, *Under tolerance*, *Deleted* or *Not checked*. Clashes and Viewpoints show the older and newer models side by side, moving together; Review switches between them from the same view and section. |
| **Viewpoints** | The viewpoints and folders saved in the NWD, each with its section planes, markups (clouds, arrows, lines, text) and comments, drawn as Navisworks draws them. You can look around and go back to the saved view. |
| **Review** | Your own comments on the NWD: save viewpoints, cut the model with section planes (moved and turned with arrows and rings in the view, as in Navisworks) or a section box, draw markups, and write comments with a status. *Export XML for Navisworks* writes them as a Navisworks viewpoints file, which someone with Navisworks Manage imports into the NWD. |
| **Item details** | The model file each item comes from, its path in the selection tree and all its properties. For Revit items, it shows the **Element ID**, category, family, type, level, workset and **IFC GUID**. |
| **Reports** | Excel (a summary sheet and a clash sheet), HTML with pictures, BCF 2.1 for Revit and other BIM tools, and CSV. By default a report holds the clashes the list shows, in its order. |

## For engineers: getting started

1. Download **ClashViewer-win-x64.zip** from the newest version on this repository's [Releases](https://github.com/RukasuRi-96/NavisEagles/releases) page.
2. Unzip it to a folder on your own drive that you can change, such as `Documents\ClashViewer`. It starts faster from a local folder than from Google Drive or a network share, and the **Update** button needs to be able to replace its files.
3. Double-click **ClashViewer.exe**.
   - The first time, Windows may warn that the app is from an unknown publisher, because it isn't code-signed. Click **More info → Run anyway**.
   - It needs the Microsoft Edge WebView2 Runtime, which is already part of Windows 10 and 11. If it is missing, the app says so; ask IT to install the "Evergreen" WebView2 Runtime.
4. Click **Open**, drag an NWD onto the window, or right-click an NWD and choose *Open with* → ClashViewer.exe.

A 330 MB NWD with 94 tests and 531 clashes opens in about 3 seconds.

### Working through clashes

- Pick a test on the left (or *All tests*, or a test folder), then a clash in the list. **↑ / ↓** move to the previous or next clash.
- To see what one team has to fix in each model, set **Assigned to** (for example `pece`) and **Group by** *Model file*.
  Each clash is listed under both its files, whether Item 1 or Item 2, in that file's Element ID order, with that file's element shaded green: ready to work through in Revit.
  To work on one file only, choose it in the **Model file** filter.
  *Export* with *Only the clashes shown* ticked gives the same list in Excel.
- To see where a set of clashes is, click a heading of the list, for example a clash group: all its clashes appear together in the 3D view, with a dot at each clash point, coloured by status.
  **Ctrl + click** and **Shift + click** pick clashes by hand, and **Ctrl + A** (or *Show all in 3D*) takes every clash the list shows.
  Click a dot to pick that clash out, double-click it or press **Enter** to open it on its own, and press **Esc** to go back to one clash.
- *Fold all* folds every heading, so the list shows just the clash groups (click one to see its clashes together); *Groups first* lists the groups before the clashes in no group.
  Sorting a column puts blanks last, so sorting by *Group* lists the groups first too.
- *Columns* chooses what the list shows; the choice is remembered.
- In the 3D view: left-drag (or Shift + middle-drag) to orbit, middle-drag or right-drag (or Shift + drag) to pan, and use the wheel to zoom towards the mouse. The view can be moved while it is still loading.
- **Ctrl + Z** (or ⤺ at the bottom left of the view) undoes the last thing you did: a move of the view, or a change to the section. **Ctrl + Y** does it again. Each tab keeps its own steps.
- The view cube and compass at the bottom right work as in Navisworks and Revit. Click a face of the cube (TOP, BOTTOM, FRONT, BACK, LEFT, RIGHT) to look from that side, or an edge or corner to look from between them; FRONT is the south side. Click a compass letter to face north, east, south or west (north is the model's +Y). From the top or bottom, north is up on the screen. As in Revit, drag the cube to turn the view any way, or drag the ring to turn it about the vertical only. Right-click the cube to choose its size (Small, Medium, Large or Extra large); the size is kept for every 3D view.
- **📏 Measure** (or **R**): choose *Distance* (between two points) or *Gap* (between two surfaces) and follow the two numbered steps in the panel. A distance shows how much of it is level and how much up or down, drawn in the view as blue and green dashes. A gap is measured square to the first surface, which is marked with an orange square; the panel says when the surfaces aren't parallel, or when both clicks were on the same surface. Clicks snap to corners and edges. You can drag to turn the view between the two clicks. A new measurement replaces the last one unless *Keep earlier ones* is ticked; **Esc** stops measuring and *Clear* removes them.
- Fly with **W A S D** (forward, left, back, right) and **Q** / **E** (down, up); hold **Shift** to go faster. Once flying, **Space** goes up and **Ctrl** down, whichever key you press first (in Select mode, Ctrl goes down together with a movement key, since Ctrl + click adds to the selection). Dragging turns the view from where you stand, as in a game, until you click a point on the model to turn round it again.
- Click an object, the clash point or a clash dot to orbit around that spot (shown by a green dot). Zoom in, click what you want to check, then left-drag to orbit around it.
  **C** gives the clash view, **V** the Navisworks view, **F** zooms to the two whole items, **P** turns the section planes on or off, and **B** the section box.
- **Section:** *Box* (or **B**) cuts the model to a box around the clash, and the close-up then shows everything inside it. Drag the blue arrow on a face (or a dot: *Handles*) to move only that face, for example the top one to cut from the top down. *Box around* puts the box round the clash (with the space chosen), *Item 1* or *Item 2*, and the box follows each clash you open. *Align to surface* turns the box to lie on a surface you click. *Planes* cuts with up to six planes. The panel opens small; **▢** shows all of it (with *View* and *Whole model*) and **×** closes it.
- In the clash view, *Around* sets how much of the surrounding model is drawn (items only, or 1 to 20 m around the clash).
  In the Navisworks view, the largest objects load first and smaller ones fill in when you stop moving.
  *Red / green* highlights the two items; *See-through* makes the rest transparent.
- Press **F1** for the built-in help.

### Checking whether a newer model fixes the clashes

1. Open the NWD with the clash report.
2. Click **＋ Newer model…** at the top (or drag the file onto it): an NWD of the same models, saved later.
   It can come from anyone, needs no clash tests of its own, and may be in other units or put together differently.
3. Each clash gets a **Now** outcome, in the first column of the list. It takes a few seconds for a file with hundreds of clashes.
   Until a newer file is added, nothing is checked and the program looks as before.

| Now | Meaning |
|---|---|
| **Resolved** | The two items no longer meet in the newer file. |
| **Still clashing** | They still overlap, or one is now inside the other. |
| **Under tolerance** | They still meet, but by less than the test's tolerance, so the test would likely no longer report it. |
| **Deleted** | An item is no longer in its model. |
| **Not checked** | An item couldn't be found in the newer file (for example, a model it isn't in), or has no shape to compare. The details say why. |

- Items are found in the newer file by their model file's name and their Revit Element ID, so the newer models must come from the same Revit files.
  An item deleted in Revit and drawn again nearby (same name and size, a new Element ID) is found as the new element; the details say so.
- The newer file can be the clash report's NWD with updated NWC models appended to it: the copy of a model appended last is used, and the older copy is left out.
- **Clashes:** with *Before & after* (the switch in the view's toolbar, or **T**), click a clash: the left view shows the report's file, the right view the newer one, both with the two items in red and green and the same camera. Orbit, zoom, pan, fly and the section box act on both. *Before* shows the report's file alone.
  *See-through*, *Red / green*, *Around* and the Navisworks view (**V**) work in both.
- Click a heading (a clash group, or *Group by: Now* and then *Resolved*) to see all its clashes in both views at once.
- The chips above the list filter by outcome. *Export* to Excel or CSV adds the Now columns (the file name ends in "checked").
- **Viewpoints:** *Before & after* shows each saved viewpoint in both files side by side, with its section planes and markups, moving together.
- **Review:** one model at a time. *Model › Before / After* (or **T**) swaps the model from the same view, keeping the section planes or box, the markups and what is hidden or selected. Click an object in select mode to see its properties as they are in the newer models.
- **✕** next to the newer file's name at the top closes it.

### Viewpoints and markups

- The **Viewpoints** tab lists the viewpoints saved in the NWD, in their folders. Search finds names and markup text.
- Opening one shows its camera, section planes and markups as Navisworks shows them; text markups and comments are also listed on the right.
- Drag to look around: the markups hide, as in Navisworks, and **V** (or *Saved view*) goes back. **↑ / ↓** move between viewpoints and **M** turns markups on or off.
- **＋ Load XML…** reads comments sent as a viewpoints XML: the file Navisworks writes from *Saved Viewpoints* (right-click › *Export Viewpoints*), or one exported from Review. You can also drop it on the window. Each file is listed at the top in a folder of its own, and its viewpoints open like the NWD's, with their section planes or box, markups and comments (author, date and status). The files are kept for that NWD until you take them off with **×**. Loading a file of the same name again replaces it. Right-click a viewpoint › *Edit a copy in Review* to reply to its comments, or the file › *Copy all to Review*.

### Commenting on a model (Review)

The **Review** tab is for your own comments, made the way Navisworks Freedom users would want to make them.

1. Move to what you want to comment on. **Section › Planes** cuts the model: drag the blue arrow in the view to move a plane, or click *Rotate* and drag a ring to turn it. Each of the six planes can be aligned to the top, bottom, sides, the view or a surface you click. **Section › Box** cuts to a box whose faces you move one by one with arrows (or dots); *Align to surface* turns the box to lie on a surface you click, and *Square to model* turns it back.
   *Box around* puts the box round the objects selected, what the view looks at, or the whole model. If the arrow is out of sight, **⌖ Bring here** puts it in the middle of the view. The section panel opens small, so you keep dragging the arrows; **▢** shows all of it. Clashes and Viewpoints have the same section tool.
2. **Save view** (or **N**) keeps the camera and the cut as a review viewpoint. Double-click it in the list (or press **F2**) to rename it, or right-click it to rename, move to a folder, update, duplicate, export or delete it. **Ctrl + Z** undoes any step, including a delete. Draw on it with *Cloud*, *Arrow*, *Line*, *Ellipse*, *Draw* or *Text*, and write comments with a status on the right. Drawing on a view that isn't saved yet saves it first, as in Navisworks.
3. **Export XML for Navisworks** saves every review viewpoint (or *Selected only*) as a Navisworks viewpoints XML file. Send it to someone with Navisworks Manage or Simulate: they open the NWD, right-click in *Saved Viewpoints*, choose *Import Viewpoints*, pick the file and save the NWD. The viewpoints arrive in a folder called *NavisEagles review*, with their comments, markups and section cuts.
   If Navisworks refuses the file, keep the message it shows and report it.
4. **Import XML** reads a viewpoints file back, from this program or exported from Navisworks, so a review can be passed around the team.

- **⬚ Select** shows an object's properties when you click it (Ctrl + click adds more); dragging still turns the view. **Esc** clears the selection, then goes back to moving around.
- **Selection tree** (under the review viewpoints; click its heading to show or hide it) lists the model files, levels, categories, families, types and elements. Select in it (Ctrl + click adds, Shift + click a range), then *Hide*, *See-through*, *Unhide*, *Hide others*, *See-through others* or *Show all*, or right-click a row for these and *Zoom to*, *Section box around* and *Properties*. The 👁 at the end of a row hides or shows it at once. Hidden objects are greyed, as in Navisworks. Drag the line above the tree to make it taller, or click ⤢ to let it fill the panel.
- **Review** in the Clashes and Viewpoints tabs opens the clash or the viewpoint in Review, with its section as shown (a clash shown with no section gets a box around it), to look around. It becomes a review viewpoint once you save it, draw on it or comment.
- **⛶** or **F11** shows only the 3D view, full screen. In Review, *Panels* hides the side panels, and the panels' edges can be dragged.
- While you move the view, everything stays drawn if the graphics card keeps up. If it can't, a high-resolution screen is first drawn a little softer, then the smallest objects are left out until you stop; the largest are always drawn.
- *Detail* (High by default, one setting for every 3D view) sets how much of the model loads once the view stops moving: *Normal*, *High*, *Highest* or *All objects*. Higher shows more small objects, but takes longer and needs a better graphics card. *All objects* loads every object in view, however small, in steps, largest first; when objects are left out, the line at the bottom of the view says how many and offers **Show all**.
- Reviews are kept on your PC, one for each NWD (by its full path), and stay when the NWD is replaced by a newer one at the same place.

### Checking your latest NWC export (Append)

**＋ Append** at the top adds NWC or NWD files to the open NWD, as Navisworks' *Append* does: for example your Revit model's latest NWC export next to the consultant's NWD, to check it before it goes out. NWC files can also be dropped on the window.
When an appended file holds a newer copy of one of the NWD's model files (the same file name), the NWD's older copy is hidden and greyed in the selection tree; untick *Hide the open file's older copy* to see both.
Appended files are drawn in Review, Viewpoints and the Navisworks view, listed at the end of the selection tree, and can be selected, hidden and measured. They aren't used to check clashes; that is what *Newer model* does.
They are lined up with the NWD by their units, picked by how they sit on the NWD's copy of the same models. If one lands in the wrong place or size, choose its *Units* in the Append menu.

### Saving your progress

**Progress › Save progress** (or **Ctrl + S**) saves a small `.ecv` file, usually a few kilobytes: the NWD's location, the screen, the test and clash shown, the filters, the camera, the section, the selection, any appended files, and your review viewpoints with their comments and markups.
**Progress › Open progress**, or dropping the file on the window, opens that NWD and carries on where the file was saved, on your PC or a colleague's. If the NWD isn't where it was, the program asks where it is.

### Updating

NavisEagles checks this repository's Releases page when it starts. When there is a newer version, the **Update** button at the top right gets a dot.
Click it to see what changed, then *Download and install*: the download is checked against its published SHA-256 checksum, NavisEagles closes, replaces its files and opens again with the same NWD.
If anything goes wrong, the old files are put back.
If the program's folder can't be changed with your Windows account (for example under `C:\Program Files`), it says so; copy the folder somewhere you can change, or ask IT.

### Finding a clash in Revit

- **By Element ID:** copy the Element ID from the *Item 1* or *Item 2* tab. In Revit, go to *Manage › Inquiry › Select by ID*, paste it and click *Show*.
  Check that the *Model* shown for the item is the Revit model you have open.
- **By BCF:** export a BCF file from NavisEagles and open it in Revit with a BCF add-in (several free ones exist). Each clash becomes a BCF topic with the two elements, the saved camera, the clash status, the assignee and the comments.

## Limits

- **Read-only.** NavisEagles shows the results as last saved in Navisworks. It can't re-run tests, and it never writes to the NWD: clash status changes go back as Excel or BCF, and review comments as the Navisworks viewpoints XML, which someone with Navisworks Manage imports.
- **Review XML:** the file follows Navisworks' published viewpoints schema. A file from 0.8.1 imported into Navisworks Manage 2027 with its viewpoints, comments and markups; its clouds showed as a single arc, which 0.9.0 fixes (not yet tried in Navisworks). A section box turned with *Align to surface* hasn't been tried in Navisworks yet either. Freehand markups become a series of lines, since the XML has no freehand shape.
- **NWD only.** NWC and NWF files don't contain clash results. NWC files can be appended to an open NWD; appending has been tried with an NWD, but not yet with an NWC exported from Revit.
- **The NWD format isn't published by Autodesk.** NavisEagles reads it from what was learnt by studying NWD files. So far (December 2026) it has been tested on four consultant NWDs saved in Navisworks 2026 (up to 108 tests and 1,421 clashes), and on one NWD with other models appended whose clash tests were saved in an older version.
  NavisEagles checks itself: every record in the file that looks like a clash is counted, and if any could not be read, a warning above the test list says how many and in which tests. Navisworks' *Clashes* column counts each clash group as one, so it can show fewer than the clashes listed here; hover over a test's count to see Navisworks' number.
  The saved viewpoints are checked the same way: each viewpoint's section planes are counted in the file without the reader, and a warning above the viewpoint list says if any could not be read.
  Each part of a file (clash tests, selection tree, properties, 3D model, viewpoints) is read on its own: if one can't be read, the rest still opens and a **⚠ note** beside the file name says what is missing. If that happens, or a file doesn't open at all, keep the file and report it.
- Some shapes may show as plain boxes when their geometry can't be read. Lines (such as centrelines) aren't drawn.
- **Large models:** a station model can have well over 100 million triangles, more than a PC's graphics card can draw at once, so at *Normal*, *High* and *Highest* the views load the largest objects in view first, and say how many were left out. Set *Detail* to *All objects* to load every one. Objects used many times (the same fitting or hanger) are drawn as copies of one shape, which keeps the memory needed down: a whole station of about 108 million triangles is held as about 41 million. On a PC with little graphics memory, use a section box to keep *All objects* to part of the model; if the graphics card runs out of memory, *Detail* goes back to *Highest* and the program says so.
- **Colours:** objects take the colours saved in their models. Colour overrides set in Navisworks (*Override Color*) aren't read yet, so those objects show in their model colour.
- Viewpoints: objects hidden in a viewpoint, and colour or transparency overrides saved with it, aren't applied yet. Section planes are; a viewpoint's own section *box* isn't read yet.
  Comments on viewpoints are read in the same layout as clash comments, but the test file had none, so they are untested.
- Navisworks' *Grid Location* isn't shown yet; the level is.
- **The newer-model check** is NavisEagles' own geometry check, not a Navisworks run. It looks only at the two items of each clash in the report, so it can't find new clashes.
  It compares the newer items' shapes as drawn (Navisworks' own shapes can be a little finer). When an item has changed, it can't always tell how the clash was found in the first place, and says *Not checked*: look at it in the two views.
  So far it has been tried on one pair of files (531 clashes, in metres and in feet).

## Command-line tool

The download also contains **clashview.exe**, for batch work such as a nightly Excel report:

```bash
clashview info   model.nwd
clashview export model.nwd --xlsx clashes.xlsx --bcf clashes.bcfzip --html clashes.html --csv clashes.csv
clashview props  model.nwd 12345
```

`export` without any options writes all four reports next to the NWD.

## Building

Each push that changes `ClashViewer/` runs the **NavisEagles** workflow on a Windows runner. The workflow:
- builds the app and runs the unit tests;
- starts the packaged app in self-test mode and checks that it opens without errors;
- installs one copy over another that is still open, as the **Update** button does, and checks the files were replaced and the program restarted;
- checks the command-line tool;
- uploads **ClashViewer-win-x64** (the program folder) and a self-test screenshot as artifacts.

### Publishing a new version

1. Add a section for the new version at the top of `ClashViewer/CHANGELOG.md`, such as `## 0.3.0`. Write it for engineers: it is what the **Update** window shows.
2. Set the same number in `<Version>` in `ClashViewer/Directory.Build.props`, and commit.
3. Tag that commit and push the tag:

   ```bash
   git tag v0.4.1
   ```

   ```bash
   git push origin v0.4.1
   ```

The workflow then builds and tests that version and, if everything passes, publishes a GitHub release with `ClashViewer-win-x64.zip`, its `.sha256` checksum and the changelog section as notes.
The notes also carry the sections of any versions that were never published (since the newest published release), so the Update window shows everything that changed.
A release can also be made on GitHub's website (*Releases › Draft a new release*, with a new tag such as `v0.4.1`); the workflow then adds the package and the notes to it.
Every NavisEagles that checks for updates then offers it. Pre-releases and drafts are never offered.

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
| `ClashViewer/tests` | Unit tests. They use small synthetic files and a local stand-in for GitHub, so no project model is stored in the repository. |
| `ClashViewer/CHANGELOG.md` | What changed in each version; the release notes shown by the **Update** button. |
| `docs/nwd-format.md` | Notes on the parts of the NWD format that NavisEagles reads. |

Don't commit project models, NWDs or exported reports to this repository.
Settings, the list of recent files and downloaded updates are kept in `%LOCALAPPDATA%\NavisEagles\ClashViewer`.

## Licences

The 3D view uses [three.js](https://threejs.org) (MIT licence, see `ClashViewer/ui/vendor/three-LICENSE.txt`), and the Windows program uses Microsoft's WebView2 SDK.
Navisworks, Revit and NWD are trademarks of Autodesk, Inc. This project is not affiliated with or endorsed by Autodesk.
