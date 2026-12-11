const fs = require('fs');

// smaže závorky i s obsahem a speciální znaky, mezery uvnitř názvu nechá
const cleanName = text => {
  const original = String(text ?? ''); //převede na string
  return original
  .replace(/\s*\([^)]*\)/g, '') //uloží si
  .replace(/[^A-Za-z0-9 ]/g, '') //A-Z, čísla, mezeru
  .trim() || original;
};

// Hard Demon Spreadsheet
// SEM DOPLŇ gid záložky "THE List" (číslo za gid= v adrese, se kterým ti skript fungoval)
const SHEET_GID = '173926925';
const sheetUrl = `https://docs.google.com/spreadsheets/d/1M7C58CG_5cLGsJEXTLQBtO6nzbpA-1zxCb8ZV8ux3zg/export?format=csv&gid=${SHEET_GID}`;

// Levely, které do seznamu nechceme (název|tvůrce). Podle ID ne, to sdílí i správný level.
const EXCLUDED = [
  'Hydrarion|Boosh72 and more' // není rated
];

// Od tohoto nadpisu dál jsou vyřazené levely, ty nebereme
const stopAtSection = 'Graveyard';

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

const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim();

// Najde řádek s nadpisy a vrátí čísla sloupců
function findColumns(rows) {
  const header = rows.find(row => row.some(c => clean(c) === 'Level') && row.some(c => clean(c) === 'ID'));
  if (!header) throw new Error('Chybí řádek s nadpisy Level a ID. Staženo: ' + JSON.stringify(rows.slice(0, 3)).slice(0, 400));

  const col = title => {
    const index = header.findIndex(c => clean(c) === title);
    if (index < 0) throw new Error(`V tabulce chybí sloupec "${title}".`);
    return index;
  };

  return {
    name: col('Level'),
    creator: col('Creators'),
    length: col('Length'),
    enjoyment: col('FUN'),
    notes: col('Description'),
    id: col('ID')
  };
}

function parseLevels(rows) {
  const columns = findColumns(rows);
  const levels = [];
  let tier = null;

  for (const row of rows) {
    // nadpis sekce vypadá jako "↓ Easy ↓"
    const section = [row[0], row[1]].map(c => clean(c).match(/^↓\s*(.+?)\s*↓$/)).find(Boolean);
    if (section) {
      if (section[1] === stopAtSection) break;
      tier = section[1];
      continue;
    }

    const get = key => clean(row[columns[key]]) || null;
    const raw = key => String(row[columns[key]] ?? '').trim() || null; // jen ořízne okraje, mezery uvnitř nechá
    const name = get('name');
    if (!tier || !name) continue;

    const id = Number(get('id'));
    const enjoyment = get('enjoyment');

    levels.push({
      id: Number.isInteger(id) && id > 0 ? id : null,
      name: raw('name'),
      creator: raw('creator'),
      tiers: {
        hds: tier
      },
      stats: {
        enjoyment: enjoyment !== null && !isNaN(Number(enjoyment)) ? Number(enjoyment) : null,
        length: get('length')
      },
      notes: get('notes')
    });
  }
  return levels;
}

// Vypíše, co je potřeba v datech zkontrolovat
function report(levels) {
  const perTier = {};
  for (const level of levels) perTier[level.tiers.hds] = (perTier[level.tiers.hds] || 0) + 1;
  console.log('Počty podle tierů:', perTier);
  console.log(`Bez délky: ${levels.filter(level => !level.stats.length).length}`);

  const noId = levels.filter(level => level.id === null);
  console.log(`Bez ID: ${noId.length}`, noId.map(level => level.name).join(', '));

  const byId = new Map();
  for (const level of levels) {
    if (level.id === null) continue;
    byId.set(level.id, [...(byId.get(level.id) || []), level]);
  }
  const shared = [...byId].filter(([, group]) => group.length > 1);
  console.log(`\nPOZOR, stejné ID u více levelů: ${shared.length}`);
  for (const [id, group] of shared) {
    console.log(`  ${id}: ` + group.map(l => `${l.name} (${l.creator}, ${l.tiers.hds})`).join(' | '));
  }
}

/* VYŘAZENO: ověřování duplicit a dohledávání ID přes server hry. S hrou se bude komunikovat jen v master JSON.
   Ruční opravy ID (hds_id_fixes.json) zůstávají aktivní níže v applyManualFixes.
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
    if (level.id !== null) byId.set(level.id, [...(byId.get(level.id) || []), level]);
  }
  const shared = [...byId].filter(([, group]) => group.length > 1);
  console.log(`\nOvěřuji ve hře ${shared.length} ID, která se opakují...`);
  const game = await loadFromGame(shared.map(([id]) => id));

  const removed = new Set();
  const wrong = []; // záznamy, kterým je potřeba dohledat ID
  const details = [];
  const info = level => `${level.name} (${level.creator}, ${level.tiers.hds})`;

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
  fs.writeFileSync('hds_dedup_report.json', JSON.stringify(details, null, 2), 'utf-8');
  console.log(`Smazáno duplikátů: ${removed.size}`);

  return { result: levels.filter(level => !removed.has(level)), wrong };
}

// ---------- Dohledání správného ID podle názvu a autora ----------
const FIX_FILE = 'hds_id_fixes.json';            // ruční opravy "název|tvůrce": ID
const SEARCH_CACHE = 'hds_search_cache.json'; // díky ní lze po přerušení pokračovat
const MAX_PAGES = 5;
const readJson = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : fallback;
const listKey = level => `${norm(level.name)}|${squash(level.creator)}`;

// complete = false, když výsledků bylo víc, než jsme prošli
async function search(cache, name, demonFilter) {
  const key = `${norm(name)}|${demonFilter}`;
  if (cache[key]) return cache[key];

  const results = [];
  let complete = false;
  for (let page = 0; page < MAX_PAGES && !complete; page++) {
    const params = { type: '0', str: norm(name), diff: '-2', page: String(page) };
    if (demonFilter) params.demonFilter = demonFilter;
    const found = await request(params);
    results.push(...found);
    complete = found.length < 10;
  }
  cache[key] = { results, complete };
  fs.writeFileSync(SEARCH_CACHE, JSON.stringify(cache), 'utf-8');
  return cache[key];
}

async function findId(cache, level) {
  // nejdřív Hard demoni ('3'), když nic, tak všichni
  for (const filter of ['3', '']) {
    const { results, complete } = await search(cache, level.name, filter);
    const ids = [...new Set(results
      .filter(found => norm(found.name) === norm(level.name) &&
        splitCreators(level.creator).includes(squash(found.uploader)))
      .map(found => found.id))];
    if (ids.length > 1) return { problem: `víc shod: ${ids.join(', ')}` };
    if (!complete) return { problem: 'příliš mnoho levelů se stejným názvem' };
    if (ids.length === 1) return { id: ids[0] };
  }
  return { problem: 'nenalezen název + autor' };
}

// přepisuje jen ID záznamů v seznamu "wrong"
async function fixWrongIds(levels, wrong) {
  const manual = new Map(Object.entries(readJson(FIX_FILE, {})).map(([key, id]) => {
    const [name, ...creator] = key.split('|');
    return [`${norm(name)}|${squash(creator.join('|'))}`, id];
  }));
  const cache = readJson(SEARCH_CACHE, {});
  const changed = [];
  const unresolved = [];
  let stopped = false;

  // ruční opravy platí i pro levely, které nemají sdílené ani chybějící ID
  for (const level of levels) {
    const id = manual.get(listKey(level));
    if (wrong.includes(level) || !id || id === level.id) continue;
    console.log(`  RUČNĚ ${level.name} (${level.creator}): ${level.id} -> ${id}`);
    changed.push({ name: level.name, creator: level.creator, from: level.id, to: id });
    level.id = id;
  }

  console.log(`\nDohledávám správné ID u ${wrong.length} záznamů...`);
  for (const level of wrong) {
    const label = `${level.name} (${level.creator})`;
    let id = manual.get(listKey(level));
    let problem = null;

    if (!id) {
      // stejný název i autor s různými ID v seznamu = nic neměnit
      const sameInList = new Set(levels.filter(other => listKey(other) === listKey(level)).map(other => other.id).filter(otherId => otherId !== null));
      if (sameInList.size > 1) problem = 'v seznamu má stejný název i autor různá ID';
      else if (stopped) problem = 'nezkoušeno, server odmítl požadavky';
      else {
        try {
          ({ id, problem } = await findId(cache, level));
        } catch (error) {
          stopped = true;
          problem = error.message;
          console.error(`  Přerušeno: ${error.message}. Po chvíli spusť skript znovu.`);
        }
      }
    }

    if (id && id !== level.id) {
      console.log(`  ${level.id === null ? 'DOPLNĚNO' : 'PŘEPSÁNO'} ${label}: ${level.id ?? 'bez ID'} -> ${id}`);
      changed.push({ name: level.name, creator: level.creator, from: level.id, to: id });
      level.id = id;
    } else {
      problem = problem ?? 'nalezeno stejné ID';
      console.log(`  BEZE ZMĚNY ${label} [${level.id}]: ${problem}`);
      unresolved.push({ name: level.name, creator: level.creator, id: level.id, problem });
    }
  }

  fs.writeFileSync('hds_id_report.json', JSON.stringify({ changed, unresolved }, null, 2), 'utf-8');
  console.log(`Přepsáno ID: ${changed.length}, beze změny: ${unresolved.length}`);
}
*/

// ---------- Ruční opravy ID (hds_id_fixes.json) ----------
const FIX_FILE = 'hds_id_fixes.json'; // "název|tvůrce": správné ID, stejný soubor čte i merge
const readJson = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : fallback;
const norm = text => cleanName(text).toLowerCase();
const squash = text => String(text ?? '').replace(/\s/g, '').toLowerCase();
const listKey = level => `${norm(level.name)}|${squash(level.creator)}`;

// Přepíše ID levelů podle hds_id_fixes.json, platí i pro levely, kterým ID chybí
function applyManualFixes(levels) {
  const manual = new Map(Object.entries(readJson(FIX_FILE, {})).map(([key, id]) => {
    const [name, ...creator] = key.split('|');
    return [`${norm(name)}|${squash(creator.join('|'))}`, id];
  }));
  if (manual.size === 0) console.log(`POZOR: ${FIX_FILE} nenalezen nebo je prázdný (hledá se ve složce, ze které skript spouštíš).`);

  let changed = 0;
  for (const level of levels) {
    const id = manual.get(listKey(level));
    if (!id || id === level.id) continue;
    console.log(`  RUČNĚ ${level.name} (${level.creator}): ${level.id ?? 'bez ID'} -> ${id}`);
    level.id = id;
    changed++;
  }
  console.log(`Přepsáno ID podle ${FIX_FILE}: ${changed}`);
}

async function buildHDSList() {
  try {
    if (!SHEET_GID) throw new Error('Nahoře v souboru doplň SHEET_GID.');
    console.log('Stahuji a zpracovávám Hard Demon data...');
    const res = await fetch(sheetUrl);
    if (!res.ok) throw new Error(`Google Sheet chyba: ${res.status}`);

    const levels = parseLevels(parseCSV(await res.text()))
      .filter(level => !EXCLUDED.includes(`${level.name}|${level.creator}`));
    if (levels.length === 0) throw new Error('Z tabulky se nenačetl žádný level.');

    applyManualFixes(levels); // před čištěním názvů
    report(levels);           // vypíše, co zbylo (levely bez ID, sdílená ID)
    for (const level of levels) level.name = cleanName(level.name);

    // VYŘAZENO (ověřování přes hru), původně šlo za report(levels) místo applyManualFixes:
    // const { result, wrong } = await deduplicate(levels);
    // // dohledáme i levely, kterým ID úplně chybí
    // const missing = result.filter(level => level.id === null && !wrong.includes(level));
    // await fixWrongIds(result, [...wrong, ...missing]); // před čištěním názvů
    // (a níže by se levels vrátilo na result)

    fs.writeFileSync('hds_list.json', JSON.stringify(levels, null, 2), 'utf-8');
    console.log(`\nHOTOVO! hds_list.json obsahuje ${levels.length} levelů.`);

  } catch (error) {
    console.error('Chyba při sestavování HDS:', error.message);
  }
}

buildHDSList();
