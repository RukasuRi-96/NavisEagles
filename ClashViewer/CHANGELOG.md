# Changes to Clash Viewer

Each section below is shown in the program's **Update** window, so keep it short and written for engineers.
A release is published by pushing a tag such as `v0.2.0`; the section with that version number becomes its notes.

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
