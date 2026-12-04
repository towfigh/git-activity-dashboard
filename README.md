# Git Activity Dashboard

See daily lines added, lines deleted, files changed, and commits across local Git repositories.

## Run it

Install **Git** and **Node.js 18 or later**. Clone the dashboard once to enable in-page updates.

```sh
git clone https://github.com/towfigh/git-activity-dashboard.git
```

On Windows, open **Start Dashboard.cmd** in the cloned folder. On macOS or Linux, open a terminal in that folder and run:

```sh
node server.mjs --open
```

The dashboard normally opens at `http://127.0.0.1:4317`. Keep its terminal running. If **Start Dashboard.cmd** finds the same dashboard already running, press **Enter** or wait 10 seconds to reopen it. The menu also lets you start a second copy on a free port, stop the running server, or restart it on the same port. If another program owns the port, choose a free port or cancel. If the default port stays busy, the launcher checks whether the dashboard it last started on an alternate port is still running and offers to reopen it. The terminal prints the address it opens.

If you still have v1.2.0 or earlier running, press **Ctrl+C** in its original terminal once, then start the dashboard again to enable the Stop and Restart options. To show the same menu on macOS or Linux, run `node server.mjs --open --on-busy=ask`. Set `GIT_ACTIVITY_PORT` before starting if you prefer a particular port.

**Already using a ZIP?** Close its dashboard terminal once and clone the repository into a new folder. Start the cloned copy at the same address and port in the same browser profile to keep your saved folders and preferences. If you use a separate `dashboard.local.json` file for suggested folders, copy it into the new installation. Extracted ZIPs still run and show their update status in **Settings**.

## Update from the dashboard

The dashboard checks its own Git remote for stable releases. When it finds a newer version, the header shows **Update** with the version number. Click it to install the release, restart the local server and reload the dashboard. **Settings → App updates** shows the installed version and lets you check again. You can keep using the dashboard offline.

Updates use the dashboard clone's `origin`. The folders selected for activity reports stay local. If local edits or a divergent branch prevent an update, the dashboard explains the problem and preserves your work.

## Install as an app

Start the dashboard, then open its local address in Chrome or Edge. Click **Install app** in the header when it appears, or use your browser's install option. The dashboard opens in its own window with a Git Activity app icon. Installation is optional; the browser version works as before. The Install button is hidden in the standalone app and when the browser does not offer an install prompt.

The installed app still needs **Git**, **Node.js**, and the dashboard server running on this computer to read repositories. Start **Start Dashboard.cmd** (Windows) or `node server.mjs` before opening it. Installation does not start the server automatically. If the server is stopped, the app shows a start-server page with a **Retry** link. Your folder settings stay in the same browser profile; repository activity is not saved for offline use.

Keep the same address and port you used for installation. `localhost`, `127.0.0.1`, and different ports have separate browser settings and app identities. The in-page updater restarts the server and reloads the app for you. If you replace the files manually, restart the server and reload the app yourself. The offline cache contains the help page, its styling, its theme script and its icon.

## Appearance

Use the moon button beside **Settings** in the dashboard header to switch to dark mode, or the sun button to switch to light mode. The dashboard follows your device theme until you choose one. This browser remembers your choice for the current address and port.

## Load your history

The setup dialog opens the first time you use the dashboard. Use **Settings** in the header or **Edit** beside **Repositories** to reopen it later.

1. Click **Browse…** to choose a local Git repository folder, or type/paste its path. Then click **Add folder** and repeat for each repository. **Browse…** also works while editing an existing folder. Canceling the picker leaves the path unchanged. Use **Edit** to update a folder path or **Remove** to take a folder off the list.
2. Leave **Git author email** empty to use each repository's configured Git email, or enter the address recorded on the commits you want to see. If your address changed, you can enter the old address to see those commits even if the repository has a `.mailmap` alias. If neither is available, uncommitted changes still load and committed history asks you to set an email.
3. Choose your **Default date range** and click **Save and load**. The initial choice is **Last month**.

Folder browsing opens a native window on the computer running the dashboard and returns only the selected path; it does not upload folder contents. Windows uses the included Windows PowerShell folder dialog, macOS uses its folder chooser, and Linux uses Zenity or KDialog when installed. Typing or pasting a path works without a native picker. After updating an older dashboard, restart its server once to enable the new **Browse…** button.

Use the **Refresh activity** icon in the welcome banner to pick up new commits and working-tree edits. The small timestamp beside it shows the last successful update in your local time; partial loads are labeled separately, and failed requests do not advance it. Select repository cards at the top of the sidebar to include or exclude each folder, or use **All repositories** to select or clear the whole list. **Edit** manages the saved folders. In the sidebar's **Filters**, choose **Today**, **Last week**, **Last month**, **Last 6 months**, or **Last year**, or enter custom **From** and **Through** dates. Each preset ends today and includes both dates. **Today** follows your local calendar day and advances at midnight. Hover or tap on either chart to see the date, line changes, file count, and commits beside the selected day. You can also focus a chart and use the arrow keys.

**Changes to show** offers three views:

- **Committed** shows matching commits within the selected dates.
- **Uncommitted** shows the current staged, unstaged, and untracked files. Date controls are disabled because these changes have no commit date. The snapshot includes all authors and updates when you refresh activity.
- **All changes** combines committed history in the selected dates with the current working tree in the top totals and breakdown. The uncommitted file table appears separately; charts, activity summaries, and period comparison continue to show committed history only.

In the uncommitted file table, combine **File change** and **Staging** to narrow the list. Choose **Added** and **Unstaged (incl. untracked)** to see newly added files that still have unstaged changes. The matching count shows how many files are visible. The totals above the table still describe all selected repositories. The table lists each changed path, its state, and line counts. Staged and unstaged file counts can overlap when the same file has both kinds of edits. Line totals count the net change from HEAD to the working tree once, plus untracked file contents. Binary files contribute to file counts without line counts. Ignored files are excluded. Conflicts or unreadable files remain in the file counts with unavailable line counts clearly indicated. Untracked content inspection is bounded to 10 MiB per file, 64 MiB and 1,000 files per snapshot; skipped counts are disclosed. The dashboard does not stage, commit, or modify repository files.

**Change breakdown** shows the count and percentage for added and removed lines in the selected dates and repositories. If a file's line counts are unavailable, an asterisk marks the totals for the files that could be counted. Line percentages and project shares appear only when the selected line counts are complete. The breakdown also shows added, removed, and updated files, with renames included under updated. The file percentages count each change per commit, so a file touched in multiple commits contributes each time.

**Net line growth** is lines added minus lines deleted in the selected activity, including code, documentation, and configuration. It follows the repository, date, author, and changes-to-show filters in the same way as the line totals. Positive values mean a net addition, negative values a net removal, and zero means no net change. A star marks partial counts when included working-tree files have unavailable line counts. This measures net line contribution, not code quality or the total size of the project; it is not a growth percentage.

Saving settings closes the dialog and refreshes activity every time, even when the settings are unchanged. Cards and charts show animated placeholders while Git history loads, and filters are temporarily disabled. Loading indicators clear after success or an error; any repository errors appear on the dashboard so you can reopen Settings to correct them. Animations respect your system's reduced-motion preference.

The dashboard stores your folder list, author email, and default date range in your browser when you save the dialog. It also remembers your changes-to-show filter. Use the same browser profile and address to keep those settings across sessions.

**Project breakdown** shows lines added, lines deleted, file changes, commits, and each project's share of line changes. It follows the selected repositories, date range, and changes-to-show filter. File changes use the same per-commit counts as the change breakdown, plus current changed files when included. A star marks partial line totals, and unavailable values appear as a dash.

The welcome banner uses the first name from your configured Git user name. Set **Your name** in Settings to use a preferred name; this stays in your browser and does not change Git configuration. If no name is available, the greeting still works without one. Messages vary when activity reloads and use your local time, today's matching commits, and current uncommitted file counts for the selected projects. Historical date filters do not make old work appear as today's activity.

Under **Activity summary**, group results by day, calendar month, or calendar year. Averages include all periods in the chosen range, including periods without activity. **Avg. lines / hour** and **Avg. file changes / hour** divide the selected totals by 24 hours for every selected calendar day, including today and inactive days. They stay the same when you change the grouping and are not estimates of working hours. Most and fewest compare only periods with file or line changes. Line changes include additions and deletions. Monthly and yearly file counts add up the daily counts, so a file changed on multiple days counts once for each of those days.

**Period comparison** compares committed lines added, lines deleted, daily file counts, and commits with the immediately preceding range of the same length. Both ranges include their start and end dates and use the selected repositories and author filter. For example, November 18–24 compares with November 11–17. Each row shows the difference and percentage change; an increase from zero is labeled “from 0” instead of an undefined percentage. More activity is not labeled as better or worse.

The app reads the current branch in each repository and groups matching non-merge commits by author date in your browser’s time zone. Line totals sum each commit’s additions and deletions. File counts are distinct paths within each repository and day. A rename uses its destination path, and a changed binary file contributes to file counts. Uncommitted edits have no commit date.

## Summarize features from commits

In **Settings → OpenAI feature summaries**, enter your OpenAI API key and click **Save settings**. The dashboard saves it under your operating-system account, outside the Git checkout, so it survives restarts and updates. Leave the field blank to keep a saved key, enter a new key to replace it, or select **Remove key**. Changes take effect when you save. Each computer needs its own setup.

If you used v1.3.0 or earlier, enter the key once after installing v1.3.1. Those versions kept the key only in memory.

Windows encrypts the saved key with DPAPI for the current Windows user. On macOS and Linux, the dashboard stores the key as plain text in an owner-only configuration file.

Select the repositories and dates you want, then click **Generate summary** in the **Feature summary** panel. For a daily work summary, choose **Today**. OpenAI receives up to 100 matching commit titles and uses them to describe features and fixes. The dashboard applies your Git author filter locally. Code, diffs, folder paths, and uncommitted edits aren't collected for the request. Any information you write in a commit title is part of that title.

Generating a summary uses your OpenAI API balance. The dashboard contacts OpenAI only when you request a summary with matching commits.

## Publish a release

Share the dashboard repository's HTTPS clone URL for the initial install. Each person chooses their own local project folders.

For the next release, update the version in `package.json`, test the changes and push them to `main`. On GitHub, open **Releases**, draft a new release, create a matching tag such as `v1.1.1` on the tested commit, then publish it. The same release can be tagged from the terminal:

```sh
git tag -a v1.1.1 -m "Git Activity Dashboard 1.1.1"
git push origin v1.1.1
```

Use a new tag for every release. Cloned dashboards offer the update on their next check. Users can also open **Settings → App updates → Check for updates**.
