import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { settings as broken } from "./broken.ts";
import { settings as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const renameWithoutFsync: Exhibit = {
  slug: "rename-without-fsync",
  title: "The empty settings file",
  room: "Disks",
  year: 2014,
  difficulty: "easy",
  summary:
    "Write a new file, rename it over the old one: atomic, and yet the file is empty after a " +
    "power failure.",
  story: [
    "A program wants to replace its settings file. Overwriting it in place is risky, since a " +
      "crash halfway leaves half a file. So it writes a new file and renames it over the old " +
      "one. The rename is atomic, so everyone sees either the old settings or the new ones. " +
      "That is true while the machine is running.",
    "On the disk, a file name and the contents it points to are two separate things, and they " +
      "may be written in any order. If the new name gets there first and the power fails, the " +
      "name points to a file whose contents never arrived. The user finds an empty file. The " +
      'documentation of the ext4 file system calls this the "zero-length" problem and describes ' +
      "a workaround it applies for the many programs that get this wrong.",
    "The fix has two parts. An fsync of the new file before the rename makes sure that there " +
      "is something for the name to point to. An fsync of the directory after it makes sure " +
      "that the rename itself survives. Without the second part the file is intact, but may be " +
      "the old one, although the user was told that the new settings are saved.",
    "A study in 2014 found crash vulnerabilities of this and similar kinds in well-known " +
      "applications. Whether they show depends on the file system and its options.",
  ],
  lookAt: [
    "Three quick steps: write `settings.new`, rename it, tell alice it is saved.",
    "The power fails 10 ms later. The disk had taken the rename, but none of the contents.",
    "After the restart `settings` exists and is empty.",
  ],
  sources: [
    {
      title: "Pillai et al.: All File Systems Are Not Created Equal, OSDI 2014",
      url: "https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-pillai.pdf",
      note:
        "Figure 1 shows a rename in Git that needs the earlier appends to be on the disk. " +
        "Section 4.4 discusses safe renames and why an fsync of a file may not cover its " +
        "directory entry.",
    },
    {
      title: "Linux kernel documentation: ext4, option auto_da_alloc",
      url: "https://www.kernel.org/doc/html/latest/admin-guide/ext4.html",
      note:
        "Describes replacing a file by rename without fsync as a common mistake, and how " +
        "ext4 softens it.",
    },
    {
      title: "Linux manual: fsync(2)",
      url: "https://man7.org/linux/man-pages/man2/fsync.2.html",
      note: "States that a directory needs an fsync of its own.",
    },
  ],
  simplifications: [
    "The simulated file system does not order contents before renames. Some real ones do, in " +
      "some modes, and then the first half of the bug stays hidden.",
    "The simulated disk writes names in the order they changed, and file contents " +
      "independently of them.",
  ],
  code: code["rename-without-fsync"],
  program: "settings",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "saved settings survive" },
  budget: { broken: 20, fixed: 5000 },
  odds: { failures: 7861, runs: 20000 },
};
