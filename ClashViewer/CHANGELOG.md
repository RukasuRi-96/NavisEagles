# Changes to Clash Viewer

Each section below is shown in the program's **Update** window, so keep it short and written for engineers.
A release is published by pushing a tag such as `v0.2.0`; the section with that version number becomes its notes.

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
