# Release notes from CHANGELOG.md (newest version first, each under "## 1.2.3" or "## [1.2.3]"):
# the section of version v, then the sections of versions after "last" and before v, each under a
# "## From version ..." heading. Fails when there is no section for v.
#   awk -f release-notes.awk -v v=0.4.0 -v last=0.2.1 CHANGELOG.md
function num(s,    a) { split(s, a, "."); return a[1] * 1000000 + a[2] * 1000 + a[3] }
/^## / {
  on = 0
  if (match($0, /[0-9]+\.[0-9]+\.[0-9]+/)) {
    sv = substr($0, RSTART, RLENGTH)
    if (sv == v) { on = 1; found = 1 }
    else if (num(sv) < num(v) && num(sv) > num(last)) { on = 1; print ""; print "## From version " sv }
  }
  next
}
on { print }
END { if (!found) exit 1 }
