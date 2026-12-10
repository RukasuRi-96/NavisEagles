# NWD format notes

Autodesk does not publish the NWD format. These notes record what Clash Viewer relies on.
They were worked out by studying NWD files only, not Navisworks itself.
The code in `ClashViewer/src/NavisEagles.Nwd` is the reference; the notes say where to look.

All numbers are little-endian.
Inside a section, `f64` and `u64` values are aligned to 8 bytes from the start of the section, and strings are a `u32` byte length followed by UTF-8, padded to 4 bytes.

## Container (`Container/NwdContainer.cs`)

- The file starts with a text line such as `#LcUStream-V1.1 binary double release C lichunk-008`.
- The table of contents is at the end: a second header line, then one zlib stream.
  The file ends with 8 bytes (a checksum), the table's offset (`u64`) and the first header line again.
- Each table entry has a name (e.g. `...\LcOpClashElement`), a `u32` kind, then `u64` offset, `u64` size and `u64` extra.
  - Kind 3: stored as-is.
  - Otherwise, if `extra` has 0 in its low 32 bits: one zlib stream.
  - Otherwise (`extra & 0xffffffff` = 4): chunked. The section begins with a `u32` chunk size, then zlib chunks, then a compressed index whose size is `extra >> 32`.
    The index is either `[n, n compressed sizes]` (properties) or `[blobs, n, n compressed sizes, blob sizes]` (geometry, 64 KB chunks).

## Sections used

| Section | Contents | Code |
|---|---|---|
| `LcOpClashElement` | Clash tests, groups and results | `Clash/ClashReader.cs` |
| `LcOpNwdLogicalHierarchy` | The selection tree (names, class names, flags) | `Model/Hierarchy.cs` |
| `LcOaPartitionProps` | Property categories, one per empty attribute slot of the tree, in tree order | `Model/PropertyStore.cs` |
| `LcOpNwdFragments` | Which geometry each tree node draws, with transforms, colours and bounding boxes | `Model/Fragments.cs` |
| `LcOpNwdGeometry` | Triangle meshes | `Model/GeometryStore.cs` |
| `LcOpSavedViewsElement` | Saved viewpoints and folders, with cameras, section planes, markups and comments | `Views/SavedViews.cs` |

## Objects

Records are serialised objects. A pointer is `0` (null), `1` then an id (a reference to an object already read), or a new id followed by the class and its fields.
**Ids are reused:** a reference means the latest object with that id read before it (`DefTable` in `PropertyStore.cs`).

## Clash data

- Root class `0x35`, tests `0x32`, groups `0x34`, results `0x33`.
- The root is `[class] [name "TestRoot"] [comments] [GUID] [u32] [u32 count]`, then that many entries.
  In the files seen (Navisworks 2026) every entry is a test.
  **Not yet confirmed:** Navisworks 2027 can put tests in folders. The reader assumes a folder is laid out like the root,
  `[class] [name] [comments] [GUID] [u32] [u32 count]` followed by its tests and sub-folders, with a class from `0x35` up.
  This is a guess from how the root and the viewpoint folders are stored; no file with test folders has been seen yet.
  If an entry can't be read, the tests read before it are kept and a warning says how many there are.
- A test holds its name, comments, GUID, saved viewpoint, Selection A and B, tolerance (m), rules, type, last run time (Unix seconds), status and its children.
- A result holds the distance (m, negative for a hard clash), the two items as a leaf and a "composite" node (1-based pre-order node numbers in the selection tree), the clash point and box, the times found, approved and resolved, the status (0 New, 1 Active, 2 Reviewed, 3 Approved, 4 Resolved), the approver, the assignee and its viewpoint.
  - The distance comes after `u32 0, i32 −1, u32 0`. Reading only the first two works whenever the distance's 8-byte alignment skips the third, which is why this was missed at first.
  - An item number `0xffffffff` means no object: the clash's object is no longer in the model (most such clashes are Resolved).
- Some trailing fields of groups and results aren't understood, so the reader finds where each record ends from the start of the next one and checks the record's fixed tail:
  - result: `[assigned to] [status name] [u32 child count]`;
  - group: `[string] [status name] [u32 priority] [u32 child count]`.
  The group priority is 0 when not set, 1 High, 2 Medium or 3 Low: the numbering Navisworks 2026 uses
  (as listed in the Clashtrix plug-in's help). It agrees with the files: groups of floors, walls and ceilings
  with no comments are 3 (Low), and the groups the consultant commented on are mostly 2 (Medium).
  No priority of a single clash or of a test has been found; in the files seen, every clash and test has the
  same values there, so none had one set.
  The shortest result tail is 12 bytes (an empty assigned-to, −1 and the child count) and must be accepted.
  The status name is `−1` for none, or a status typed in Navisworks (e.g. "Pending Confirmation"), which is shown beside the built-in status.
- A viewpoint pointer's class is 0 or 1 (both seen).
- A viewpoint is a position, a rotation quaternion (x, y, z, w; the camera looks down its local −Z with +Y up) and a vertical field of view in radians. The model is in metres with Z up.

## Selection tree

Nodes are models (`0x20`), groups (`0x35`) and geometry (`0x16`), each with a class name, flags and a list of attributes.
An attribute is either empty (`0`: its data is the next slot in the property section) or an inline transform after 12 bytes, aligned to 8: `0x27` (3 × 4 matrix and a `u32`) or `0x29` (position and rotation quaternion, on models published from Autodesk Docs).

## Properties

The tree's header lists how many empty attribute slots each storage chunk holds (about 10,000–20,000 each).
In the property section **each chunk starts on an 8-byte boundary**, padded with zeros: without this, every padded chunk shifts the properties of all later objects by one slot.
Check used: every Revit object's last category is `Properties` (Object ID, External ID), and for models published from Autodesk Docs the External ID ends in the hexadecimal Element ID shown in the object's name.

Models published from Autodesk Docs (names ending in "- PUBLISH" or "{3D}", class names `LcSvf…`) group properties as Revit does: Identity Data, Constraints (Level), Dimensions, IFC Parameters (IfcGUID, Type IfcGUID), Phasing, Properties (External ID = the Revit UniqueId).
Their tree is file › category › family › type › element `Name [Element ID]`.

Revit values are stored in feet, square feet and cubic feet; Clash Viewer shows millimetres, m² and m³.
The Revit IFC GUID is computed from the element's UniqueId: the last 32 bits of the episode GUID are XORed with the element id, then the GUID is written in IFC base-64 (`Model/IfcGuid.cs`).
The `Element` category's `Id` and `IfcGUID` belong to the element's type, not to the element.

## Geometry

- Fragment records: class `0x0d`. Transforms `0x0e` (translation), `0x0f` (translation and rotation), `0x10` (translation, rotation as quaternion x y z w, scale), `0x11` (matrix).
  Appearance `0x37`: `u32 flags`, the material, then (when `flags & 0x20`, on models published from Autodesk Docs) a material definition `0xb9` (`i32 −1`, JSON text, `u32`), then `u32 0x1b02`.
  Materials `0x36` (diffuse colour, transparency). Geometry `0x5d` (bounding box, then aligned to 8 bytes: 32 bytes and `C` pointing to mesh blob `C − 1`).
- A mesh blob (`0x5e`) has positions, an optional "wedge" map packed with back-reference codes, then the triangle corner list.
  See `MeshDecoder` in `GeometryStore.cs`. Meshes that fail to decode are drawn as boxes.

## Saved viewpoints (`Views/SavedViews.cs`)

- The section starts with a `u32` count of top-level items. Each item is a `u32` kind (0 viewpoint, 4 folder), its name, a `u32`, a 16-byte GUID and a `u32`.
  A folder then has a `u32` child count and its children, in the same layout.
- A viewpoint's camera: a `u32` object id, a `u32` class (0 or 1), then `f64`: position (3), rotation quaternion (4), aspect ratio, a height or field of view, near, far, and 6 values not used.
  - The height or field of view is the vertical field of view in radians for a perspective camera, and the view height in metres for an orthographic one.
    Clash Viewer takes a camera as perspective when that value is between 0 and 3, near is above 0 and far is more than 50 × near.
  - Navisworks doesn't clip an orthographic view at the camera position, so plan views often have the camera below the ground.
- A variable-length block follows. The section planes are found by looking for a `u32` 6 (the plane count) followed by an enabled flag (0 or 1), an alignment (0 to 12) and a unit normal.
  Each of the 6 planes is: `u32` enabled, `u32` alignment, then `f64` point (3), normal (3) and an in-plane axis (3).
  The point is the foot of the plane from the origin (distance × normal). The kept side is where normal · (x − point) ≥ 0.
- 0x90 bytes later come the markups: a `u32` count, then per markup a `u32` type:
  - 4: text: the text, then `f64` x and y.
  - 0 (line), 1 (ellipse), 5 (arrow, head at the second point), 6, 7: two points (`f64` × 4).
  - 2 (cloud), 3 (freehand): a `u32` point count, then the points.
  - Each ends with a style: `u32` thickness, `f64` red, green and blue (0 to 1), and a `u32` line pattern.
  - Points are in the camera's view plane: x from −w/2 to w/2 and y from −h/2 to h/2, where h is the view's height at distance 1 (perspective) or in metres (orthographic) and w = h × aspect.
- Then the comments: a `u32` count, each in the Clash Detective comment layout (author, text, time, status, id). The test file had no viewpoint comments, so this part is unconfirmed.
- Not read yet: hidden objects, colour and transparency overrides, and a viewpoint's own section box.
