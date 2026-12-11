const fs = require('fs');

// smaže závorky i s obsahem a speciální znaky, mezery uvnitř názvu nechá
const cleanName = text => {
  const original = String(text ?? ''); //převede na string
  return original
  .replace(/\s*\([^)]*\)/g, '') //uloží si
  .replace(/[^A-Za-z0-9 ]/g, '') //A-Z, čísla, mezeru
  .trim() || original;
};

// Povolené tiery IDS
const allowedIDSTiers = [
  "Fuck", "Beginner", "Easy", "Medium",
  "Hard", "Very Hard", "Insane", "Extreme"
];

// type=regular jsou klasické levely (bez platformerů)
const apiUrl = 'https://nlw.oat.zone/ids?type=regular';
// IDS tabulka, gid klasických levelů převzatý z ListManager.cpp
const sheetUrl = 'https://docs.google.com/spreadsheets/d/15ehtAIpCR8s04qIb8zij9sTpUdGJbmAE_LDcfVA3tcU/export?format=csv&gid=1309758655';

// Jednoduchý CSV parser (zvládá čárky, uvozovky i nové řádky uvnitř buňky)
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// API neposílá délku, vezmeme ji z tabulky
async function loadSheet() {
  const res = await fetch(sheetUrl);
  if (!res.ok) throw new Error(`IDS Sheet chyba: ${res.status}`);
  const rows = parseCSV(await res.text());

  // sloupec hledáme podle nadpisu
  const isLength = cell => /^length$/i.test(cell.trim());
  const header = rows.find(row => row.some(isLength)) ?? [];
  const lengthCol = header.findIndex(isLength);

  return { rows, lengthCol };
}

// sjednotí mezery a velikost písmen, ignoruje dodatky v závorkách jako "(Real)"
function normalizeName(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return clean.replace(/\([^)]*\)/g, '').trim() || clean;
}

function getLength({ rows, lengthCol }, level) {
  const name = normalizeName(level.name);
  const creator = normalizeName(level.creator);

  // Délka levelu: hledání v celé záložce, páč se řádky proti sheetIndex mohou posunout
  const byName = rows
    .map((row, index) => ({ row, distance: Math.abs(index - level.sheetIndex) }))
    .filter(({ row }) => normalizeName(row[0]) === name);
  const byCreator = byName.filter(({ row }) => normalizeName(row[2]) === creator);

  // přednost má stejný tvůrce; jen podle názvu bereme, když je v tabulce jediný
  const candidates = byCreator.length ? byCreator : byName.length === 1 ? byName : [];
  candidates.sort((a, b) => a.distance - b.distance);

  return candidates[0]?.row[lengthCol]?.trim() || null;
}

/* VYŘAZENO: ověřování duplicit přes server hry. Duplicity ID se řeší až v master JSON.
   Kdyby bylo potřeba vrátit, odstraň toto zakomentování a odkomentuj volání deduplicate níže.
// ---------- Deduplikace podle údajů ze hry ----------
const DELAY_MS = 2000;
const norm = text => cleanName(text).toLowerCase();
const squash = text => String(text ?? '').replace(/\s/g, '').toLowerCase();

// "Mulpan, OrBiTaL, and Dotory" -> ['mulpan', 'orbital', 'dotory']
const splitCreators = text => String(text ?? '')
  .replace(/(\band|&) more\b/gi, '')
  .split(/,|&|\band\b/i)
  .map(squash)
  .filter(Boolean);

// Stáhne ze hry název a autora (toho, kdo level nahrál) pro daná ID, po deseti
async function request(params) {
    const res = await fetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST',
      headers: { 'User-Agent': '' },
      // secret je veřejná konstanta herního klienta, ne tvoje heslo
      body: new URLSearchParams({ ...params, secret: 'Wmfd2893gb7' })
    });
    const text = (await res.text()).trim();
    await new Promise(resolve => setTimeout(resolve, DELAY_MS));

    if (res.ok && text === '-1') return []; // nic nenalezeno
    if (!res.ok || !text.includes('#')) throw new Error(`GD server vrátil ${res.status}: ${text.slice(0, 80)}`);

    const [levelsPart, creatorsPart] = text.split('#');
    const users = new Map(creatorsPart.split('|').filter(Boolean).map(entry => entry.split(':')));
    return levelsPart.split('|').filter(Boolean).map(entry => {
      const parts = entry.split(':');
      const data = {};
      for (let j = 0; j < parts.length; j += 2) data[parts[j]] = parts[j + 1];
      return { id: Number(data['1']), name: data['2'], uploader: users.get(data['6']) ?? '?' };
    });
}

async function loadFromGame(ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += 10) {
    for (const level of await request({ type: '10', str: ids.slice(i, i + 10).join(',') })) {
      found.set(level.id, level);
    }
  }
  return found;
}

// U ID, která jsou v seznamu víckrát, ponechá záznam odpovídající hře
async function deduplicate(levels) {
  const byId = new Map();
  for (const level of levels) {
    if (level.id) byId.set(level.id, [...(byId.get(level.id) || []), level]);
  }
  const shared = [...byId].filter(([, group]) => group.length > 1);
  console.log(`\nOvěřuji ve hře ${shared.length} ID, která se opakují...`);
  const game = await loadFromGame(shared.map(([id]) => id));

  const removed = new Set();
  const wrong = []; // záznamy se špatným nebo neověřeným ID
  const details = [];
  const info = level => `${level.name} (${level.creator}, ${level.tiers.ids})`;

  for (const [id, group] of shared) {
    const server = game.get(id);
    const sameName = server ? group.filter(level => norm(level.name) === norm(server.name)) : [];
    // správný záznam = sedí název i autor (ten, kdo level nahrál)
    const keep = sameName.find(level => splitCreators(level.creator).includes(squash(server.uploader)));
    // duplikát = stejné ID, název i alespoň jeden společný autor; jiný autor = jiný level
    const duplicates = group.filter((level, index) => group.slice(0, index).concat(keep ?? []).some(other =>
      other !== level && level !== keep && norm(other.name) === norm(level.name) &&
      splitCreators(other.creator).some(creator => splitCreators(level.creator).includes(creator))));
    duplicates.forEach(level => removed.add(level));
    const rest = group.filter(level => level !== keep && !duplicates.includes(level));
    wrong.push(...rest);

    details.push({
      id,
      game: server ? `${server.name} (nahrál ${server.uploader})` : 'nenalezeno',
      kept: keep ? info(keep) : null,
      removed: duplicates.map(info),
      // ponechány: s potvrzeným záznamem mají špatné ID, bez něj nelze rozhodnout
      wrong_id: rest.map(info)
    });
  }

  for (const d of details) {
    console.log(`  ${d.id}: ve hře ${d.game}`);
    if (d.kept) console.log(`     správný: ${d.kept}`);
    if (d.removed.length) console.log(`     smazáno: ${d.removed.join(' | ')}`);
    if (d.wrong_id.length) console.log(`     ${d.kept ? 'ŠPATNÉ ID' : 'NEOVĚŘENO'} (ponecháno): ${d.wrong_id.join(' | ')}`);
  }
  fs.writeFileSync('ids_dedup_report.json', JSON.stringify(details, null, 2), 'utf-8');
  console.log(`Smazáno duplikátů: ${removed.size}`);

  console.log(`Ponecháno se špatným/neověřeným ID: ${wrong.length}\n`);

  return levels.filter(level => !removed.has(level));
}
*/

async function buildIDSList() {
  try {
    console.log('Stahuji a zpracovávám IDS data...');
    const res = await fetch(apiUrl);
    if (!res.ok) throw new Error(`IDS API chyba: ${res.status}`);
    const allLevels = await res.json();
    const sheet = await loadSheet();

    // duplicity ID se řeší až v master JSON
    const list = [];
    for (const level of allLevels) {
      if (!level.id || !allowedIDSTiers.includes(level.tier)) continue;

      list.push({
        id: level.id,
        name: level.name.replace(/\s+/g, ' ').trim(),
        creator: level.creator.trim(),
        tiers: {
          ids: level.tier.replace(/\s+/g, ' ').trim()
        },
        stats: {
          length: getLength(sheet, level)
        },
        notes: level.description || null
      });
    }

    // rorriM má v tabulce údaje schválně pozpátku, otočíme je zpět
    const reverse = text => text && [...text].reverse().join('');
    const mirror = list.find(level => level.id === 80983470);
    if (mirror) {
      mirror.stats.length = reverse(mirror.stats.length); // "71:1" → "1:17"
      mirror.creator = reverse(mirror.creator);           // → "Shocksidian and more"
      mirror.notes = reverse(mirror.notes);
    }

    // VYŘAZENO (ověřování přes hru), až po otočení rorriM, aby seděl autor:
    // const list = await deduplicate(all);   // pak by se "const list = []" výše vrátilo na "const all = []"

    if (list.length === 0) throw new Error('Z IDS se nenačetl žádný level.');
    console.log(`Opakující se ID: ${list.length - new Set(list.map(level => level.id)).size}`);
    console.log(`Bez délky: ${list.filter(level => !level.stats.length).length} z ${list.length}`);
    for (const level of list.filter(level => !level.stats.length).slice(0, 15)) {
      const { sheetIndex } = allLevels.find(l => l.id === level.id);
      console.log(sheetIndex, JSON.stringify(level.name), '| řádek:', JSON.stringify(sheet.rows[sheetIndex]?.slice(0, 4)));
    }

    for (const level of list) level.name = cleanName(level.name);
    fs.writeFileSync('ids_list.json', JSON.stringify(list, null, 2), 'utf-8');
    console.log(`HOTOVO! ids_list.json obsahuje ${list.length} levelů.`);

  } catch (error) {
    console.error('Chyba při sestavování IDS:', error.message);
  }
}

buildIDSList();
