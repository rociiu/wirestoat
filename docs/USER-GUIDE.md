# Wirestoat user guide

Wirestoat is a desktop workbench for reviewing web activity and documenting your work. [Install the app](../README.md#download--install), then open **User Guide** in the sidebar, choose **Help → User Guide**, or press **F1**. The guide and its sample work offline.

| I want to… | Start here |
| --- | --- |
| Practice with fictional data | [Your first project](#your-first-project) · [Compare two schedules](#compare-two-schedules) |
| Arrange my workspace and find records | [Workbench & browser](#workbench--browser) · [History & annotations](#history--annotations) |
| Keep track of a decision | [Notes & links](#notes--links) · [Findings & evidence](#findings--evidence) |
| Share or move my work | [Reports & redaction](#reports--redaction) · [Backups & local data](#backups--local-data) |
| Look up a shortcut or recover my work | [Keyboard shortcuts](#keyboard-shortcuts) · [Troubleshooting](#troubleshooting) |

## Your first project

An observatory has two schedules for the same show. Did the start time change, or just the time the doors open? Compare the schedules and leave a note for the box office.

### Set up a practice space

1. Close the guide if it’s open. Open the project menu under the Wirestoat logo. Choose **New Project…**, enter **Moonrise**, and select **Create**.
2. Check the project name at the bottom left. Open **Notes** under **Organize**, then choose **Create note** or the **+** button.
3. Title the note **Box office handoff**. Use **Copy example** in the guide or copy the text below, then paste it into the writing area.

```text
Moonrise · Dome
Doors open at …
Show starts at …
Next step — confirm the time on the printed tickets.
```

### Check your work

Wait for **Stored locally** at the bottom right. Open **Dashboard**, then return to **Notes**. Type `tickets` in **Filter notes**. The note should appear even though the word is only in its body.

> **Keep your place.** Close this guide to work in the app. Press **F1** to return to your chapter. Continue with **Compare two schedules** when your note is ready.

## Compare two schedules

The sample is a HAR file, a saved record of two web responses. Both are fictional. You can complete this exercise without visiting a site or connecting to a server.

[Save the Moonrise sample](samples/moonrise.har)

### Load the sample once

1. Check that **Moonrise** is the current project. Open **HTTP History → Requests** and choose **Import HAR…**.
2. Select `moonrise.har`. Look for the confirmation that two requests were imported. Keep **All tabs** checked because the imported records have their own history separate from the active tab.
3. In the filter, enter `source:import`. Select the row ending in `/draft` and open **Response**. Look for the fields `doors` and `show`.

![HTTP History shows both imported schedules and the final response with doors set to 19:30.](screenshots/history.png)

### Read the difference

1. Right-click the draft row, choose **Compare With…**, then choose the row ending in `/final`. In **Comparer**, A should be the draft and B the final schedule. Use the double arrow to swap them if needed.
2. Check **Status** and **Size**. Both responses have status 200 and the same byte count. Under **Body**, choose **JSON structure** to see which field changed. **Text diff** shows the surrounding lines.
3. Return to **Notes** and fill in the times in your handoff. Include what stayed the same so the box office knows whether to change the show listing.

> **Answer key.** Doors moved from **19:00** to **19:30**. The show still starts at **20:00** in the Dome. Equal file sizes can hide a meaningful edit.

![Comparer highlights the change from 19:00 in the draft to 19:30 in the final schedule.](screenshots/comparer.png)

## Workbench & browser

The sidebar chooses what you work on. The top bar controls what you see beside it. The status bar tells you which project is open and whether your edits have saved.

![The Moonrise Dashboard shows two history records, one finding and one note.](screenshots/dashboard.png)

### Find your way around

**Dashboard** summarizes the current project. Select the project name above the sidebar tools to switch projects. The name in the status bar opens **Settings → Project**, where you can rename the current project.

**Search** opens the command palette. Type `appearance` to find a setting or `Box office` to find the sample note. Check the result group, use the arrow keys to select a result, then press **Enter**. Press **Esc** to cancel.

**User Guide** has its own search field. Enter a phrase from a message or a control. Use the up and down arrows to move between matching chapters. Press **Enter** to read the chapter and **Esc** to clear the search.

### Arrange the browser

1. Choose **Browser** in the top bar to show a pane beside the current tool. The three position controls put the browser on the left, right or top. Drag the divider to resize the pane. Double-click it to reset the split.
2. Choose **Browser** in the sidebar for a full view. Select **Notes** to return to writing. For more room, choose **View → Tool Only (Focus)**.
3. For a second monitor, choose **Detach browser** beside the top-bar Browser button. Choose **Re-dock browser** to bring the page back.

> **Hidden tabs stay open.** Hiding the pane preserves its tabs and page state. The status bar distinguishes **Hidden**, **Docked**, **Full view** and **Window**. Close tabs you have finished using.

### Make text easier to read

Open **Settings → Appearance**. Choose **Dark**, **Light** or **Follow System**. **Comfortable** gives rows more space. **Compact** fits more rows on screen. Changes apply immediately on this device.

![Appearance settings with the Light theme and Compact density selected.](screenshots/appearance.png)

## History & annotations

Use the two saved Moonrise records to practice organizing a busy list. An inline note belongs to one row. A project note can bring several rows together.

### Narrow the list

1. Open **HTTP History → Requests**. Select **All** in the row of filters and check **All tabs**. Choose **All Sites** in the top bar. If a scope filter appears, choose **All Traffic** to see the entire practice project.
2. Enter `source:import path:/schedule` to see both saved entries. Append `-path:/draft` to hide the draft. Clear the filter to bring it back.
3. Select the final row. **Request** shows what the client asked for. **Response** shows the schedule the server returned. **Headers** shows metadata such as the content type. **Timing** depends on what the archive recorded.

### Mark the version you used

Right-click the final row and choose **Highlight Blue**. Right-click again, choose **Add Inline Note…**, enter `printed tickets` and select **Save**. Filter by `color:blue note:tickets` to recover the marked row.

To undo these changes, choose **Clear Highlight** and save an empty **Edit Inline Note…** field. Clear the old filter if the row disappears.

### Search inside the schedule

Choose **Search Bodies**, enter `19:30` and select the matching result. It should open the final response. The regular `body:` filter reads request text. Use **Search Bodies** for saved response text.

> **Keep the original file.** The trash button clears captured records. To reset the view without removing data, clear the filter field and select **All**.

## Notes & links

Use Notes for working text, questions and decisions. A linked object is a shortcut back to a record in the project. Write down the important detail in the note itself in case the record disappears.

### Attach both versions

1. In **HTTP History**, right-click the draft row and choose **Add to Note…**. Select **Box office handoff** from the existing notes and choose **Add to note**.
2. Return to history and repeat for the final row. Back in **Notes**, **Linked objects** should now show two entries.
3. Select a linked summary to reopen its record. Use **Remove link** beside a summary to detach just that reference. The source record stays in the project.

![The Box office handoff note links to both versions of the schedule under Linked objects.](screenshots/notes.png)

### Find or revise a note

**Filter notes** searches titles and body text together, ignoring letter case. Press **Esc** in the filter to clear it. If an edit changes the only matching word, clear the filter to see the note in the list again.

The trash icon beside the title starts deletion. **Cancel** or **Esc** backs out of the confirmation. **Delete note** removes the whole note and its links.

### A reusable handoff

```text
Decision
What changed, and what stayed the same?

Source
Which version did I use, and when?

Follow-up
Who needs to do what next?
```

> **Writing for someone else?** Project notes stay in the project. Write the reader-facing summary in **Findings** if it belongs in an exported report.

## Findings & evidence

A finding is a structured record you can include in a report. For the sample, make an informational record of the schedule change. Leave unrelated scoring fields empty.

### Write the record

1. Open **Findings** and select **New finding** or **+**. Replace the title with **Moonrise doors now open at 19:30**.
2. Set **Status** to **Informational**. Status tracks the record’s progress. **Severity** is a separate rating. Use comma-separated tags such as `schedule, box office` to group related records.
3. Enter a short summary. Use **Show Steps / Impact / Fix** if the reader needs the source, effect and recommended action in separate fields.

```text
The final schedule moves admission from 19:00 to 19:30.
The Dome show still begins at 20:00.
Update the admission time on printed tickets and keep the show listing.
```

### Keep a snapshot

1. In **HTTP History**, right-click the final schedule and choose **Add to Finding…**. Select the existing Moonrise finding and choose **Add to finding**.
2. Return to **Findings**. Under **Evidence**, select the saved summary to review the snapshot. Check that the schedule is present. A snapshot can only include data available when you saved it.
3. Where **Open** appears beside a snapshot, use it to visit the original record. The saved copy remains readable even if the original drops out of history.

> **Choose the right attachment.** Use a note link to revisit a record. Use a finding snapshot to preserve the version you reviewed. Check every attachment before exporting.

## Reports & redaction

Choose the smallest report that answers the reader’s question. For the box office, the one Moonrise finding is enough. A full report also includes project information and other eligible findings.

### Share one finding

1. In **Findings**, select the record, wait for **Stored locally** and choose **Export / Redact Report…**. Leave redaction enabled.
2. Read the preview from title to evidence. Look for names, private URLs and free text that should stay local. If you need edits, cancel, correct the record and reopen the preview.
3. Choose **Copy Markdown** for text, or **Export Bundle Folder (MD + Screenshots)…** to save a folder. Open `report.md` and keep its screenshot files beside it so image links resolve.

![The report preview shows the Moonrise finding and its saved evidence with redaction enabled.](screenshots/report.png)

### Prepare a full report

Choose **Export All…** above the findings list. By default, **False Positive** and **Resolved** entries are omitted. Select **Include False Positive & Resolved** to include them. Check the preview for the intended titles and project name.

**Export HTML…** creates a standalone file you can open locally and print. **Export Bundle (MD + HTML + Images)…** creates a folder with `report.md`, `report.html` and any screenshot files. Open the actual output before handing it over.

> **Check the images yourself.** Automatic redaction masks recognized text patterns. It leaves screenshot pixels unchanged, including images embedded in HTML. Remove sensitive screenshots from the report before sharing. A zero mask count does not guarantee privacy.

## Backups & local data

Wirestoat saves work locally. Use a project export to move work between computers or make a dated backup. Use a report when someone only needs to read your conclusions.

### Make and verify a backup

1. Wait for **Stored locally**. Open **Settings → Project → Export…**. Save the file with a date, such as `Moonrise-2026-01-10.wirestoat.json`.
2. Choose **Import…** in the same panel and select the saved file. Wirestoat creates and opens a separate project with **(imported)** appended to its name. Close Settings if it remains open.
3. Open **Notes** and **Findings** in the imported copy. Check the handoff, the saved snapshot and the report preview. Use the project menu to return to the original.

![Project settings with Export and Import under Project files.](screenshots/backup.png)

### Know what travels

**Project JSON** includes notes, findings, settings and history records. It can contain private request headers and environment values. Store it privately. Browser profile data and the separate response body cache do not travel with it.

**HAR** is a traffic archive. It can contain private messages and headers. It does not carry your project notes or findings. **Import HAR…** adds records to the current project. Repeating the import creates additional rows.

**Markdown and HTML** are report formats. They are useful for review and printing. They cannot restore an editable project.

### Manage local storage

In **Settings → Network**, **Disk body cache** defaults to 50 MB per project. Set it to `0` and choose **Save** to keep new response bodies in memory only. **Clear** removes the disk cache. Saved finding snapshots are separate.

> **Before deleting a project**, verify a backup by importing it. **Settings → Project → Delete…** removes local project data. Wirestoat keeps at least one project, so the button is disabled when only one remains.

## Keyboard shortcuts

Use **⌘** on macOS and **Ctrl** on Windows or Linux. The shortcuts below show both versions in that order.

### Workbench

- `F1` opens the user guide. In guide search, press `Enter` to focus the article and `Esc` to clear a search or close the guide.
- `⌘K` / `Ctrl+K` opens the command palette.
- `⌘,` / `Ctrl+,` opens Settings.
- `⇧⌘N` / `Ctrl+Shift+N` creates a project.
- `⌘F` / `Ctrl+F` searches the guide while it is open. In the workbench it finds text in a supported editor or focuses the traffic filter.

### Window layout

- `⌘B` / `Ctrl+B` shows or hides the browser pane.
- `⌘\` / `Ctrl+\` switches between browser-only view and the last tool.
- `⇧⌘\` / `Ctrl+Shift+\` focuses the tool and hides the docked pane.

### Browser tabs

- `⌘L` / `Ctrl+L` focuses the address bar.
- `⌘T` / `Ctrl+T` opens a new tab.
- `⌘W` / `Ctrl+W` closes the active tab.
- `⌘[` / `Ctrl+[` goes back. `⌘]` / `Ctrl+]` goes forward.
- `⌘R` / `Ctrl+R` reloads the current page.

## Troubleshooting

Start with the project name and the message on screen. Many apparent gaps come from a filter, a different project or an unavailable cached copy.

### My edits say “Save failed”

Keep the editor open. Copy important unsaved text to a private local file. Check available disk space and whether you can write to your local profile folder. Choose **Save failed · Retry** in the status bar and wait for **Stored locally**. **Discard** abandons pending failed writes.

### My sample rows are missing

Check the project name. In **HTTP History → Requests**, enable **All tabs**, choose **All**, clear the text field and select **All Sites**. If a scope filter is present, choose **All Traffic**. Look for the two schedule paths before importing another copy.

### A response is missing after reopening

A history row can outlast its cached body. Check the saved finding snapshot or the original HAR. If necessary, import the sample into a fresh practice project. Increasing the cache limit cannot recover an evicted body.

### My report is missing a finding

Check that you chose **Export All…** in the correct project. Look at the finding’s status and the **Include False Positive & Resolved** checkbox. Text in the separate **Notes** workspace is outside the report.

### My backup will not open

Use **Settings → Project → Import…** for a Wirestoat project file. The importer accepts up to **100 MiB**. Check the file size and that the copy finished. Keep the original intact if a file is too large or came from a newer version.

### The project will not load at startup

Choose **Try again**. If the error persists, quit and reopen Wirestoat. When asking for help, include your OS, app version and the error wording. Remove private details and keep project files and archives out of public issue reports.
