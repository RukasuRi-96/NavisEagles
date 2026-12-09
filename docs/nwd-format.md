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

## Objects

Records are serialised objects. A pointer is `0` (null), `1` then an id (a reference to an object already read), or a new id followed by the class and its fields.
**Ids are reused:** a reference means the latest object with that id read before it (`DefTable` in `PropertyStore.cs`).

## Clash data

- Root class `0x35`, tests `0x32`, groups `0x34`, results `0x33`.
- A test holds its name, comments, GUID, saved viewpoint, Selection A and B, tolerance (m), rules, type, last run time (Unix seconds), status and its children.
- A result holds the distance (m, negative for a hard clash), the two items as a leaf and a "composite" node (1-based pre-order node numbers in the selection tree), the clash point and box, the times found, approved and resolved, the status (0 New, 1 Active, 2 Reviewed, 3 Approved, 4 Resolved), the approver, the assignee and its viewpoint.
- Some trailing fields of groups and results aren't understood, so the reader finds where each record ends from the start of the next one and checks the record's fixed tail.
- A viewpoint is a position, a rotation quaternion (x, y, z, w; the camera looks down its local −Z with +Y up) and a vertical field of view in radians. The model is in metres with Z up.

## Properties

Revit values are stored in feet, square feet and cubic feet; Clash Viewer shows millimetres, m² and m³.
The Revit IFC GUID is computed from the element's UniqueId: the last 32 bits of the episode GUID are XORed with the element id, then the GUID is written in IFC base-64 (`Model/IfcGuid.cs`).
The `Element` category's `Id` and `IfcGUID` belong to the element's type, not to the element.

## Geometry

- Fragment records: class `0x0d`. Transforms `0x0e` (translation), `0x0f` (translation and rotation), `0x10` (translation, rotation as quaternion x y z w, scale), `0x11` (matrix).
  Materials `0x36` (diffuse colour, transparency). Geometry `0x5d` (bounding box, then `C` pointing to mesh blob `C − 1`).
- A mesh blob (`0x5e`) has positions, an optional "wedge" map packed with back-reference codes, then the triangle corner list.
  See `MeshDecoder` in `GeometryStore.cs`. Meshes that fail to decode are drawn as boxes.
