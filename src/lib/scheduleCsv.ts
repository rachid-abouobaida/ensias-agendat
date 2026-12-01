import { DAY_OFFSETS, MODULE_METADATA } from './constants';
import { parseHoraire } from './dates';
import { ModeType, Session } from '@/types';

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ';' && !quoted) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += character;
    }
  }

  if (quoted) throw new Error('Guillemet non fermé dans le CSV.');
  cells.push(cell.trim());
  return cells;
}

/** Parse and validate the semicolon separated schedule format used by ENSIAS. */
export function parseScheduleCsv(csvContent: string): Session[] {
  const lines = csvContent.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error('Le fichier CSV ne contient aucune séance.');

  const header = parseCsvLine(lines[0]).map((column) => column.toLocaleLowerCase('fr'));
  const requiredColumns = ['semaine', 'jour', 'horaire', 'module', 'professeur', 'salle', 'mode'];
  const positions = requiredColumns.map((column) => header.indexOf(column));
  if (positions.some((position) => position < 0)) {
    throw new Error('En-têtes CSV invalides. Colonnes attendues : Semaine;Jour;Horaire;Module;Professeur;Salle;Mode.');
  }

  const sessions: Session[] = [];
  const idCounters: Record<string, number> = {};
  for (let lineIndex = 1; lineIndex < lines.length; lineIndex += 1) {
    let cols: string[];
    try {
      cols = parseCsvLine(lines[lineIndex]);
    } catch (error) {
      throw new Error(`Ligne ${lineIndex + 1} : ${(error as Error).message}`);
    }

    if (cols.length < header.length) {
      throw new Error(`Ligne ${lineIndex + 1} : colonnes manquantes.`);
    }
    const [semaineRaw, jour, horaire, moduleRaw, professeur, salle, modeRaw] = positions.map((position) => cols[position]);
    const weekNumMatch = semaineRaw.match(/\d+/);
    const dayIndex = DAY_OFFSETS[jour];
    if (!weekNumMatch || dayIndex === undefined || dayIndex < 0 || dayIndex > 5) {
      throw new Error(`Ligne ${lineIndex + 1} : semaine ou jour invalide.`);
    }
    if (!horaire || !moduleRaw) throw new Error(`Ligne ${lineIndex + 1} : horaire ou module manquant.`);

    const weekNum = Number.parseInt(weekNumMatch[0], 10);
    const mode: ModeType = modeRaw === 'P' || modeRaw === 'D' ? modeRaw : 'NEANT';
    const moduleCode = (moduleRaw.match(/(M11\d)/i)?.[1] || 'M111').toUpperCase();
    const groupNote = moduleRaw.match(/\((.*?)\)/)?.[1]?.trim();
    const moduleTitle = moduleRaw.replace(/^M11\d\s*/i, '').replace(/\(.*?\)/, '').trim()
      || MODULE_METADATA[moduleCode]?.title || moduleRaw;
    const time = parseHoraire(horaire);
    if (!/\d{1,2}h\d{2}\s*(?:à|-)\s*\d{1,2}h\d{2}/i.test(horaire)) {
      throw new Error(`Ligne ${lineIndex + 1} : format horaire invalide (« ${horaire} »).`);
    }

    const baseId = `S${weekNum}-${jour.toLowerCase()}-${time.startTime.replace(':', '')}-${moduleCode.toLowerCase()}`;
    idCounters[baseId] = (idCounters[baseId] || 0) + 1;
    sessions.push({
      id: `${baseId}-${idCounters[baseId]}`,
      semaine: `S${weekNum}`,
      weekNum,
      jour,
      dayIndex,
      horaire,
      startTime: time.startTime,
      endTime: time.endTime,
      moduleCode,
      moduleTitle,
      moduleRaw,
      professeur,
      salle,
      mode,
      groupNote,
      isCancelled: false,
      isCustom: false,
    });
  }

  if (sessions.length === 0) throw new Error('Le fichier CSV ne contient aucune séance valide.');
  return sessions;
}
