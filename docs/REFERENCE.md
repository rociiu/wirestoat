# Wirestoat desktop reference

## Installation & first launch

Wirestoat runs on your computer. This website contains documentation and a fictional practice file. You do not need a web account to read the guide or work on a local project.

### Choose an installer

Check [GitHub Releases](https://github.com/rociiu/wirestoat/releases) for published packages. If no release is available, follow the instructions below to run from source.

| Platform | Package | First launch |
| --- | --- | --- |
| macOS | Apple Silicon or Intel DMG, or ZIP | Open the disk image or extract the archive. Drag Wirestoat into Applications. |
| Windows | x64 Setup EXE or portable EXE | Run Setup for an installed copy or open the portable executable directly. |
| Linux | x64 AppImage or DEB | Allow the AppImage to run as a program in file properties or install the DEB with your package manager. |

Community builds may be unsigned or ad-hoc signed. Check the download source and the release checksum manifest before opening a package. Follow your organization's software installation rules.

### Run from source

Install Git and Node.js 22.13 or newer with npm. In a terminal, run the following commands.

```sh
git clone https://github.com/rociiu/wirestoat.git
cd wirestoat
npm ci
npm run dev
```

Leave the terminal open while you work. The first install downloads Electron. If you only see a command prompt after installation, check that you ran the last command from the directory containing package.json.

### Confirm the app is ready

The Dashboard should show a project name. Open **Notes** and create a short note, then wait for **Stored locally**. Quit and reopen the app using the same operating system account. Select the same project and confirm your note is there.

Press **F1** to open the bundled guide. Its version matches your installed app. The web guide follows the repository and may include changes newer than your installation.

## Workspace reference

The project is the unit of organization. Several tabs can belong to the same project. Changing what is visible on screen does not move records between projects.

### Where to look

| Control | What it tells you | What you can do |
| --- | --- | --- |
| Project menu under the logo | Current workspace and its recent counts | Switch or create projects |
| Dashboard | Summary of the current project | Check that you opened the intended workspace |
| Sidebar | Which tool is open | Collapse it to icons and hover for labels |
| Top bar | Site filter and browser placement | Adjust the visible subset or dock the browser |
| Search | Commands and matching project content | Select the right result group before pressing Enter |
| Bottom left | Current project name | Open Project settings |
| Bottom right | Browser visibility and save state | Check that local edits finished saving |

### Which search should I use?

**Guide search** looks through documentation. It cannot see a project on your computer. On the website, press **/** to focus search. In the desktop guide, press **⌘F** or **Ctrl+F**.

**Command palette** looks up commands and project items. Press **⌘K** or **Ctrl+K**. For example, enter `Box office` to find the practice note from another workspace.

**Filter notes** looks only at note titles and body text. Try a short distinctive phrase. If the note vanishes while you edit, clear the filter and check the list again.

### Save states

- **Saving…** means there are pending changes. Wait before quitting or exporting.
- **Stored locally** means the pending edits have saved on this computer. Make a separate backup before migrating.
- **Save failed · Retry** lets you try again after correcting a local storage problem. Keep a private copy of unsaved text first.
- **Discard** gives up failed edits. Use it only if you can afford to lose those changes.

## Files & portability

Choose a format based on what the recipient needs to do next. A colleague reviewing a decision needs a different file from someone continuing an editable project.

### Format comparison

| Format | Contains | Open with |
| --- | --- | --- |
| `.wirestoat.json` | Editable project records, notes, findings, saved evidence and selected settings | Settings → Project → Import… |
| `.har` | HTTP archive with records and any included message content | HTTP History → Import HAR… |
| `report.md` | Markdown report with relative links to any exported images | Markdown viewer or text editor |
| `report.html` | Standalone printable full report | A local web browser |

### Moving to a second computer

1. Export the project from the original machine. Keep its original file untouched until the migration is verified.
2. Check that the file is within the **100 MiB** project import limit. Copy it to a private location on the second machine.
3. Open Wirestoat there and use **Settings → Project → Import…**. Confirm the new project name ends in **(imported)**.
4. Check a note, a finding and a saved attachment. Compare them to the originals. Browser profile data, window layout and the separate disk response cache are outside the export.

### Where the app stores data

The default profile includes the SQLite database `wirestoat.db` and window layout `window-state.json`. A custom profile can use a different directory.

| System | Default profile |
| --- | --- |
| macOS | `~/Library/Application Support/Wirestoat` |
| Windows | `%APPDATA%\Wirestoat` |
| Linux | `~/.config/Wirestoat` |

Use the project export controls to make a portable copy. Avoid moving individual database files while the application is running.

### Retention limits

The app restores up to **20,000** history records per project. The separate disk response cache defaults to **50 MB** per project and accepts settings from **0 to 500 MB**. A record can remain visible after its content has left the cache. Keep source archives and verify saved snapshots when a particular version matters.

## Report review checklist

Review the exported files as a reader would see them. Start with a private destination folder and open each format you intend to share.

### Before export

1. Confirm the project name and intended audience. A single finding may be sufficient.
2. Read the summary without relying on your working notes. State the decision, the evidence and the next action.
3. Check the status of each finding. The full report excludes **Resolved** and **False Positive** by default.
4. Open every saved snapshot. Check for missing or truncated text. Replace incomplete evidence or explain the limitation.
5. Leave redaction enabled and inspect the preview. Check titles, free text, private addresses and screenshots manually.

### After export

- **Markdown** — Open the report in a viewer and check every image. Keep the image files in the same relative locations if you move the folder.
- **HTML** — Open the file locally and use print preview. Check the page breaks, tables and images. If a PDF is needed, choose the operating system's PDF destination in the print dialog.
- **All formats** — Compare the titles and number of records with the intended list. Inspect the actual files for sensitive information. Text redaction does not alter screenshot pixels.

### Worked example

For the Moonrise sample, the reader should learn that the doors open at **19:30**, the show starts at **20:00** and the venue is the **Dome**. The proposed action is to update the admission time on the tickets. If the report only says “schedule changed,” the reader still has to reconstruct the decision.
