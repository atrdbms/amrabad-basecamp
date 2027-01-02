# Amrabad Tiger Reserve – Basecamp Monitoring Database

A static website (no server, no database) that reads the **Basecampdata** Google Sheet live
every time the page opens, so new basecamp reports appear automatically (press **↻ Sync** to reload).

## Files
- `index.html` – the page (ATR and Government of Telangana logos are built in)
- `config.js` – **the only file you normally edit**: titles, sheet ID and tab names, column names, map start point
- `app.js` – filters, charts, map, reports and export logic
- `style.css` – shared look (same as the Tiger Monitoring site), `basecamp.css` – basecamp additions

## Data
The site reads two tabs of the sheet:
- **BcampsDPR** – one row per daily picture report (ID_No, Basecamp_Name, Division, Range, Section, Beat,
  Compt_No, Employee_name, Designation, Picture_date, Time, Latitude, Longitude, Picture, Picture_url).
- **Bcampdtls** – the master list of basecamps with their location. It is used to show basecamps that
  have *not* reported, and to measure how far each photo was taken from its basecamp.

The sheet must stay shared as **Anyone with the link – Viewer**. Report photos (Picture_url) are shown
only if the photo files in Drive are also shared as "Anyone with the link"; otherwise an "Open photo" link is shown.
Basecamp names in BcampsDPR must match the names in Bcampdtls (case and spaces are ignored);
the site shows a warning listing any name it cannot match.

## Pages
- **Dashboard** – KPIs (basecamps, reporting / not reporting, reports, staff, average compliance, photos taken away
  from camp), day-wise trend, reporting status, designation, month-wise, range-wise and basecamp-wise charts,
  and latest reports (basecamp locations are on the GIS Map page).
- **GIS Map** – Google Satellite (with labels) basemap plus Google Satellite, Terrain, Esri imagery and OSM.
  Green basecamp pins = reported in the period, red = no report. Orange dots = where each photo was taken
  (red ring = more than 0.5 km from the basecamp). Click for details and photos.
- **⛶ Full screen** (top right of the GIS map) fills the whole screen with the map; *⚲ Show filter* opens the filter
  there. Press *✕ Exit full screen* or Esc to go back.
- **▲ Hide filter / ▼ Show filter** on the filter bar (all pages) folds it to one line that still lists the applied
  filters. The choice is remembered in that browser.
- **Selecting a basecamp** (Basecamp name filter, clicking its pin, or the 🛰 Map button on its card) highlights it and draws a
  10 km radius circle around it, ringing the other basecamps inside the circle (radius set in `config.js` → `selectRadiusKm`).
- **Boundary layers (KML)** (top-left of the GIS map): *Upload KML / KMZ* overlays reserve, division, range, beat or
  compartment boundaries on the satellite image. Each layer can be switched on/off, zoomed to (⌖) or removed (✕);
  click a boundary to see its name and attributes. Uploaded layers are remembered in that browser only.
  To show boundaries to **everyone**, upload the .kml files to this repository (e.g. a `kml` folder) and list them
  in `config.js` → `kmlLayers`, e.g. `{ name: "Beats", url: "kml/ATR_beats.kml" }`.
- **Basecamps** – one card per basecamp with latest photo, reports, days reported, compliance and last report.
- **Reports** – Abstract reports (basecamp-wise status, division / range / section / beat-wise abstracts,
  month-wise, employee-wise, non-reporting basecamps, photos taken away from camp, full report list),
  a **daily attendance register** (basecamp × day for a month) and a **pivot** (any two fields).
  Print / Save as PDF on letterhead, Excel (one sheet per table) and CSV.
- **Records** – all report rows, sortable; click a row to see it on the map.

## Add Report form (field data entry)
Menu **➕ Add Report** (direct link for staff: `https://atrdbms.github.io/amrabad-basecamp/#entry`, add it to the phone's home screen).
- Select the **Basecamp name** → Division, Range, Section and Beat fill in automatically from the Bcampdtls tab.
- **Date and time** are today's, filled in automatically (the sheet stores the server's India time).
- Select the **Employee name**. The names come from the Employee Database: first the staff posted at that basecamp, then
  the other basecamp staff of the same range. The **Designation** fills in by itself. Use *Name not in the list…* to type
  a name that is not in the Employee Database yet. The name is remembered on that phone.
- Enter the **Location** (optional).
- **Latitude & Longitude** are taken automatically from the phone's GPS (shows accuracy and distance from the basecamp).
- **Picture**: on a mobile the *Take picture* button opens the camera directly (no gallery upload). On a computer the
  camera button is switched off and a picture file is chosen instead. The picture is stamped with basecamp, date, time and GPS.
- **Patrol track** (optional): press **▶ Start track** before walking; the phone's GPS path is recorded (points
  more accurate than 50 m, every 5 m or more) and kept even if the page is reloaded. Keep the page open and the screen
  on while walking. On **Submit** the track is saved as KML text in the sheet's **kml** column (long tracks are
  simplified to at most 1,500 points so they fit in one cell). Tracks show as purple lines on the GIS map
  (toggle *Patrol tracks*), with length in km and a **⬇ KML** download for Google Earth.
- Each report becomes a new row in **BcampsDPR** (next ID_No) and the photo is saved to the Drive folder **BcampsDPR_Images**.

**One-time setup by the sheet owner (about 5 minutes):**
1. Go to **https://script.google.com → New project**, name it *ATR Basecamp Entry Service*.
2. Delete the empty `myFunction` and paste the whole of `apps-script/Code.gs` from this repository.
3. Change `const ENTRY_PIN = 'change-this-pin';` to your own PIN and share it only with basecamp staff.
4. **Deploy → New deployment** → gear icon → **Web app** → *Execute as*: **Me** · *Who has access*: **Anyone** → **Deploy**
   → **Authorize access** → choose the Google account that owns the sheet → *Advanced → Go to … (unsafe)* → **Allow**.
5. Copy the **Web app URL** (ends with `/exec`) and paste it into `config.js` → `entryApiUrl: "…"`, then commit `config.js`.
If you change `Code.gs` later: Deploy → Manage deployments → ✏ → Version: New version → Deploy (the URL stays the same).

## Edit and delete saved reports
Each row in **Latest reports** (Dashboard) and in **Records** has **✏ Edit** and **🗑 Delete**.
- **Edit** changes only the employee name and designation. The photo, basecamp, date, time and GPS can never be changed.
  The office password is needed to save.
- **Delete** has two steps: 1. check the report, 2. enter the office password. The row is moved to the tab
  **BcampsDPR_Deleted** (made automatically) and its photo stays in Drive, so a mistake can be undone by copying the row back.
- The office password is `OFFICE_PASSWORD` in the Apps Script. It is separate from the staff entry PIN and is checked by the
  script, not by the website. Ten wrong tries stop edit and delete for 15 minutes.

**To switch it on (sheet owner):** open the *ATR Basecamp Entry Service* project, note your current `ENTRY_PIN`, replace all
the code with `apps-script/Code.gs`, put your `ENTRY_PIN` back, set your own `OFFICE_PASSWORD`, then
Deploy → Manage deployments → ✏ → Version: New version → Deploy. The URL stays the same.

## Filters
Year, Month, Division, Range, Section, Beat, Basecamp name, plus Date from / Date to, With / Without photo and
search. Choose values and press **Apply**. Each list only shows values that exist for the other choices.
*Compliance* = days with at least one report ÷ days in the period (the date range, else the month/year chosen,
else first to last report date).

After changing app.js, config.js or the CSS files, raise the `?v=` number on their lines in `index.html`
so browsers load the new copy instead of an old cached one.

## Publishing (free) on GitHub Pages
1. Upload these files to a GitHub repository.
2. Settings → Pages → Source: *Deploy from a branch* → `main` / root → Save.
3. The site appears at `https://<username>.github.io/<repository>/`.

Note: Google's satellite tiles are used directly, which is fine for internal use; the Esri World Imagery layer
is a ready alternative in the layer switcher.
