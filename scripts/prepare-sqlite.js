const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

function splitCsvLine(line) {
  const cells = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else quoted = !quoted;
    } else if (character === ';' && !quoted) {
      cells.push(value.trim());
      value = '';
    } else value += character;
  }
  if (quoted) throw new Error('Guillemet non fermé dans le CSV.');
  cells.push(value.trim());
  return cells;
}

function sessionsFromCsv(csvContent) {
  const lines = csvContent.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  const header = splitCsvLine(lines[0] || '').map((column) => column.toLocaleLowerCase('fr'));
  const columns = ['semaine', 'jour', 'horaire', 'module', 'professeur', 'salle', 'mode'].map((name) => header.indexOf(name));
  if (lines.length < 2 || columns.some((index) => index < 0)) throw new Error('CSV d’emploi du temps invalide.');
  const dayOffsets = { Lundi: 0, Mardi: 1, Mercredi: 2, Jeudi: 3, Vendredi: 4, Samedi: 5 };
  const counters = {};
  return lines.slice(1).map((line, lineIndex) => {
    const cells = splitCsvLine(line);
    if (cells.length < header.length) throw new Error(`Ligne ${lineIndex + 2} : colonnes manquantes.`);
    const [weekRaw, jour, horaire, moduleRaw, professeur, salle, modeRaw] = columns.map((index) => cells[index]);
    const weekNum = Number.parseInt((weekRaw.match(/\d+/) || [])[0], 10);
    if (!weekNum || dayOffsets[jour] === undefined || !/\d{1,2}h\d{2}\s*(?:à|-)\s*\d{1,2}h\d{2}/i.test(horaire)) {
      throw new Error(`Ligne ${lineIndex + 2} : semaine, jour ou horaire invalide.`);
    }
    const time = horaire.match(/(\d{1,2})h(\d{2})\s*(?:à|-)\s*(\d{1,2})h(\d{2})/i);
    const startTime = `${String(time[1]).padStart(2, '0')}:${time[2]}`;
    const endTime = `${String(time[3]).padStart(2, '0')}:${time[4]}`;
    const moduleCode = ((moduleRaw.match(/(M11\d)/i) || [])[1] || 'M111').toUpperCase();
    const moduleTitle = moduleRaw.replace(/^M11\d\s*/i, '').replace(/\(.*?\)/, '').trim() || moduleRaw;
    const baseId = `S${weekNum}-${jour.toLowerCase()}-${startTime.replace(':', '')}-${moduleCode.toLowerCase()}`;
    counters[baseId] = (counters[baseId] || 0) + 1;
    return {
      id: `${baseId}-${counters[baseId]}`,
      semaine: `S${weekNum}`,
      weekNum,
      jour,
      dayIndex: dayOffsets[jour],
      horaire,
      startTime,
      endTime,
      moduleCode,
      moduleTitle,
      moduleRaw,
      professeur,
      salle,
      mode: modeRaw === 'P' || modeRaw === 'D' ? modeRaw : 'NEANT',
      groupNote: (moduleRaw.match(/\((.*?)\)/) || [])[1]?.trim(),
      isCancelled: false,
      isCustom: false,
    };
  });
}

async function prepareSqlite() {
  console.log('🔄 Initialisation de la base SQLite et des assets PWA...');

  const rootDir = path.resolve(__dirname, '..');
  const publicDir = path.join(rootDir, 'public');
  const publicDataDir = path.join(publicDir, 'data');
  const dataDir = path.join(rootDir, 'data');
  const jsonPath = path.join(dataDir, 'agenda_db.json');
  const sqlitePath = path.join(dataDir, 'agenda_db.sqlite');
  const csvPath = path.join(dataDir, 'emploi_du_temps_SDSI_S1_S14_v3.csv');

  if (!fs.existsSync(publicDir)) {
    fs.mkdirSync(publicDir, { recursive: true });
  }
  if (!fs.existsSync(publicDataDir)) {
    fs.mkdirSync(publicDataDir, { recursive: true });
  }

  // 1. Copy sql-wasm assets to public/
  const sqlWasmSrc = path.join(rootDir, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  const sqlWasmJsSrc = path.join(rootDir, 'node_modules', 'sql.js', 'dist', 'sql-wasm.js');
  const sqlWasmInlineSrc = path.join(rootDir, 'node_modules', 'sql.js', 'dist', 'sql-wasm-inline.js');

  if (fs.existsSync(sqlWasmSrc)) {
    fs.copyFileSync(sqlWasmSrc, path.join(publicDir, 'sql-wasm.wasm'));
    fs.copyFileSync(sqlWasmSrc, path.join(publicDir, 'sql-wasm-browser.wasm'));
    console.log('✅ Copié: public/sql-wasm.wasm & public/sql-wasm-browser.wasm');
  } else {
    console.warn('⚠️ Introuvable:', sqlWasmSrc);
  }

  if (fs.existsSync(sqlWasmJsSrc)) {
    fs.copyFileSync(sqlWasmJsSrc, path.join(publicDir, 'sql-wasm.js'));
    console.log('✅ Copié: public/sql-wasm.js');
  }
  if (fs.existsSync(sqlWasmInlineSrc)) {
    fs.copyFileSync(sqlWasmInlineSrc, path.join(publicDir, 'sql-wasm-inline.js'));
    console.log('✅ Copié: public/sql-wasm-inline.js');
  }

  // 2. Regenerate the bundled data from the current CSV source of truth.
  if (!fs.existsSync(csvPath)) throw new Error(`CSV source introuvable : ${csvPath}`);
  const csvContent = fs.readFileSync(csvPath, 'utf8');
  const previousData = fs.existsSync(jsonPath) ? JSON.parse(fs.readFileSync(jsonPath, 'utf8')) : {};
  const data = {
    sessions: sessionsFromCsv(csvContent),
    tasks: [],
    settings: previousData.settings || { semesterStartDate: '2026-11-16', theme: 'dark' },
    csvHash: crypto.createHash('sha256').update(csvContent, 'utf8').digest('hex'),
  };
  fs.writeFileSync(jsonPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`✅ agenda_db.json régénéré depuis le CSV (${data.sessions.length} séances)`);

  // Copy JSON to public/data/agenda_db.json for offline PWA fetch
  fs.copyFileSync(jsonPath, path.join(publicDataDir, 'agenda_db.json'));
  console.log('✅ Copié: public/data/agenda_db.json');

  // 3. Create SQLite Database using sql.js
  const SQL = await initSqlJs();
  const db = new SQL.Database();

  // Create Schema
  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      semaine TEXT,
      weekNum INTEGER,
      jour TEXT,
      dayIndex INTEGER,
      horaire TEXT,
      startTime TEXT,
      endTime TEXT,
      moduleCode TEXT,
      moduleTitle TEXT,
      moduleRaw TEXT,
      professeur TEXT,
      salle TEXT,
      mode TEXT,
      groupNote TEXT,
      isCancelled INTEGER DEFAULT 0,
      isCustom INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      moduleCode TEXT NOT NULL,
      sessionId TEXT,
      semaine TEXT,
      dueDate TEXT,
      priority TEXT DEFAULT 'medium',
      completed INTEGER DEFAULT 0,
      createdAt TEXT,
      updatedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS sync_queue (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      payload TEXT,
      timestamp TEXT NOT NULL,
      status TEXT DEFAULT 'pending'
    );
  `);

  // Insert Sessions
  const insertSessionStmt = db.prepare(`
    INSERT OR REPLACE INTO sessions (
      id, semaine, weekNum, jour, dayIndex, horaire,
      startTime, endTime, moduleCode, moduleTitle, moduleRaw,
      professeur, salle, mode, groupNote, isCancelled, isCustom
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  if (Array.isArray(data.sessions)) {
    for (const s of data.sessions) {
      insertSessionStmt.run([
        s.id,
        s.semaine,
        s.weekNum,
        s.jour,
        s.dayIndex,
        s.horaire,
        s.startTime,
        s.endTime,
        s.moduleCode,
        s.moduleTitle,
        s.moduleRaw || '',
        s.professeur || '',
        s.salle || '',
        s.mode || 'NEANT',
        s.groupNote || null,
        s.isCancelled ? 1 : 0,
        s.isCustom ? 1 : 0,
      ]);
    }
  }
  insertSessionStmt.free();

  // Insert Tasks
  const insertTaskStmt = db.prepare(`
    INSERT OR REPLACE INTO tasks (
      id, title, description, moduleCode, sessionId, semaine, dueDate, priority, completed, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  if (Array.isArray(data.tasks)) {
    for (const t of data.tasks) {
      insertTaskStmt.run([
        t.id,
        t.title,
        t.description || '',
        t.moduleCode || 'M111',
        t.sessionId || null,
        t.semaine || null,
        t.dueDate || '',
        t.priority || 'medium',
        t.completed ? 1 : 0,
        t.createdAt || new Date().toISOString(),
        t.updatedAt || new Date().toISOString(),
      ]);
    }
  }
  insertTaskStmt.free();

  // Insert Settings
  const insertSettingStmt = db.prepare(`
    INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)
  `);

  if (data.settings) {
    for (const [key, val] of Object.entries(data.settings)) {
      insertSettingStmt.run([key, typeof val === 'object' ? JSON.stringify(val) : String(val)]);
    }
  }
  if (data.csvHash) {
    insertSettingStmt.run(['csvHash', data.csvHash]);
  }
  insertSettingStmt.free();

  // 4. Export SQLite binary
  const binaryData = db.export();
  const buffer = Buffer.from(binaryData);

  fs.writeFileSync(sqlitePath, buffer);
  console.log(`✅ Généré: data/agenda_db.sqlite (${buffer.length} octets, ${data.sessions?.length || 0} séances)`);

  fs.writeFileSync(path.join(publicDataDir, 'agenda_db.sqlite'), buffer);
  console.log('✅ Copié: public/data/agenda_db.sqlite');

  console.log('🎉 Préparation SQLite terminée avec succès !');
}

prepareSqlite().catch((err) => {
  console.error('Erreur préparation SQLite:', err);
  process.exit(1);
});
