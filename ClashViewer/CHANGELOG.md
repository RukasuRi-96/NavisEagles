# Changes to NavisEagles

Each section below is shown in the program's **Update** window, so keep it short and written for engineers.
A release is published by pushing a tag such as `v0.2.0`; the section with that version number becomes its notes,
followed by the sections of any versions since the last published release.

## 0.14.0

### Read comments sent as viewpoints XML
- **Viewpoints › ＋ Load XML…** reads a viewpoints XML next to the NWD's own viewpoints. That's the file Navisworks writes from *Saved Viewpoints* (right-click › *Export Viewpoints*), or one exported from Review. You can also drop the file on the window.
- Each file is listed at the top in a folder of its own, with its folders inside. Its viewpoints open just like the NWD's: camera, section planes or box, markups and the comments with their author, date and status (New, Active, Approved, Resolved). They also show side by side with a newer model.
- Search also finds comment text and authors.
- The files are kept for that NWD, so they're there the next time you open it. Loading a file of the same name again replaces it, with its newer comments. **×** on its folder takes it off the list.
- Right-click a viewpoint › *Edit a copy in Review* brings its comments along, so you can reply and export them back. Right-click the file › *Copy all to Review* adds all of them.
- A file that isn't viewpoints, such as exported clash tests, says what it is instead of failing silently. Files saved in any text encoding are read correctly.
- Dropping an XML on Review imports it into the review, as *Import XML* does.

### Also
- Fixed: an orthographic viewpoint's height showed in feet, labelled metres, on files modelled in feet.

## 0.13.1

### Every viewpoint is read
- Fixed: some files stopped reading viewpoints part way and warned *"This file's viewpoint list may be incomplete"* (*section planes not found*). A section plane that had been used and then switched off wasn't understood. All of them are read now, and a switched-off plane doesn't cut, as in Navisworks.
- Fixed: when reading did stop, the viewpoints read until then could be missing from the list (*No viewpoints match*), though counted.

### Pipes and ducts in their place
- Fixed: in some MEP models, straight pipe, duct and insulation lengths were drawn at the model's origin, far from the station, so they were missing from every view. They are now in place, joining their fittings.
- That also kept Review's *Whole model* view and the Viewpoints tab from showing anything on those files: they now show the model.

### View cube
- **Drag the cube** to turn the view any way, as in Revit; **drag the ring** to turn it about the vertical only. A click still picks a face, edge, corner or letter. Ctrl + Z goes back.
- **Right-click the cube** to choose its size: Small, Medium, Large or Extra large. The size is kept, for every 3D view.

## 0.13.0

### Smoother moving, no more flashing
- Turning or flying around a busy model no longer makes objects vanish and come back. The program used to read a short pause of the mouse as a slow graphics card and leave objects out. It now times the real drawing: on most PCs everything stays drawn while you move.
- On a slower graphics card, a high-resolution screen is first drawn a little softer while moving (sharp again when you stop). After that only the smallest objects are left out, never the largest ones.
- Clicking without moving the view (to select an object, for example) no longer reloads the view. With *All objects*, selecting an object only redraws the selection.
- A view that already shows the model is no longer covered while more loads: a small spinner at the top appears only when loading takes a moment.

### View cube
- A view cube now sits inside the compass, as in Navisworks and Revit. Click a face (TOP, BOTTOM, FRONT, BACK, LEFT, RIGHT) to look from that side, or an edge or corner to look from between them. FRONT is the south side. From the top or bottom, north is up on the screen. Ctrl + Z goes back.

### Ctrl to go down while flying
- Ctrl now goes down every time while flying, whichever you press first, Ctrl or W, A, S, D. It also works in Select mode together with a movement key; Ctrl alone there still adds to the selection when you click. Q and E still go down and up too.

### Measure, made clearer
- Two plain choices: **Distance** (between two points) and **Gap** (between two surfaces), with numbered steps that show which click comes next.
- A distance shows how much of it is level and how much up or down. Both are drawn in the view as dashed blue and green lines.
- A gap marks the first surface with an orange square. When both clicks are on the same surface, it says so instead of just showing 0 mm.
- A new measurement replaces the last one, unless *Keep earlier ones* is ticked. Lengths show in mm up to 10 m.
- Fixed: at *Normal*, *High* and *Highest*, a gap measured on objects used many times (drawn as copies of one shape) could be wrong.

## 0.12.0

### Undo anything
- **Ctrl + Z** (or ⤺) now undoes the last thing you did, whatever it was: a move of the view, a change to the section planes or box, and in Review a markup, a comment, hiding objects, or renaming, moving or deleting a viewpoint. **Ctrl + Y** does it again. Each tab keeps its own steps.

### Compass
- North, east, south and west at the bottom right of every 3D view, as in Navisworks and Revit. North is the model's +Y. Click a letter to face that way.

### Measure
- **📏 Measure** in every 3D view (or **R**): *Point to point* gives the distance between two points, with how far apart they are along X, Y and Z; *Surface to surface* gives the distance between two surfaces, square to the first, and says when they aren't parallel.
- Clicks snap to the corners and edges of objects. You can still drag to turn the view between the two clicks. Measurements stay until *Clear*; **Esc** stops measuring.

### Append an NWC or NWD
- **＋ Append** (top bar) adds NWC or NWD files to the open NWD, as Navisworks' *Append*, for example to check your latest NWC export against the consultant's NWD. You can also drop NWC files on the window.
- When it holds a newer copy of one of the NWD's model files (same file name), the NWD's older copy is hidden. Untick *Hide the open file's older copy* to see both.
- Appended files show in Review, Viewpoints and the Navisworks view, and at the end of the selection tree. If one lands in the wrong place or size, pick its *Units* in the Append menu. A progress file appends them again.

### Right-click menus
- **Review viewpoints:** rename, move to a folder, update to the view shown, duplicate, export, delete. Ctrl + Z brings a deleted viewpoint back.
- **Selection tree:** hide, see-through, hide others, zoom to, section box around, properties.
- **Viewpoints tab:** go to the view, or edit a copy in Review. The NWD's own viewpoints can't be changed.
- The browser's own menu (Back, Reload…) no longer appears.

### Selection tree
- Hidden objects are greyed, as in Navisworks; see-through ones are lighter. The **👁** at the end of a row hides or shows it at once.
- Drag the line above the tree to make it taller, or **⤢** to let it fill the panel.

### Section panel
- The small panel now has **Align to surface**. *View* and *Whole model* are only in the full panel (▢).

## 0.11.0

### One section tool in every tab
- **Clashes**, **Viewpoints** and **Review** now have the same *Section: Off / Planes / Box* buttons and the same panel. Up to six planes with their arrow and rings, or a box.
- The panel always opens **small**, so it doesn't cover the view. ▢ shows all of it, – makes it small again, and × closes it. Section › Off takes the cut away. Clicking Planes or Box again shows or hides the panel.
- **Box:** drag the arrows on the faces to move one face in or out. The Top / Bottom and per-face sliders are gone. *Box around* puts the box round:
  - the clash, or the clashes shown together, with the space chosen (0.5 to 8 m);
  - *Item 1* or *Item 2* of the clash;
  - the objects selected in Review (*Selection*);
  - what the view looks at, or the whole model.
- **Clashes:** the box follows each clash you open. With a box on, the close-up shows everything inside the box (the *Around* setting is greyed out). With newer models side by side, the box cuts both views, and dragging an arrow in either view moves it in both.
- **Viewpoints:** a viewpoint's own section planes show as *Section › Planes*, so you can move them, add more or use a box instead. *Saved view* puts the viewpoint's planes back.
- **Review** (from Clashes or Viewpoints) takes the cut as it is shown, planes or box.
- **P** and **B** turn the planes or the box on and off in every tab.

### Detail › All objects while the box grows
- Making the section box bigger no longer starts loading from scratch. What is already drawn stays, and what the box uncovers starts loading while you are still dragging.

### Flying
- Once you fly (W, A, S, D, Q, E), dragging turns the view from where you stand, as in a game, instead of round the last point clicked. Clicking a point on the model turns round it again.
- **Space** goes up and **Ctrl** goes down, only while flying. Shortcuts such as Ctrl+S, Ctrl+A and Ctrl+Z still work.

### Renamed
- The **💬 Comment** buttons in Clashes and Viewpoints are now called **Review**.

## 0.10.0

### Now called NavisEagles
- A new name, with the same eagle icon. The program file and folder keep their names, so **Update** works as before.

### Newer models in every tab
- The Compare tab is gone. Add the NWD with the newer models with **＋ Newer model…** at the top (or drop it there), from any tab. Its name stays at the top, with **Change…** and **✕** to close it.
- Only once a newer file is added are the clashes checked against it (*Resolved*, *Still clashing* and so on), the same check as before. Until then the program looks as it did.
- **Clashes:** *Before & after* shows the clash report's model and the newer models side by side, moving together; *Before* shows the clash report's alone. **T** switches. The Now column, counts and filters stay either way.
- **Viewpoints:** *Before & after* shows each saved viewpoint in both files side by side, with its section planes and markups, moving together.
- **Review:** one model at a time. *Model › Before / After* (or **T**) swaps the model in a moment, from the same view, keeping the section planes or box, the markups and what is hidden or selected. In select mode, an object of the newer models shows its properties as they are there.
- A progress file keeps the newer file and which model each tab showed.
- *Export XML for Navisworks* now puts the review viewpoints in a folder called *NavisEagles review*; XML from earlier versions still reads back.

## 0.9.2

### See every object in the model
- **Detail › All objects** loads every object in view, however small, so nothing in the model is left out. It loads in steps, largest first, and the line at the bottom of the view shows how far it has got. On a whole station it can take a minute and needs a good graphics card; a section box keeps it to a part of the model.
- Objects used many times (the same fitting, hanger or louvre) are kept once and drawn as copies, so a whole station needs far less memory.
- **One Detail setting for every 3D view**: the clash view, the Navisworks view, Viewpoints and Review. It is now also in the clash and Viewpoints toolbars.
- When objects are left out, the line at the bottom of the view says how many, with **Show all**.
- The clash close-up follows Detail too, and says when it shows only the nearest objects around the clash.
- If the graphics card runs out of memory, Detail goes back to Highest and the program says so.

### Every saved viewpoint is read
- The program checks itself: each viewpoint's section planes are counted in the file without the reader. If any viewpoint could not be read, a warning above the viewpoint list says how many.

### Lighter
- With All objects, selecting objects draws them over the model instead of loading it again.
- A 3D view lets go of its objects while you are on another tab, and loads them again when you come back.
- Memory no longer needed is given back after a few seconds without moving.

### Fixed
- Ctrl+Z in Review no longer takes an extra step back after a viewpoint is opened again (for example to rename it) before its markups are undone.

## 0.9.1

### Every clash test is read
- Fixes NWDs where only the first few clash tests were listed. A clash group whose status had been set and then cleared stopped the reading there: in one file only 2 of its 108 tests (298 of 1,421 clashes) were shown.
- Each test is now read on its own, so a part that cannot be read no longer hides the tests after it.
- The program checks itself: every record in the file that looks like a clash is counted. If any could not be read, a warning above the test list says how many and in which tests.
- Hover over a test's clash count to see the number Navisworks shows. Navisworks' *Clashes* column counts each clash group as one, so a test with 159 clashes in 12 groups shows 12 there.

## 0.9.0

### Now called Eagles Clash Viewer
- A new name and icon: the eagle holding the clash icon. The program file and folder keep their names, so **Update** works as before.

### Save your progress
- **Progress › Save progress** (Ctrl+S) saves a small file (.ecv, usually a few kilobytes) with the NWD, the screen, the test and clash shown, the filters, the camera, the section, the selection, and your review viewpoints with their comments and markups.
- **Progress › Open progress** (or drop the file on the window) opens its NWD and carries on where it was saved, on this computer or a colleague's. If the NWD has moved, it asks where it is now.

### Review: select objects and the selection tree
- **⬚ Select**: click an object to see its properties (with its Element ID, to copy) in a panel over the view; Ctrl+click adds more. Drag still turns the view. Esc clears the selection, then goes back to moving around.
- **Selection tree** under the review viewpoints (click its heading to show or hide it): the model files, levels, categories, families, types and elements, as in Navisworks. Select in the tree (Ctrl+click adds, Shift+click a range), and **Hide**, make **See-through**, **Unhide**, **Hide others**, **See-through others** or **Show all**.

### Section tools
- The section box has **arrows** on its faces to drag, or the dots as before (*Handles: Arrows / Dots*), also in the clash view's *Adjust box*.
- **Align to surface** for the box: click a surface and the box turns to lie on it, as a plane does. *Square to model* turns it back. Exported to Navisworks with the turn (not yet checked in Navisworks).
- **⌖ Bring here** puts the plane's arrow in the middle of the view when it is out of sight.
- **–** makes the section panel small; the arrows stay in the view to drag.

### Moving around
- **Undo a move of the view**: Ctrl+Z (or ⤺ at the bottom left) goes back to the previous view, Ctrl+Y forward. In Review, Ctrl+Z undoes markups and moves in the order they were made.
- **Shift + middle-drag** turns the view; middle-drag alone moves it sideways.

### Review
- **Rename** a review viewpoint: double-click it in the list, or press F2.
- **💬 Comment** opens the clash or viewpoint in Review to look around first; it is kept once you save it or add a markup or comment.
- **Clouds** are exported as the arcs Navisworks draws. Before, Navisworks showed only one arc of each cloud. Clouds drawn in 0.8 are changed when the review is opened.

### Faster and smaller
- Turning or moving the view now sends only the shapes the view does not have yet, instead of the whole view again. Large models update faster after each move.
- Less memory: on the largest test file, the part of the program that reads the NWD used about 1.1 GB after moving around in Review, against about 1.9 GB before.
- Fixed: the newer file's view in **Compare** could stay empty with an error.

## 0.8.1

### Review XML for Navisworks
- Fixes the likely cause of "The import failed" when importing the review XML into Navisworks Manage 2027 (not yet confirmed in Navisworks): the file now names Navisworks' schema at the exact address Navisworks itself writes, and writes numbers the way Navisworks does.

### Colours like Navisworks
- Fixes pale, see-through colours. About a third of the objects were drawn partly transparent, because the material's shininess was read as its transparency. Only objects that really are transparent, such as glass, are see-through now.
- Lighting is set to look like Navisworks' *Shaded* mode with *Full Lights*: stronger, fuller colours.
- The Navisworks and Review views show the NWD's own background (in most files the blue sky gradient), as Navisworks does.
- **Detail** in Review: *Normal*, *High* (the new usual) or *Highest*. High loads about two and a half times as many objects as before once the view stops moving, so more of the small items, such as louvres and fittings, are drawn.

## 0.8.0

### Review: comment on the model for Navisworks
- A new **Review** tab for your own comments on the NWD. Save viewpoints, draw markups on them (cloud, arrow, line, ellipse, freehand and text, in a choice of colours and widths) and write comments with a status: New, Active, Approved or Resolved.
- **Section planes** as in Navisworks: up to six at once, each aligned to the top, bottom, sides, the view or a surface you click. Drag the arrow in the view to move a plane, or switch to *Rotate* and drag a ring to turn it. **Section box** with a slider and a handle for each face.
- **Export XML for Navisworks** saves the review viewpoints with their comments, markups and section cuts as a Navisworks viewpoints file. Someone with Navisworks Manage imports it (*Saved Viewpoints*, right-click, *Import Viewpoints*) and saves the NWD. **Import XML** reads such a file back, including one exported from Navisworks.
- **💬 Comment** in the clash and Viewpoints tabs starts a review viewpoint from the clash or viewpoint shown.
- Reviews are kept on this computer for each NWD and stay when the NWD is updated.

### Bigger view
- **⛶** or **F11** shows the 3D view alone, full screen, in the clash, Viewpoints and Review tabs. **Esc** goes back.
- In Review, *Panels* hides the side panels, and the panels can be made wider or narrower by dragging their edges.

## 0.7.1

### Opens NWDs with newer models appended
- Fixes newer files that opened with no 3D model ("The newer file has no geometry to show") and whose selection tree stopped part-way. This happened when NWC models exported in 2026 were appended to an NWD: their materials can carry their texture pictures inside the file, which this version reads past.

### Compare
- An item deleted in Revit and drawn again nearby (same name and size, new Element ID) is now found as the new element and the clash is checked against it, instead of being listed as *Deleted*. The details say so, e.g. "Item 2 drawn again as element 1234567, moved 130 mm".
- What could not be read in the newer file is shown as a **⚠ note** beside its name in the Compare bar, as for the clash report's file.

## 0.7.0

### Compare: are the clashes fixed in the newer model?
- A new **Compare** tab. Open the NWD with the clash report as *Before*, then add a newer NWD of the same models as *After*. The newer file can come from anyone: it needs no clash tests of its own and may be in other units or put together differently.
- Each clash of the report gets a **Now** outcome, checked against the newer file's geometry: *Resolved*, *Still clashing*, *Under tolerance* (now closer than the test allows, or touching), *Deleted* (an item is gone) or *Not checked*. Clashes are matched by Revit Element ID.
- The Before and After views sit side by side and move together, both with red and green items and see-through. A whole group, or every resolved clash, can be shown in both at once.
- Filter by outcome with the chips above the list, or set *Group by: Now*. The Excel and CSV exports add the Now columns.

### Section box
- **Adjust box** shows a handle on each face of the box: drag one to move only that face. *Top* and *Bottom* sliders cut from the top down or the bottom up, and each face has its own − / + buttons.
- The section box now works in the clash view too, and **B** turns it on or off in any view.

### Fixes
- Files saved in feet showed distances, tolerances and clash points 3.28 times too large. They are now shown in metres, as for other files.
- In NWDs with NWC models appended, objects used more than once in the selection tree now lead to the right item, properties and shape. Shapes from Revit NWC exports are drawn as they are, not as plain boxes.
- A mesh with a few faulty faces is drawn without those faces.

## 0.6.0

### Opens more NWD files
- Reads clash tests saved by Navisworks versions before 2026, and NWDs with other NWDs or NWC files appended to them (an NWD inside an NWD, plus models added on top).
- Fixes "Unknown selection tree object class" and "OverflowException" errors when opening such files.
- Reads properties kept in newer ways: the Revit Element ID record, hyperlinks, display names such as "Location Data", and values that name another element (e.g. the Level).
- The **Model file** filter and grouping list each NWC inside an appended NWD, not the NWD that holds them.

### Opens what it can
- If a part of a file can't be read (the clash tests, the selection tree, the properties, the 3D model or the viewpoints), the rest still opens. A message says which part is missing, and a **⚠ note** stays beside the file name: hover or click it to read it again. Before, one unreadable part stopped the whole file from opening. Please send any file that shows such a note.

### Clash descriptions
- The **Description** of a clash (typed in Navisworks, e.g. "Pile cap to be checked") is shown in the clash details and found by the search box.

## 0.5.0

### Clash list
- **Fold all** folds every heading of the list, so you see just the clash group names. Click a group to see its clashes together; click its arrow to unfold it. It stays folded when you switch tests, until you click **Unfold all**.
- **Groups first** (on to start with) lists the clash groups before the clashes in no group.
- Sorting a column puts empty cells last, both ways, as Excel does. Sorting by *Group* lists the groups first.

### Zooming
- The wheel now zooms towards the spot under the mouse and keeps its pace however close you get: before, it slowed down until it hardly moved. It carries on through a wall when you keep going.

### Flying
- Fly through the model with the keyboard: **W** / **S** forward and back, **A** / **D** left and right, **Q** / **E** down and up. Hold **Shift** to go faster, and drag with the mouse while flying to look around. Works in the clash view, the Navisworks view and the Viewpoints screen.

## 0.4.2

### Orbit around what you click
- **Click an object** in the 3D view, then left-drag: the view now orbits around the spot you clicked, which stays still on screen. A green dot shows the point it turns around. Zoom in, click what you want to check, and orbit around it.
- **Click the clash point**, or a clash dot when several clashes are shown, to orbit around that clash. Picking a clash in the list does the same.
- Works in the clash view, the Navisworks view and the Viewpoints screen, including plan views.
- Orbiting stops just short of looking straight up or down, and the view never rolls over.
- Opening another clash or viewpoint, or *Fit items*, goes back to orbiting around the clash or the middle of the view.

## 0.4.1

### Moving around the 3D view
- **Middle-drag now pans** the view, like right-drag or Shift + drag; it no longer zooms. The wheel still zooms.
- The view can be turned while it is still loading. Before, a drag during loading highlighted the text of the whole window and could show the "Drop the NWD file" sign.
- The "Drop the NWD file" sign now only appears when a file is dragged onto the window.

## 0.4.0

### See several clashes together
- Click a heading in the clash list (a clash group, a model file, a level…) to see all its clashes together in one 3D view. **Ctrl + click** adds or removes a clash, **Shift + click** takes a range, and **Ctrl + A** or *Show all in 3D* under the list takes every clash the list shows.
- Each clash point is a dot coloured by its status, named when there are 60 or fewer. All their items are shown in red and green, and the rest of the model is see-through.
- Hover a dot to see which clash it is; click it to pick that clash out (**↑ / ↓** step through them); double-click it, or press **Enter**, to open it on its own. **Esc** goes back to one clash.
- The section box can cut the model to the area around all of them. The Navisworks view shows them in the model's own colours.
- Click the arrow of a heading to fold it.

## 0.3.0

### Test folders
- Clash tests kept in folders (a Navisworks 2027 feature) are now listed in their folders, with each folder's number of tests and clashes. Click the arrow to fold a folder; click its name to list all the clashes of the tests inside it.
- The folder is shown before the test name in the list, the clash details, the search and a new **Test folder** column in the Excel and CSV exports. The HTML report and BCF export include it too.
- **Not yet checked on a real file with folders.** If a file with test folders doesn't open or shows its tests wrongly, please send it so it can be fixed.
- If some clash tests can't be read, the ones that could are still shown, with a message saying so, instead of the file failing to open.

## 0.2.2

### Priority
- New **Priority** column, filter and grouping: High, Medium or Low, as set on clash groups in Navisworks 2026 or later. Each clash shows its group's priority.
- Priority is also in the Excel, CSV, HTML and BCF exports.

### Model file
- **Group by: Model file** replaces the two Item 1 and Item 2 groupings. Each clash is listed under both its files, whether that file is Item 1 or Item 2, in Element ID order. That file's element is shaded green.
- With a model file chosen in the filter, its clashes are listed under that file only.

### Columns
- Drag the edge of a column heading to change its width; the widths are remembered. Double-click the edge, or use *Columns › Usual column widths*, to go back.

### Update
- When no version has been published on GitHub yet, the Update window now says so instead of "It is the latest version".

## 0.2.1

### Fixes
- **Wrong Element IDs fixed.** 0.2.0 often showed the properties of a neighbouring object, so Element IDs, types and levels could be wrong for most clashes. Export your reports again with this version.
- Files that failed with "Unknown clash record class", "Unknown viewpoint class", "Unknown attribute class" or "Unknown fragment object class" now open.
- A few clashes showed a location of 0 and a missing item; they now read correctly.

### Models published from Autodesk Docs
- Items from models named "… - PUBLISH" or "… {3D}" now show their Element ID, category, family, type, level and IFC GUID.

### Statuses typed in Navisworks
- Custom statuses such as "Pending Confirmation" are shown beside the status, on group rows and in the clash details, and are in the Excel, CSV and HTML exports.

### Smaller changes
- In **All tests**, groups with the same name in different tests are listed separately.
- The Item 1 and Item 2 columns keep their width; a narrow list scrolls sideways.
- An item whose object was deleted from the model since the test ran shows "(object not in the model)".

## 0.2.0

### Find your clashes faster
- Filter by **assigned to**, **model file** and **level**, as well as status and text.
- **Group by** model file (sorted by Revit Element ID), assigned to, level, status or test, or show one plain list.
- **All tests** shows every test's clashes in one list.
- Choose which columns the list shows; the choice is remembered.
- Excel and CSV exports can include only the clashes the filters leave.

### See the model as Navisworks shows it
- **Navisworks view** opens each clash at its saved camera with the model's own colours.
- Optional section box around the clash, at the size you pick.
- Clash items can be highlighted in red and green, and the rest of the model greyed out.
- Larger models load faster: what is in view loads first and the rest fills in while you look around.

### Viewpoints and comments
- New **Viewpoints** tab with the consultant's saved viewpoints and folders.
- Each opens with its section planes, markups (clouds, arrows, text, lines) and comments, as in Navisworks.
- Look around freely, then go back to the saved view with one click.

### Updates
- New **Update** button: shows what changed, downloads the new version from the project's GitHub page and restarts into it.
- Downloads are checked against their published checksum before anything is replaced.

## 0.1.0

- First version: clash tests, results, item properties, 3D view of each clash, and Excel, HTML, BCF and CSV reports.
