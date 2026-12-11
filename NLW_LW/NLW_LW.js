const fs = require('fs');

// 1. Povolené tiery pro NLW část
const allowedNLWTiers = [
  "Fuck", "Beginner", "Easy", "Medium", "Hard",
  "Very Hard", "Insane", "Extreme", "Remorseless",
  "Relentless", "Terrifying", "Catastrophic", 
  "Inexorable", "Excruciating", "Merciless"
];

// 2. Povolené tiery pro LW část
const allowedLWTiers = [
  "Merciless", "Monstrous", "Apocalyptic", "Demonic",
  "Menacing", "Unreal", "Nightmare", "Unfathomable"
];

// 3. Indexy sloupců v LW tabulce (A = 0)
const LW_COL = {
  tier: 1,       // B - v jakém tieru
  id: 2,         // C - Level ID
                 // D - Vid
  name: 4,       // E - Level Name
  creator: 5,    // F - Creator(s)
  length: 6,     // G - Length
  enjoyment: 8,  // I - Enj.
  notes: 9       // J - Description/Notes
};

// CSV parser (zvládá čárky, uvozovky i nové řádky uvnitř buňky)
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

// 4. NLW tabulka - odtud se berou přesné délky, API je neposílá
const nlwSheetUrl = 'https://docs.google.com/spreadsheets/d/1YxUE2kkvhT2E6AjnkvTf-o8iu_shSLbuFkEFcZOvieA/export?format=csv&gid=0';

// Přejmenování levelů převzaté z nlw-api, aby seděly názvy
const fruityLevels = {
  'Zur🅱️': 'Zurb',
  'Violently X𝕏': 'Violently X',
  '🎄 Shock Therapy 🎄': 'Shock Therapy',
  'Collect All Pets 🦝': 'Collect All Pets',
  'Virtual Stigmata 🌚': 'Virtual Stigmata',
  ' Dimensional Breaking': 'Dimensional Breaking',
  'Graphite Wordle': 'Graphite World',
  'Matilda tha Machine': 'Matilda the Machine',
  'Missing Benefi s': 'Missing Benefits',
  'troll levle': 'troll level',
  'gardening map': 'gardening map ',
  'Flying Maze': 'Floating Outskirts',
  'dickglark 3': 'nevermore',
  'SHATTER': 'SHATTER ',
  'TUAHPEKA': 'TUAPEKA',
};

async function loadNlwRows() {
  const res = await fetch(nlwSheetUrl);
  if (!res.ok) throw new Error(`NLW Sheet chyba: ${res.status}`);
  return parseCSV(await res.text());
}

function getNlwLength(rows, level) {
  const row = rows[level.sheetIndex];
  const name = row?.[1];
  // stejná úprava názvu, jakou dělá nlw-api; neshoda = řádky se posunuly
  if (norm(fruityLevels[name] || name) !== norm(level.name)) return null;
  return row[3]?.trim() || null; // sloupec D = Length
}

const AREDL_URL = 'https://api.aredl.net/v2/api/aredl/levels';

const cleanName = text => {
  const original = String(text ?? '');
  return original.replace(/\([^)]*\)/g, '').replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, ' ').trim() || original;
};
const norm = text => cleanName(text).toLowerCase();

function groupBy(items, getKey) {
  const groups = new Map();
  for (const item of items) groups.set(getKey(item), [...(groups.get(getKey(item)) || []), item]);
  return groups;
}

// opraví NLW ID tam, kde název + tier ukazují na jediné jiné ID v AREDL
function fixNlwIds(levels, aredl) {
  const key = (name, tier) => `${norm(name)}|${tier}`;
  const aredlGroups = groupBy(aredl.filter(l => l.nlw_tier && l.level_id), l => key(l.name, l.nlw_tier));
  const usedIds = new Set(levels.map(l => String(l.id)));
  let changed = 0;

  for (const [levelKey, group] of groupBy(levels, l => key(l.name, l.tiers.nlw_lw))) {
    const ids = [...new Set((aredlGroups.get(levelKey) || []).map(l => l.level_id))];
    if (group.length !== 1 || ids.length !== 1) continue;
    const [level] = group;
    if (String(level.id) === String(ids[0]) || usedIds.has(String(ids[0]))) continue;

    console.log(`${level.name} (${level.tiers.nlw_lw}): ${level.id} -> ${ids[0]}`);
    usedIds.add(String(ids[0]));
    level.id = ids[0];
    changed++;
  }
  console.log(`Opraveno NLW ID: ${changed}`);
}

// vypíše LW levely, jejichž ID v AREDL nesedí
function checkLw(levels, aredl) {
  const byId = groupBy(aredl, l => String(l.level_id));
  const lw = levels.filter(l => allowedLWTiers.includes(l.tiers.nlw_lw));
  let problems = 0;

  for (const level of lw) {
    const found = byId.get(String(level.id)) || [];
    if (found.some(other => norm(other.name) === norm(level.name))) continue;
    problems++;
    console.log(`${level.name} [${level.id}]: ${found.map(o => o.name).join(' / ') || 'ID v AREDL není'}`);
  }
  console.log(`Zkontrolováno LW: ${lw.length}, neshod: ${problems}`);
}

async function buildNLWLWMaster() {
  try {
    console.log('--- 1. Stahuji a zpracovávám NLW data ---');
    const nlwRes = await fetch('https://nlw.oat.zone/list?type=regular');
    if (!nlwRes.ok) throw new Error(`NLW API chyba: ${nlwRes.status}`);
    const allNlwLevels = await nlwRes.json();
    const nlwRows = await loadNlwRows();

    const nlwLevels = allNlwLevels
      .filter(level => level.id && allowedNLWTiers.includes(level.tier))
      .map(level => ({
        id: level.id,
        name: level.name.replace(/\s+/g, ' ').trim(),
        creator: level.creator.replace(/\s+/g, ' ').trim(),
        tiers: {
          nlw_lw: level.tier.replace(/\s+/g, ' ').trim(),
        },
        stats: {
          enjoyment: level.enjoyment,
          length: getNlwLength(nlwRows, level)
        },
        notes: level.description || null
      }));
    console.log(`Z NLW zpracováno: ${nlwLevels.length} levelů.`);
    console.log(`Bez délky: ${nlwLevels.filter(level => !level.stats.length).length}`);


    console.log('--- 2. Stahuji a zpracovávám LW data ze Spreadsheetu ---');
    const sheetId = '15YvW2rRQKlkNpdFMTaRt9CWefDkng6BSh6xRDXSw9r8';
    const gid = '1543830154';
    // CSV export vrací buňky jako text tak, jak jsou v tabulce zobrazené
    const lwUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;

    const lwRes = await fetch(lwUrl);
    if (!lwRes.ok) throw new Error(`Google Sheet chyba: ${lwRes.status}`);

    const rows = parseCSV(await lwRes.text());
    const lwLevels = [];

    for (const row of rows) {
      const get = col => (row[col] ?? '').trim() || null;

      const tierName  = get(LW_COL.tier);
      const levelId   = Number(get(LW_COL.id));
      const levelName = get(LW_COL.name);
      const enjText   = get(LW_COL.enjoyment);
      const enjoyment = enjText !== null && !isNaN(Number(enjText)) ? Number(enjText) : null;

      if (allowedLWTiers.includes(tierName) && levelName && levelId) {
        lwLevels.push({
          id: levelId,
          name: levelName,
          creator: get(LW_COL.creator),
          tiers: {
            nlw_lw: tierName
          },
          stats: {
            enjoyment: enjoyment,          // 0 zůstane 0, "N/A" bude null
            length: get(LW_COL.length),    // např. "1:22"
          },
          notes: get(LW_COL.notes)
        });
      }
    }

    if (lwLevels.length === 0) {
      throw new Error('Z LW tabulky se nenačetl žádný level (zkontroluj přístup k tabulce a sloupce).');
    }

    // Seřazení LW levelů od nejlehčího (Merciless) po nejtěžší (Unfathomable)
    // Zároveň obrátí pořadí uvnitř každého tieru, pokud je v tabulce od nejtěžšího po nejlehčí
    lwLevels.reverse().sort((a, b) => {
      return allowedLWTiers.indexOf(a.tiers.nlw_lw) - allowedLWTiers.indexOf(b.tiers.nlw_lw);
    });

    console.log(`Z LW zpracováno: ${lwLevels.length} levelů.`);


    console.log('--- 3. Slučuji a deduplikuji data podle ID ---');
    const aredlRes = await fetch(AREDL_URL);
    if (!aredlRes.ok) throw new Error(`AREDL API chyba: ${aredlRes.status}`);
    const aredl = await aredlRes.json();
    fixNlwIds(nlwLevels, aredl);
    const combinedLevels = [...nlwLevels, ...lwLevels];
    const uniqueLevelsMap = new Map();
    const levelsWithoutId = [];

    // Merciless levely z NLW si vezmou popis z LW (párování podle ID)
    const lwById = new Map(lwLevels.map(level => [String(level.id), level]));
    for (const level of nlwLevels.filter(level => level.tiers.nlw_lw === 'Merciless')) 
    {
      const lw = lwById.get(String(level.id));
      if (lw?.notes) level.notes = lw.notes;
      else console.log(`Merciless bez LW popisu: ${level.name}`);
    }

    for (const level of combinedLevels) {
      if (level.id !== null && level.id !== undefined) {
        const stringId = String(level.id);
        if (!uniqueLevelsMap.has(stringId)) {
          uniqueLevelsMap.set(stringId, level);
        }
      } else {
        levelsWithoutId.push(level);
      }
    }

    const finalMasterList = [...Array.from(uniqueLevelsMap.values()), ...levelsWithoutId];

    checkLw(finalMasterList, aredl);
    for (const level of finalMasterList) level.name = cleanName(level.name);

    // Uložení finálního Master JSONu
    fs.writeFileSync('nlw_lw_list.json', JSON.stringify(finalMasterList, null, 2), 'utf-8');
    console.log(`\nHOTOVO! Master JSON úspěšně vytvořen. Obsahuje celkem ${finalMasterList.length} unikátních levelů.`);

  } catch (error) {
    console.error("Chyba při sestavování NLW/LW:", error.message);
  }
}

buildNLWLWMaster();
