# Roadmap

GitHub issues hold the current backlog. Recheck them before starting work. This page describes only merged behaviour as done.

## Current release

Splitpage **0.9.3**, dated **2026-12-30** ([v0.9.3](https://github.com/RetroGorilla/splitpage/releases/tag/v0.9.3)): shared scripts no longer send the folder paths of linked video files, **Undo** brings back only your own changes, more fixes against lost words, pictures and files, new phone navigation and clearer printed pages. A relay on 0.9.2 keeps working with it; update it to stop pictures being sent again when a shared script is opened or reconnects. A script kept in an older sharing format opens read-only. Storage stays at version 18. See its [operator notes](../CHANGELOG.md#for-relay-operators).

The previous release, [0.9.2](https://github.com/RetroGorilla/splitpage/releases/tag/v0.9.2) on 2026-12-24, closed many ways to lose words while saving, merging, sharing, restoring versions and typing on phones, and added **Compact beats**, a thinner rundown and desktop tab shortcuts. A relay on 0.9.1 keeps working with it. See its [operator notes](../CHANGELOG.md#for-relay-operators-1).

[0.9.1](https://github.com/RetroGorilla/splitpage/releases/tag/v0.9.1) on 2026-12-22 was a fix release for saving and unsaved text, merging, Production items, pasting, exports and the desktop app, plus links to one beat of a shared script (#2297). A relay on 0.9.0 keeps working with it; links to a beat need the relay on 0.9.1 to work in a browser.

[0.9.0](https://github.com/RetroGorilla/splitpage/releases/tag/v0.9.0) on 2026-12-20, made Post track tasks by beat (#2277), showed the selected beat in Production and Post (#2274), added approval status to Packaging (#2268), links web addresses automatically (#2272) and keeps more information when a CSV or Markdown export is imported again (#2295). A relay must be updated before Editor invite links (#2294) are used with it. Storage version 18 requires a verified backup. An older relay cannot open the upgraded data. See its [operator notes](../CHANGELOG.md#for-relay-operators-3).

[0.8.0](https://github.com/RetroGorilla/splitpage/releases/tag/v0.8.0) on 2026-12-10 added the Packaging step for thumbnails and titles, tags whose script words equal the item's name, the Tag field, the typed tag list and the caret toolbar, and cleaner pasting from Google Docs, Word, spreadsheets and web pages, plus a large batch of saving, desktop, shared-script, export, Writer and teleprompter fixes. [0.7.0](https://github.com/RetroGorilla/splitpage/releases/tag/v0.7.0) on 2026-12-02 added the Write, Split, Production and Post views and rich editing in shared scripts; [0.6.0](https://github.com/RetroGorilla/splitpage/releases/tag/v0.6.0) on 2026-11-30 added relay accounts, roles and **Saved to server**; collaboration first shipped in [0.5.0](https://github.com/RetroGorilla/splitpage/releases/tag/v0.5.0) on 2026-11-27.

The old plans used “3.x”, “4.0” and “4.1” as milestone names. See the remote tags and [releases](https://github.com/RetroGorilla/splitpage/releases) for shipped versions.

## Completed foundation

| Work | Evidence |
| --- | --- |
| Architecture milestones 0–7 and the later legacy reduction. The build starts at `src/bootstrap/main.ts`; `src/js/` and `src/legacy/` are gone. The old server and collaboration features were removed. | #906, #905; [implementation record](IMPLEMENTATION-PLAN.md) |
| Queue AQ-1–AQ-46 completed or closed. AQ-29 was replaced by AQ-32. Desktop voice extraction AQ-37 is merged, not waiting. | #1037 (closed summary); #982, #1016 |
| Shipped source converted to strict TypeScript. Generated JavaScript and `sw.js` remain. | #1042–#1079, #1082–#1118; [performance record](architecture/performance-record.md#typescript-conversion-e44e1d03-to-fd29b083) |
| Print-based PDF output and automatic layout checks replaced the old PDF generator. | #994, #998, #1015, #1000, #1004, #1024 |
| Scene headers, first-save title/version naming, and open tags. | #1028, #1029, #1031, #1027, #1026 |
| The default performance run reaches its images fixture again. | #1039, fixed by #1121 |

## Released in 0.4.3

| Work | Evidence |
| --- | --- |
| Scene/beat terminology and numbering; Scene prep production outline. | #1186, #1190, #1191, #1215 |
| Flow Writer replaced the old Writer. | #264, #1238; [design and measured results](WRITER-FLOW-PLAN.md) |
| The shared top bar meets all six requests, including the save status. #1167 is closed as completed. | [Adam's decision](https://github.com/RetroGorilla/splitpage/issues/1167#issuecomment-6730027512) |
| Attach files, copy local files beside the script, and carry bundled files on Save As. | #1277, #1267, #1281 |
| Export with files and confirmed Replace. Attach offers Copy / Move / Leave. Create bundle gathers outside files. | #260 items 1–3; #1294, #1310, #1311, #1319 |
| Scene header styling and in-place naming. | #1168 via #1313; #1166 via #1318 |
| By scene grouping in B-roll, Comments, Production and Gear. Items repeat in every scene that uses them; unplaced entries follow under No scene. | #1170; #1317, #1322 |
| Open-tag highlight, keyword suggestions, video-merge review, save/undo ownership, and thumbnail-merge fixes. | #1303, #1308, #1309, #1312, #1314 |
| An underline marks an open tag awaiting its name at the caret. | #1264 via #1331 |
| Browser target activation and stale browser-suite selectors fixed. | #1304, #1315, #1316 |
| Comment identity preferences update everywhere; unnamed-scene labels use their letter. | #1299, #1298 |
| Microphone selection, desktop-to-browser relay choice, and `@Name` assignment while tagging. | #1256, #1258, #1259, #1292 |
| Export dialog and Help explain Create bundle before exporting outside files. | #260 item 4; #1329 |
| Local media-heavy test bundle generator (developer tooling, not a starter or release asset). | #1325 via #1330; [usage](DEVELOPING.md#media-heavy-test-bundles) |
| Shoot view beats grouped under scenes in responsive cells, with filmed and current indicators. | #1159 via #1332 |
| Nested tags preserved through saves, clipboard, undo and merge; shown in production and exports. The editor no longer makes new ones. | #1201 via #1336, #1343, #1346 |
| Hide filmed beats beside the filmed count, Minimise / Show rundown, and Present ▸ Present in browser…; regrouped File menu and Help submenu. | #1163 via #1338, #1345 |
| Scene prep keeps an item's detail open and focus on the item after renaming. | #1326 via #1337 |
| Printed shot-list Notes lines spaced 8 mm apart for handwriting. | #1023 via #1334 |
| Desktop updates verify installer release name, tag, API digest and size. | #1288 via #1335 |
| Production and Gear By-scene views reuse cached document numbering. | #1344 via #1347 |
| Printed-output wording and beat multi-selection browser suites brought up to date. | #1339 via #1340; #1341 via #1342 |
| Roadmap, Help and contributor documentation refreshes. | #1327 via #1333, #1349 |

Scene descriptions (#1171) were closed as not planned. They are not queued work.

## Ships in 0.5.0

| Work | Evidence |
| --- | --- |
| Collaboration: the shared-document layer on standard Yjs (slices 1–8), the relay with versioned storage, invitations, pictures, limits and verified backups (Stage 3), and sharing, joining, leaving, the **Shared** pill and popover, link passwords, the desktop file copy, relay version history with edit-author names, presence with remote carets and selections, the offline notice, phone layouts and help (Stages 4 and 5). Release builds include it. | [Build status](collaboration/native-adapter-design.md#build-status); [Stage 4 and 5](collaboration/native-adapter-design.md#stage-4-and-5-sharing-joining-version-history-and-presence); [performance record](architecture/performance-record.md#collaboration-stage-4-and-5-624bf5a25-to-ac0d3bc4b) |

The owner's relay redeploy with storage version 8 and the restore drill are being handled separately during release preparation. Live `wss:` smoke checks from the packaged desktop app and a browser are part of relay validation.

## Ships in 0.5.1

| Work | Evidence |
| --- | --- |
| Shared scripts: production tags in Visual (toolbar and typed), `SFX:` / `Music:` sound cues in Audio and Writer, and typed `B-roll:` shots in Visual. Undo in a shared script keeps Production entries. | #1810, #1811, #1812; [native layer note](collaboration/native-adapter-design.md) |
| Shared typing no longer stops after a space in Audio or Visual; peers' carets leave a deleted beat. | #1808, #1809 |

## Ships in 0.6.0

| Work | Evidence |
| --- | --- |
| Shared version history keeps a version per changed relay store as Yjs snapshots. The owner names versions; unnamed ones fold into activity, day and week groups. **Show changes** compares a version with the previous one. Beat edit stamps are recorded to the minute. | #1815, #1818, #1819, #1820, #1822 |
| Shared version restore is available in release builds with a compatible relay. The owner can restore an earlier version for everyone, with a **Before restore** backup in version history. | #1821, #1823, #1825 |
| Owners can let editors name and rename versions with a per-script switch, off by default. | #1827 |
| Shared scripts can grow past the former 15 MB limit. A single transfer can carry up to 32 MiB on a fast enough connection. Relay status reports storage, growth and transfer usage, and the script list includes per-script usage. | #1828 |
| Relay operators can issue read-only Viewer invitations. Clients joining as Viewers must advertise Viewer support. Viewers can preview version history and save a separate copy. | #1830 |
| On Windows, **Open in the desktop app** focuses or reopens a shared script already on the device, or opens Join for the original invitation. | #1831 |
| The relay journals committed edits for crash recovery and reports updates awaiting verified recovery in private status. The relay adds support for durable receipts and upgrades storage to version 12 after backing it up. | #1832 |
| **Locate…** and **Choose media folder…** reconnect local files on each desktop device. Browser captions show file details and point to the desktop app or a web link. | #1833 |
| Read-only storage inventory reports per-script storage and reclaimable bytes in relay status and the owner command. | #1834 |
| Relay operators can purge deleted scripts by script ID or age, with a `--dry-run` preview. Automatic purge is off by default. Backups keep their copies until they rotate out or the operator removes them. | #1836 |
| Shared scripts show **Saved to server** once the relay confirms the current edits and their pictures. **Leave** warns before confirmation and offers **Save a copy first…**. | #1835, #1838 |
| Optional relay accounts with one-time device enrolment and revocable per-device credentials. | #1840 |
| Owner, Editor and Viewer membership, the Link, Approval and Members only join policies, and join approval in **Sharing & people**. | #1842 |
| Relay operators grant accounts a hosted-script cap and see storage by owner. A signed-in browser account with a grant can share a script. An account can claim a script shared before accounts. | #1847, #1853, #1852 |
| Ownership transfer offers, and the owner switch that lets account Editors restore versions. This upgraded the relay storage to version 17. | #1858, #1859 |
| **Open in the desktop app** joins through the device's relay account when it has access, and a Linux AppImage registers the link at startup. | #1866, #1863 |
| Presence icons beside **Shared** jump to a co-writer's beat; Writer shows them in its top bar. | #1846, #1855 |
| B-roll labels and shot names stay on one line, including older files. Shared tag edits stay undoable beside a deleted card or folded B-roll. The join dialog no longer opens the setup wizard. | #1845, #1816, #1814 |
| Deleting a comment removes every span of its mark; draft recovery keeps both sides of a competing comment edit; leaving an untouched beat with a comment inside a tag stores nothing. | #1865, #1864, #1867 |
| Help, the relay setup guide and the README cover relay trust, accounts, hosting grants, browser sharing, legacy claims, ownership transfer and the storage upgrade. | #1837, #1843, #1857, #1860 |
| Test and tooling fixes: PowerShell harness loopback invitations, Rundown lens sweep and glide timing, locale-independent clock suite, Leave Cancel coverage, the non-relay join check, the close-check smoke, shared media Open smoke, the Windows test-browser proxy, and typed tag completion moved into the tags feature. | #1826, #1829, #1854, #1848, #1849, #1850, #1851, #1841, #1856, #1844 |

## Ships in 0.7.0

| Work | Evidence |
| --- | --- |
| Write, Split, Production and Post in the top bar, the Beat sidekick with Beat and Comments tabs, and directional view transitions. | #1937, #1947, #1948, #1949 |
| Full-width Production (Items, B-roll, Prep, Shoot, People, Packing) and Post (All post, VFX & graphics, Music & SFX, Assets & paths) sheets with inspectors, CSV, category Print, movable and resizable columns kept per device and in app-data backups, and rundown beat or scene filtering. | #1930, #1935, #1939, #1940, #1942, #1943, #1944, #1946, #1950, #1954 |
| Optional file paths and links on production tags, through files, merge, undo, shared scripts and breakdown exports; desktop reveal and pick for Post assets; B-roll grouping by prop. | #1931, #1933, #1934 |
| Rich clipboard, inline formatting, links, Find replacement and multi-beat Writer selections in shared scripts. | #1956 |
| Save status as a symbol that stays calm while typing, filmed progress in the rundown, a top bar that no longer shifts, one scroll bar in Writer, and faster window resize, panel drag and zoom on long scripts. | #1945, #1951, #1952, #1953, #1955, #1960 |
| Cast and Music/SFX wrap symbols, which tag only words they touch; separate adjacent stage directions; Find keeps its selected occurrence. | #1872, #1900, #1878, #1876 |
| Gallery limits enforced on add and reported on open, paste, draft restore and reload, without dropping existing content; videos with shared thumbnails stay distinct. | #1887, #1913, #1915, #1927, #1928 |
| Title length, literal brackets, empty and padded titles, pipe titles in Markdown projects, Unicode file names, SplitShare `<` escaping and the stacked Markdown reader. | #1890, #1891, #1898, #1873, #1904, #1910, #1923 |
| Imports and exports: Word wrapped text, tracked insertions and header aliases, tab-separated columns, CSV formula guard. | #1874, #1875, #1877, #1879 |
| Editing fixes: undo from a focused script button, comment draft kept on backdrop click, phone Writer without Comments, tour above New Tab, Present beat count, zero-length rundown, reading speed and target validation, merged item notes, B-roll Delete from list, media detection from decoded runs. | #1893, #1881, #1883, #1892, #1905, #1909, #1886, #1882, #1911, #1880, #1916 |
| Tooling: Settings suite flake, dependency batch, performance record, CI test weights and batched CI gate cases. | #1871, #1925, #1924, #1941, #1957 |

## Ships in 0.8.0

| Work | Evidence |
| --- | --- |
| Packaging after Post: thumbnails with markup layers, titles, a feed preview and kept pairs, in local and shared scripts. | #2135, #2137, #2138, #2142, #2143 |
| Cast, Prop, Gear and Location words equal the item's name: tagging, pasting, renaming and merging rewrite the mentions, in local and shared scripts. | #2010, #2019, #2028, #2046, #2059, #2065, #2067, #2068, #2075, #1979 |
| The Tag field with item suggestions, the typed tag list, Tag on a tagged word to change its category, Edit tag in shared scripts, and the formatting toolbar by the caret. | #2085, #2088, #2091, #2092, #2093, #2094, #2097, #2098, #2099, #2077, #2126, #2130, #2134, #2136 |
| Pasting from Google Docs, Word, spreadsheets and web pages keeps headings, lists, numbering and tables and leaves out review comments, page backgrounds and stray lines. | #1995, #2002, #2003, #2050, #2052, #2053, #2054, #2066 |
| Saving and files: a first Save kept apart from a replacement script, a provisional picked file, the save queue after a failed Save As, Windows file locks, unreadable files reported on Open and Resume. | #1968, #1970, #1971, #2013, #2016, #2024, #2026, #2031 |
| Desktop: recovered drafts as unsaved copies, files opened during startup, unreadable files at restart, update checks that give up instead of hanging, Electron 45.6.1. | #1988, #1989, #2020, #2035, #2037, #2038, #2039, #2062, #2073 |
| Shared scripts: titles, spelling suggestions, add forms and open scene names kept through repaints, version-naming link setting, guests asking again, malformed marks kept readable, a notice when the local copy stops. | #1969, #1983, #1984, #1987, #1997, #2008, #2009, #2014, #2015, #2017, #2022, #2036, #2083 |
| Imports and exports: Word sound cues and stage directions, Markdown round trips and escaping, export dialog counts, comment numbers in print, history snapshot dates, merge review detail. | #1972, #1973, #1974, #1977, #1978, #1980, #1998, #1999, #2000, #2006, #2027, #2029, #2030, #2078 |
| Editing and views: Find in the top bar, title undo and placeholder, Writer caret, labels and beat menu, teleprompter place and beat mode, rundown focus and snippets, gallery and annotator fixes, sheet bulk-action counts, side-panel width, Esc, zoom slider, settings import. | #1964, #1965, #1975, #1981, #1982, #1985, #1986, #1990, #1991, #1993, #1994, #1996, #2001, #2004, #2005, #2007, #2011, #2021, #2023, #2025, #2032, #2033, #2034, #2040, #2042, #2043, #2044, #2045, #2047, #2048, #2049, #2051, #2057, #2058, #2076, #2079, #2080, #2081, #2082 |
| Documentation, tests and tooling: shorter user guide and README, release notes taken from the changelog, nightly desktop smoke on Windows, dependency updates, performance records, steadier suites and refreshed collaboration mutants. | #2018, #2056, #2061, #2063, #2070, #2072, #2074, #2086, #2087, #2089, #2095, #2096, #2127, #2128, #2141, #2144, #2145 |

## Parked and manual checks

[#1177](https://github.com/RetroGorilla/splitpage/issues/1177) (Follow My Voice responsiveness) is parked.

Decided on 2026-12-23 (Adam): review mode will not come back.

[COLLABORATION-PLAN.md](COLLABORATION-PLAN.md) is the plan of record for collaboration, Yjs on a self-hosted relay, except where the [native layer note](collaboration/native-adapter-design.md) and the Stage 4 and 5 decisions it records supersede it. Relay accounts, hosting grants and sharing from the browser app shipped in 0.6.0.

The [Windows checklist](WINDOWS-CHECKS.md) and the physical microphone check were waived for 0.5.0.

## Before starting

Read `AGENTS.md`, the issue and its latest owner decisions. The [old queue](AGENT-QUEUE.md) is finished. Historical plans and test records do not authorize new work. Use [RELEASING.md](RELEASING.md) when Adam calls a release.
