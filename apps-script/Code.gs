/**
 * Amrabad Tiger Reserve – Basecamp Monitoring Database
 * Entry service: lets basecamp watchers / officers add their daily picture report (DPR)
 * from the website. Each report becomes a new row in the BcampsDPR tab and the photo is
 * saved in the Drive folder "BcampsDPR_Images".
 *
 * ONE-TIME SETUP (sheet owner, about 5 minutes):
 *   1. Go to https://script.google.com → New project. Name it "ATR Basecamp Entry Service".
 *   2. Delete the empty function shown there and paste this whole file.
 *   3. Change ENTRY_PIN below to your own PIN and share it only with basecamp staff.
 *      Change OFFICE_PASSWORD to a different password for the office: it is needed to edit or
 *      delete a saved report. Until it is changed, edit and delete are refused.
 *   4. Deploy → New deployment → gear icon → "Web app"
 *        Execute as: Me      Who has access: Anyone
 *      → Deploy → Authorize access (allow Sheets + Drive) → copy the Web app URL (ends in /exec).
 *   5. Paste that URL into config.js → entryApiUrl on the website, and commit config.js to GitHub.
 * After changing this code later: Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy.
 */

const ENTRY_PIN = 'change-this-pin';             // <-- CHANGE THIS
const OFFICE_PASSWORD = 'change-this-password';   // <-- CHANGE THIS (office only: edit / delete reports)
const SPREADSHEET_ID = '1sFS9bRkFnqrS4IPnY9_iSrOwjoUwXeNBJxYrRMW4dCU'; // Basecampdata
const SHEET_NAME = 'BcampsDPR';                  // reports tab
const DELETED_SHEET = 'BcampsDPR_Deleted';       // deleted reports are moved here (tab is made automatically)
const MASTER_SHEET = 'Bcampdtls';                // basecamp master list
const PHOTO_FOLDER = 'BcampsDPR_Images';         // Drive folder for photos
const TZ = 'Asia/Kolkata';
const DESIGNATIONS = ['Basecamp watcher', 'Animal Tracker', 'Protection watcher'];

function doGet() {
  return json_({ ok: true, message: 'ATR Basecamp entry service is running.' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const req = JSON.parse(e.postData.contents);
    if (req.action === 'editReport') return json_(editReport_(req));
    if (req.action === 'deleteReport') return json_(deleteReport_(req));
    if (String(req.pin || '') !== ENTRY_PIN) return json_({ ok: false, error: 'Wrong PIN.' });
    if (req.action === 'ping') return json_({ ok: true });
    if (req.action !== 'add') return json_({ ok: false, error: 'Unknown action.' });

    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sh = ss.getSheetByName(SHEET_NAME);
    if (!sh) return json_({ ok: false, error: 'Sheet "' + SHEET_NAME + '" not found.' });
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
    const col = function (name) { return headers.indexOf(name); };
    const v = req.values || {};
    const camp = String(v.Basecamp_Name || '').trim();
    if (!camp) return json_({ ok: false, error: 'Basecamp name is missing.' });
    if (!String(v.Employee_name || '').trim()) return json_({ ok: false, error: 'Employee name is missing.' });
    if (DESIGNATIONS.indexOf(String(v.Designation || '').trim()) < 0) return json_({ ok: false, error: 'Designation must be one of: ' + DESIGNATIONS.join(', ') + '.' });
    if (!req.photo || !req.photo.data) return json_({ ok: false, error: 'Photo is missing.' });

    // Division / Range / Section / Beat / Compt_No always come from the master list.
    const m = ss.getSheetByName(MASTER_SHEET);
    if (m) {
      const mv = m.getDataRange().getDisplayValues(), mh = mv[0].map(function (h) { return String(h).trim().toLowerCase(); });
      const ni = mh.indexOf('basecamp_name');
      const row = mv.slice(1).filter(function (r) { return norm_(r[ni]) === norm_(camp); })[0];
      if (!row) return json_({ ok: false, error: 'Basecamp "' + camp + '" is not in the ' + MASTER_SHEET + ' tab.' });
      ['Division', 'Range', 'Section', 'Beat', 'Compt_No'].forEach(function (k) {
        const i = mh.indexOf(k.toLowerCase()); if (i >= 0 && String(row[i]).trim()) v[k] = row[i];
      });
      v.Basecamp_Name = row[ni];
    }

    // Date and time are set by the server (today, India time), not by the phone.
    const now = new Date();
    v.Picture_date = Utilities.formatDate(now, TZ, 'dd/MM/yyyy');
    v.Time = Utilities.formatDate(now, TZ, 'HH:mm:ss');

    // Next ID number
    const lastRow = sh.getLastRow(), idc = col('ID_No');
    let id = 1001;
    if (idc >= 0 && lastRow > 1) {
      const ids = sh.getRange(2, idc + 1, lastRow - 1, 1).getValues();
      id = ids.reduce(function (mx, r) { return Math.max(mx, Number(r[0]) || 0); }, 1000) + 1;
    }
    id = Math.max(id, lastDeletedId_(ss) + 1);   // never give a deleted report's number to a new one
    v.ID_No = id;

    // Photo → Drive
    const name = id + '.Picture.' + Utilities.formatDate(now, TZ, 'HHmmss') + '.jpg';
    const file = folder_().createFile(Utilities.newBlob(Utilities.base64Decode(req.photo.data), 'image/jpeg', name));
    try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (err) { /* domain policy may block */ }
    v.Picture = PHOTO_FOLDER + '/' + name;
    v.Picture_url = 'https://drive.google.com/file/d/' + file.getId() + '/view';

    const out = headers.map(function (h) { return Object.prototype.hasOwnProperty.call(v, h) ? v[h] : ''; });
    sh.appendRow(out);
    const r = sh.getLastRow();
    // Store date and time as real sheet dates/times, like the existing rows (sheet locale is dd/mm/yyyy).
    if (col('Picture_date') >= 0) sh.getRange(r, col('Picture_date') + 1).setValue(v.Picture_date).setNumberFormat('dd/mm/yyyy');
    if (col('Time') >= 0) sh.getRange(r, col('Time') + 1).setValue(v.Time).setNumberFormat('hh:mm:ss');
    ['Latitude', 'Longitude', 'ID_No', 'Compt_No'].forEach(function (k) {
      const c = col(k); if (c >= 0 && /^-?\d+(\.\d+)?$/.test(String(v[k]))) sh.getRange(r, c + 1).setValue(Number(v[k]));
    });
    return json_({ ok: true, id: id, row: r, values: v });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- edit / delete a saved report (office password) ----------

// Returns an error text, or '' when the password is right. 10 wrong tries stop edit/delete for 15 minutes.
function officeError_(password) {
  if (OFFICE_PASSWORD === 'change-this-password') return 'Edit and delete are not set up yet: set OFFICE_PASSWORD in the Apps Script.';
  const cache = CacheService.getScriptCache(), n = Number(cache.get('officeWrong') || 0);
  if (n >= 10) return 'Too many wrong passwords. Try again after 15 minutes.';
  if (String(password || '') === OFFICE_PASSWORD) return '';
  cache.put('officeWrong', String(n + 1), 900);
  return 'Wrong office password.';
}

// Finds the one row that is still exactly the report shown on the website.
function findReport_(req) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) return { error: 'Sheet "' + SHEET_NAME + '" not found.' };
  const data = sh.getDataRange().getDisplayValues();
  const headers = data[0].map(function (h) { return String(h).trim(); });
  const was = req.was || {}, id = String(req.id || '').trim(), idc = headers.indexOf('ID_No');
  if (!id || idc < 0) return { error: 'This report has no ID number, so it cannot be changed from the website.' };
  const hits = [];
  for (let i = 1; i < data.length; i++) {
    const same = String(data[i][idc]).trim() === id &&
      ['Basecamp_Name', 'Employee_name', 'Picture_date', 'Time'].every(function (k) {
        const c = headers.indexOf(k); return c < 0 || norm_(data[i][c]) === norm_(was[k]);
      });
    if (same) hits.push(i + 1);
  }
  if (!hits.length) return { error: 'This report was changed or deleted by someone else. Press Sync and try again.' };
  if (hits.length > 1) return { error: 'More than one report has this ID number. Correct it in the Google Sheet.' };
  return { ss: ss, sh: sh, headers: headers, row: hits[0], shown: data[hits[0] - 1] };
}

// Changes only the employee name and designation. Everything else stays as submitted.
function editReport_(req) {
  const bad = officeError_(req.password);
  if (bad) return { ok: false, error: bad };
  const f = findReport_(req);
  if (f.error) return { ok: false, error: f.error };
  const now = function (k) { const c = f.headers.indexOf(k); return c < 0 ? '' : String(f.shown[c]).trim(); };
  const v = req.values || {}, out = {};
  ['Employee_name', 'Designation'].forEach(function (k) {
    if (v[k] === undefined) return;
    const t = String(v[k]).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
    if (t !== now(k)) out[k] = t;
  });
  if (out.Employee_name === '') return { ok: false, error: 'Employee name is missing.' };
  if (out.Designation !== undefined && DESIGNATIONS.indexOf(out.Designation) < 0) return { ok: false, error: 'Designation must be one of: ' + DESIGNATIONS.join(', ') + '.' };
  Object.keys(out).forEach(function (k) {
    const c = f.headers.indexOf(k); if (c < 0) return;
    f.sh.getRange(f.row, c + 1).setValue(/^[=+\-@]/.test(out[k]) ? "'" + out[k] : out[k]);   // never a formula
  });
  return { ok: true, id: req.id, changed: Object.keys(out) };
}

// Moves the row to the BcampsDPR_Deleted tab, so a mistake can be put back. The photo stays in Drive.
function deleteReport_(req) {
  const bad = officeError_(req.password);
  if (bad) return { ok: false, error: bad };
  const f = findReport_(req);
  if (f.error) return { ok: false, error: f.error };
  let del = f.ss.getSheetByName(DELETED_SHEET);
  if (!del) {
    del = f.ss.insertSheet(DELETED_SHEET, f.ss.getSheets().length);
    del.appendRow(f.headers.concat(['Deleted_on']));
    del.setFrozenRows(1);
  }
  let dh = del.getRange(1, 1, 1, del.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  f.headers.forEach(function (h) { if (h && dh.indexOf(h) < 0) { dh.push(h); del.getRange(1, dh.length).setValue(h); } });
  const src = f.sh.getRange(f.row, 1, 1, f.headers.length), vals = src.getValues()[0], fmts = src.getNumberFormats()[0];
  const stamp = Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy HH:mm:ss');
  const at = del.getLastRow() + 1;
  if (at > del.getMaxRows()) del.insertRowAfter(del.getMaxRows());
  const target = del.getRange(at, 1, 1, dh.length);
  target.setNumberFormats([dh.map(function (h) { const i = f.headers.indexOf(h); return i < 0 ? '@' : fmts[i]; })]);
  target.setValues([dh.map(function (h) { const i = f.headers.indexOf(h); return h === 'Deleted_on' ? stamp : i < 0 ? '' : vals[i]; })]);
  SpreadsheetApp.flush();                                   // the copy is saved before the row is removed
  if (f.sh.getMaxRows() <= 2) f.sh.insertRowAfter(f.sh.getMaxRows());   // a sheet cannot lose its last data row
  f.sh.deleteRow(f.row);
  return { ok: true, id: req.id };
}

function lastDeletedId_(ss) {
  const del = ss.getSheetByName(DELETED_SHEET);
  if (!del || del.getLastRow() < 2) return 0;
  const c = del.getRange(1, 1, 1, del.getLastColumn()).getValues()[0].map(String).indexOf('ID_No');
  if (c < 0) return 0;
  return del.getRange(2, c + 1, del.getLastRow() - 1, 1).getValues().reduce(function (mx, r) { return Math.max(mx, Number(r[0]) || 0); }, 0);
}

function norm_(s) { return String(s || '').toLowerCase().replace(/[\s._\-()\/]+/g, ''); }
function folder_() {
  const it = DriveApp.getFoldersByName(PHOTO_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_FOLDER);
}
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
