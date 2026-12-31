# NWD format notes

Autodesk does not publish the NWD format. These notes record what NavisEagles relies on.
They were worked out by studying NWD files only, not Navisworks itself.
The code in `ClashViewer/src/NavisEagles.Nwd` is the reference; the notes say where to look.

All numbers are little-endian.
Inside a section, `f64` and `u64` values are aligned to 8 bytes from the start of the section, and strings are a `u32` byte length followed by UTF-8, padded to 4 bytes. A length of `−1` (`0xffffffff`) means no string.

**Files seen so far:** three NWDs saved in Navisworks 2026 by one consultant, and one NWD that holds
another NWD with 76 NWC files and 35 more NWC files appended to it, whose clash tests use the older layout below.
Each new kind of file has needed some of the additions marked *(older or appended files)* below.
NavisEagles reads each part of a file separately, so a part it can't read is reported and the rest still opens.

## Container (`Container/NwdContainer.cs`)

- The file starts with a text line such as `#LcUStream-V1.1 binary double release C lichunk-008`.
- The table of contents is at the end: a second header line, then one zlib stream.
  The file ends with 8 bytes (a checksum), the table's offset (`u64`) and the first header line again.
- Each table entry has a name (e.g. `...\LcOpClashElement`), a `u32` kind, then `u64` offset, `u64` size and `u64` extra.
  - Kind 3: stored as-is.
  - Otherwise, if `extra` has 0 in its low 32 bits: one zlib stream.
  - Otherwise (`extra & 0xffffffff` = 4): chunked. The section begins with a `u32` chunk size, then zlib chunks, then a compressed index whose size is `extra >> 32`.
    The index is either `[n, n compressed sizes]` (properties) or `[blobs, n, n compressed sizes, blob sizes]` (geometry, 64 KB chunks).
    Either may be followed by zeros up to a multiple of 8 bytes *(appended files)*.

## Sections used

| Section | Contents | Code |
|---|---|---|
| `LcOpClashElement` | Clash tests, groups and results | `Clash/ClashReader.cs` |
| `LcOpNwdLogicalHierarchy` | The selection tree (names, class names, flags) | `Model/Hierarchy.cs` |
| `LcOaPartitionProps` | Property categories, one per empty attribute slot of the tree, in tree order | `Model/PropertyStore.cs` |
| `LcOpNwdFragments` | Which geometry each tree node draws, with transforms, colours and bounding boxes | `Model/Fragments.cs` |
| `LcOpNwdGeometry` | Triangle meshes | `Model/GeometryStore.cs` |
| `LcOpSavedViewsElement` | Saved viewpoints and folders, with cameras, section planes, markups and comments | `Views/SavedViews.cs` |
| `LcOpBackgroundElement` | The view's background: plain, graduated or horizon, and its colours | `Views/Background.cs` |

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
  After the tree come the custom fields and statuses: records of class `0x36` "FieldRoot" and `0x37` "StatusRoot",
  laid out like the root, then other data (model references and the like). The tree ends at the first of them.
- **Two layouts.** Files from Navisworks 2026 have custom statuses, group priorities and approval fields; older files
  *(older or appended files)* have none of them. The reader tells them apart per test: after the test's status, a 2026
  test has `u32, i32 −1` and then its child count, so its first child starts 12 bytes on; an older test's starts 4 bytes on.
  When neither is clear, the test is read like the one before it.
- A test holds its name, comments, GUID, saved viewpoint, Selection A and B, tolerance (m), rules, type, last run time (Unix seconds), status and its children.
- A result holds the distance (m, negative for a hard clash), the two items as a leaf and a "composite" node (1-based pre-order node numbers in the selection tree), the clash point and box, the times found, approved and resolved, the status (0 New, 1 Active, 2 Reviewed, 3 Approved, 4 Resolved), the approver, the assignee and its viewpoint.
  - Before the distance comes the clash's **description** (a string, `−1` for none, e.g. "Pile cap to be checked"), then,
    in 2026 files only, a `u32`. The distance is aligned to 8 bytes. In older files the approver, approval time and
    resolved time are missing: the viewpoint pointer follows the status directly.
  - (Earlier note, now explained by the description:) the distance comes after `u32 0, i32 −1, u32 0`. Reading only the first two works whenever the distance's 8-byte alignment skips the third, which is why this was missed at first.
  - An item number `0xffffffff` means no object: the clash's object is no longer in the model (most such clashes are Resolved).
- What follows a record's viewpoint varies in length (the observed results have 56, 64 or 136 bytes there, so it
  probably holds lists such as hidden items or colour overrides) and isn't understood. So the reader:
  1. finds every record start by scanning for a class from `0x32` up followed by a printable name;
  2. reads each group or result field by field up to the end of its viewpoint;
  3. takes the record to end where the next record start is that reads the same way (or at least as far as its
     name, comments and GUID), and reads the record's last fields backwards from there:
  - result: `[assigned to] [status name] [u32 child count]`;
  - group: `[assigned to] [status name] [u32 priority] [u32 child count]`.
  A group holds the records that follow it, as many as its count. The records of a test are read only between the
  test's first child and the next test, folder or "…Root" record, so a record that can't be read never takes the
  following tests with it. At the end every record start in the tree that reads like a clash is counted; if more were
  found than read, a warning says so. Version 0.9.0 instead checked each candidate end against the tail, which
  failed on a group whose status had been set and cleared (stored with length 0, not −1): it took the group to hold
  no clashes and lost its place, so only the first 2 of 108 tests were listed.
- An empty text field (assigned to, status name) is stored with length `−1` or `0`. A non-empty one never ends in
  four zero bytes, so the two can't be confused when reading backwards.
  The group priority is 0 when not set, 1 High, 2 Medium or 3 Low: the numbering Navisworks 2026 uses
  (as listed in the Clashtrix plug-in's help). It agrees with the files: groups of floors, walls and ceilings
  with no comments are 3 (Low), and the groups the consultant commented on are mostly 2 (Medium).
  No priority of a single clash or of a test has been found; in the files seen, every clash and test has the
  same values there, so none had one set.
  In older files both tails are just `[assigned to] [u32 child count]`, with no status name or priority.
  The shortest result tail is 12 bytes (an empty assigned-to, −1 and the child count) and must be accepted.
  The status name is `−1` for none, or a status typed in Navisworks (e.g. "Pending Confirmation"), which is shown beside the built-in status.
- A viewpoint pointer's class is 0 or 1 (both seen).
- Navisworks' *Clashes* column for a test counts each clash group that holds clashes as one, plus the clashes in no
  group; groups left empty aren't counted. So a test with 159 clashes in 12 groups shows 12 there.
- A viewpoint is a position, a rotation quaternion (x, y, z, w; the camera looks down its local −Z with +Y up) and a vertical field of view in radians. The model is in metres with Z up.

## Selection tree

Nodes are models (`0x20`), groups (`0x35`) and geometry (`0x16`), each with a class name, flags and a list of attributes.

**Model files** (partitions) can hold model files *(appended files)*: an NWD appended to another keeps its own NWC files
as partitions inside its partition. NavisEagles lists only the innermost ones as model files.
After a partition's children comes a trailer that is not part of the tree: where the model came from (a file path, or
"lcodpldsvf0" and a link to a model on Autodesk Docs), and sometimes new objects of its own (lights, class `0x1b`).
The reader skips it by looking for the next new object of a node class whose id is at most 256 past the highest id so
far, followed by a plausible name.

An attribute is one of:
- `0`: empty; its data is the next slot in the property section.
- `1` then an id: a reference to an object read before. If that object is a property category, it belongs to this node.
- An inline object, each starting with a name (`−1` for none) and two `u32`, then aligned to 8:
  - `0x27`: a 3 × 4 matrix (12 `f64`) and a `u32`;
  - `0x28`: a position (3 `f64`) *(appended files)*;
  - `0x29`: a position and a rotation quaternion (7 `f64`) (models published from Autodesk Docs);
  - `0x1f`: a material, 14 `f64` (ambient, diffuse, specular and emissive colours, shininess, transparency) *(appended files)*.
- `0xc8`: a material reference: a name, two `u32`, and a pointer to a material definition `0xb9` (see Geometry) *(appended files)*.
- A property category (`0x56`, `0x42` or `0x4f`, laid out as in the property section) *(appended files)*.
  These are the object's own properties and do not take a slot of the property section.
  In the appended file, 31,424 objects keep their Revit properties (Element, Element ID, Level, Phase…) this way.

NavisEagles keeps the `0x27`, `0x28` and `0x29` values on their node (`Hierarchy.TransformsOf`) but doesn't apply them:
the geometry section's own fragment transforms already place the objects. One set of objects in an appended test file
(louvres) is still drawn about 20 m from where its clash points say it is; these node transforms may be the reason.

**Repeated objects** *(Revit NWC exports)*: a child can be `1` then the id of a node read before, an object used more
than once (a family's geometry shared by its instances). Navisworks numbers the tree's objects as if each use were a
whole copy of that node's subtree, and clash items and geometry refer to those numbers, so NavisEagles copies the
subtree there. A copy shares the property slots and inline properties of the first occurrence and takes no slots of its
own. Before this was read, every object after the first repeat pointed at the wrong item.

## Properties

A property category is `[id] [class] [display name, or −1] [class-name pointer] [u32] [u32 count]` and its properties.
The display name *(appended files)* is the name shown, such as "Location Data", when it differs from the internal one.
Two other kinds of category *(appended files)*:
- `0x42`: the Revit Element ID: a name, the class-name pointer (`LcRevitId`), a `u32`, then the id as an aligned `u64`.
  Shown as category "Element ID", property "Value".
- `0x4f`: hyperlinks: a name, the class-name pointer (may be null), a `u32`, a count, then per link a name, the address,
  a class-name pointer and a `u32`.

A property value of type 8 is usually an `f64`, but can be a name *(appended files)*: a reference to a Revit element such
as `Level "Level 1", #12345`. It is a name when the next `u32` is 1 (a reference) or the one after it is `0x34`
(a new name object).

The tree's header lists how many empty attribute slots each storage chunk holds (about 10,000–20,000 each).
In the property section **each chunk starts on an 8-byte boundary**, padded with zeros: without this, every padded chunk shifts the properties of all later objects by one slot.
Check used: every Revit object's last category is `Properties` (Object ID, External ID), and for models published from Autodesk Docs the External ID ends in the hexadecimal Element ID shown in the object's name.

Models published from Autodesk Docs (names ending in "- PUBLISH" or "{3D}", class names `LcSvf…`) group properties as Revit does: Identity Data, Constraints (Level), Dimensions, IFC Parameters (IfcGUID, Type IfcGUID), Phasing, Properties (External ID = the Revit UniqueId).
Their tree is file › category › family › type › element `Name [Element ID]`.

Revit values are stored in feet, square feet and cubic feet; NavisEagles shows millimetres, m² and m³.
The Revit IFC GUID is computed from the element's UniqueId: the last 32 bits of the episode GUID are XORed with the element id, then the GUID is written in IFC base-64 (`Model/IfcGuid.cs`).
The `Element` category's `Id` and `IfcGUID` belong to the element's type, not to the element.

## Geometry

- Fragment records: class `0x0d`. Transforms `0x0e` (translation), `0x0f` (translation and rotation), `0x10` (translation, rotation as quaternion x y z w, scale), `0x11` (matrix).
  Appearance `0x37`: `u32 flags`, the material, then (when `flags & 0x20`, on models published from Autodesk Docs) a material definition `0xb9`, then (when `flags & 0x08`) `u32 0x1b02`.
  Then, when `flags & 0x40`, a `u32` (0 or 1 seen; models appended in 2026).
  Flags 1, 9, 0x19, 0x21, 0x29 and 0x61 have been seen.
  A material definition is either `[i32 −1] [JSON text] [u32]` or *(appended files)* `[JSON text] [i32 −1] [u32 n]`
  and n image files, each `[path]` and then either `[u32 0] [u32]` (the path only) or `[u32 1]` and the image itself
  (NWC models exported in 2026): a source name ("navis"), the file type ("png"), the size as an 8-byte-aligned `u64`,
  the bytes, then padding to 4 bytes (`Reader.SkipMaterialImage`). The selection tree's materials (`0xc8`) use the same layout.
  Materials `0x36`: 13 `f32` (ambient, diffuse, specular and emissive colours as RGB from 0 to 1, then the shininess),
  then an `f32` transparency (0 for most objects, 0.9 for clear glass). NavisEagles draws the diffuse colour.
  Before 0.8.1 the shininess (often 0.244, 0.5 or 0.6) was read as the transparency, which made about a third of
  the objects see-through and their colours pale. Geometry `0x5d` (bounding box, then aligned to 8 bytes: `f64` × 3, the position the geometry was stored around (zero in
  older files), 8 bytes not understood, and `C` pointing to mesh blob `C − 1`). A fragment whose transform pointer is null
  sits at that position (pipe and duct lengths in some MEP models, first seen in December 2026: checked by their touching
  the placed fittings of the same model). A fragment with a transform ignores the position: its transform alone places it
  (checked against the same objects in another file of the same station).
- A mesh blob (`0x5e`) has positions, an optional "wedge" map packed with back-reference codes, the normals, then a
  face header `(0, n, b, n)` for n faces of b bits each and the face data (`(n × b + 31) / 32` words):
  - b = 3: the faces are triangles (models published from Autodesk Docs; the leading 0 may be missing).
  - otherwise each face's b bits are its number of corners, packed from the high bit of each word: polygons, in models
    exported from Revit as NWC. NavisEagles splits them into triangles (a fan for 3 or 4 corners, else ear clipping).
  - Then a corner count and the corner stream, with the same back-reference code. A count of 0 means the faces use the
    wedges in order.
  - A few NWC meshes have wedges naming a position past the stored ones; those faces are left out.

  See `MeshDecoder` in `GeometryStore.cs`. Meshes that fail to decode are drawn as boxes.

## Saved viewpoints (`Views/SavedViews.cs`)

- The section starts with a `u32` count of top-level items. Each item is a `u32` kind (0 viewpoint, 4 folder), its name, a `u32`, a 16-byte GUID and a `u32`.
  A folder then has a `u32` child count and its children, in the same layout.
- A viewpoint's camera: a `u32` object id, a `u32` class (0 or 1), then `f64`: position (3), rotation quaternion (4), aspect ratio, a height or field of view, near, far, and 6 values not used.
  - The height or field of view is the vertical field of view in radians for a perspective camera, and the view height in metres for an orthographic one.
    NavisEagles takes a camera as perspective when that value is between 0 and 3, near is above 0 and far is more than 50 × near.
  - Navisworks doesn't clip an orthographic view at the camera position, so plan views often have the camera below the ground.
- A variable-length block follows (it holds the avatar's name, such as `construction_worker`). The section planes are found by looking for a `u32` 6 (the plane count) followed by a state (0 to 2), an alignment (0 to 12) and a unit normal.
  Each of the 6 planes is: `u32` state, `u32` alignment, then `f64` point (3), normal (3) and an in-plane axis (3).
  The state follows the viewpoint XML's `default`, `enabled`, `disabled`: 0 never used, 1 cuts, 2 used and then switched
  off (it keeps its position and does not cut). State 2 was first seen in a file saved in December 2026.
  After the six planes, two `u32` (0 or 1, probably *link section planes*; then the current plane, 0 to 5) start the 0x90 bytes of the section box.
  The point is the foot of the plane from the origin (distance × normal). The kept side is where normal · (x − point) ≥ 0.
- 0x90 bytes later come the markups: a `u32` count, then per markup a `u32` type:
  - 4: text: the text, then `f64` x and y.
  - 0 (line), 1 (ellipse), 5 (arrow, head at the second point), 6, 7: two points (`f64` × 4).
  - 2 (cloud), 3 (freehand): a `u32` point count, then the points.
  - Each ends with a style: `u32` thickness, `f64` red, green and blue (0 to 1), and a `u32` line pattern.
  - Points are in the camera's view plane: x from −w/2 to w/2 and y from −h/2 to h/2, where h is the view's height at distance 1 (perspective) or in metres (orthographic) and w = h × aspect.
- Then the comments: a `u32` count, each in the Clash Detective comment layout (author, text, time, status, id). The test file had no viewpoint comments, so this part is unconfirmed.
- Not read yet: hidden objects, colour and transparency overrides, and a viewpoint's own section box.

## Background and lighting

- `LcOpBackgroundElement`: a `u32` mode (0 plain, 1 graduated, 2 horizon), a `u32`, then colours as `f64` RGB from 0 to 1:
  the plain colour; the graduated top and bottom; the horizon's sky, sky at the horizon, ground at the horizon and
  ground; then one more `f64` (`Views/Background.cs`). The files seen so far use a blue graduated background.
- `LcOpHeadlightElement` (16 bytes) holds the headlight's ambient (0.3) and intensity (1.0) as `f64`; `LcOpLightsElement`
  holds the scene lights. NavisEagles doesn't read them: its own lighting is tuned to look like Navisworks' *Shaded*
  mode with *Full Lights*, with the colours kept in display (sRGB) space as Navisworks does.
- `LcOpShadOverridesElement`: a `u32` count, then per entry a `u32` object id and a `u32` (0x101 seen), then a `u32`.
  In the one file with entries, the objects had the same colour as their neighbours, so these are not colour
  overrides; what they are is not known. Where Navisworks keeps colour overrides set with *Override Color* is not
  known yet.

## Units

No field giving the file's length unit has been found. Instead, every saved camera (clash
viewpoints and saved viewpoints) carries the walk-through **avatar**: radius, height, eye height and step, as `f64`
just after the camera. Navisworks' default avatar is 1.8 m tall, so the median height ÷ 1.8 gives the units per metre,
snapped to metres, feet, inches, centimetres or millimetres when within × 1.25 (`NwdDocument.DetectUnits`).
A file with no cameras is taken to be in metres.
In a file in feet, clash distances, test tolerances, clash points and coordinates are all in feet; NavisEagles shows
them in metres. Revit property values are always in feet (see Properties).

## Review export: Navisworks viewpoints XML (`Review/NavisXml.cs`)

Review comments are not written into the NWD. They are exported as the XML that Navisworks' own *Export Viewpoints*
and *Import Viewpoints* use, whose schema Autodesk ships with Navisworks (`nw-exchange-12.0.xsd`).
- The root names the schema as `xsi:noNamespaceSchemaLocation="http://download.autodesk.com/us/navisworks/schemas/nw-exchange-12.0.xsd"`,
  exactly as Navisworks' own exports do. Version 0.8.0 left out `/us`, and Navisworks Manage 2027 answered
  "The import failed". Numbers are written with ten decimals, as Navisworks writes them.
- `exchange` (with `units`) › `viewpoints` › `viewfolder` › `view`. Each view holds a `viewpoint`, a `clipplaneset`,
  `comments` and `redlines`, in that order.
- Camera: `projection` is `persp` or `ortho`; `height` is the vertical field of view in radians (persp) or the view's height
  (ortho). The rotation is a quaternion (`a`, `b`, `c`, `d` = x, y, z, w) that turns the default camera, which looks
  down −Z with +Y up.
- Section planes: six `clipplane` slots, each `n · x = d`, keeping the side the normal points to (the *Top* plane has
  normal (0, 0, −1)). Unused slots are written disabled. A section box is `mode="box"` with a `box` and a
  `box-rotation`. A box squared to the model has the identity rotation. A box turned with *Align to surface* is
  written as its extent along the model axes about the box's centre, with the box's turn as the rotation
  (`Review/TurnedBox.cs`). That reading of `box-rotation` is an assumption, not yet checked in Navisworks.
- Markups: `rlcloud`, `rlarrow`, `rlline`, `rlellipse` and `rltext`. There is no freehand element, so a freehand stroke is
  written as lines.
- A cloud's points are not its outline: Navisworks draws one arc between each pair of points, so corner and bulge
  points take turns (`Clouds` in `Review/Review.cs`). A file from 0.8.1 that wrote the four corners of a box imported into
  Navisworks Manage 2027 as a single arc. NavisEagles now writes about 16 arcs round the box, each
  bulging outwards. The points are assumed to be in the same camera-plane coordinates as the markups in the NWD
  (see Saved viewpoints); no example exported by Navisworks with markups has been checked yet.
- Reading (Review › *Import XML*, and *Load XML* in Viewpoints) takes any text encoding (UTF-8 as Navisworks writes
  it, UTF-16, or a single-byte encoding the declaration names) and ignores a namespace another tool may have added.
  Comment statuses are `new`, `active`, `approved` and `resolved`. A view with no `guid` gets one made from its
  position in the file, its name, folders and camera, so reading the same file again gives the same viewpoints.
  Clash test (`batchtest`) and selection set XML hold no viewpoints and are refused with a message saying so.
- The unit tests check the export's structure. During development it was also validated against the full schema,
  which is Autodesk's and isn't kept in this repository.
