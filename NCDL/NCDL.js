const fs = require('fs');

// NCDL (Nine Circles Demonlist), veřejné API: https://api.ninecirclesdemonlist.com/docs
const BASE_URL = 'https://api.ninecirclesdemonlist.com';
const OUTPUT_FILE = 'ncdl_list.json';
const CACHE_FILE = 'ncdl_details_cache.json'; // výsledky detailů, aby se při opakovaném běhu nestahovaly znovu

// Detaily po jednotlivých levelech (worst_fail, historie pozic, kopie levelu): 3 požadavky na level.
// Když je nechceš, přepni na false, stáhne se jen /list a /packs.
const FETCH_DETAILS = true;
const DELAY_MS = 300;

// smaže závorky i s obsahem a speciální znaky
const cleanName = text => {
  const original = String(text ?? '');
  return original.replace(/\([^)]*\)/g, '').replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, ' ').trim() || original;
};

// Převod čísel na GD pojmy
const DIFFICULTY_NAMES = { 7: 'Easy Demon', 8: 'Medium Demon', 9: 'Hard Demon', 10: 'Insane Demon', 11: 'Extreme Demon' };
const RATING_NAMES = { 0: 'Rated', 1: 'Rated', 2: 'Featured', 3: 'Epic', 4: 'Legendary', 5: 'Mythic' };
const unknownCodes = new Set();

// Převedení času: 73 s -> "1:13"
function formatLength(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null;
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// Oprava názvu updatu z "2" na "2.0")
const normalizeVersion = version => version === '2' ? '2.0' : orNull(version);
function toWord(names, kind, code) {
  if (code === undefined || code === null || code === '') return null;
  if (code in names) return names[code];
  unknownCodes.add(`${kind} ${code}`);
  return code;
}

// prázdná hodnota zůstane null (ne 0 ani prázdný řetězec)
const orNull = value => (value === undefined || value === null || value === '') ? null : value;
const round2 = value => typeof value === 'number' ? Math.round(value * 100) / 100 : null;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class RateLimitError extends Error {}

async function getJson(path) {
  const res = await fetch(BASE_URL + path);
  if (res.status === 429) throw new RateLimitError(`NCDL API: příliš mnoho požadavků (429) u ${path}`);
  if (!res.ok) {
    const error = new Error(`NCDL API chyba ${res.status} u ${path}`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

const emptyOn404 = error => {
  if (error.status === 404) return [];
  throw error;
};

function toLevel(level) {
  const gdId = Number(level.level_id);
  return {
    id: Number.isInteger(gdId) && gdId > 0 ? gdId : null, // ID levelu ve hře (level_id z API je text)
    name: cleanName(level.name),
    creator: orNull(level.creator),
    tiers: {
      ncdl: level.position                                 // pořadí od 0 (1 = nejtěžší, 0 = nový level bez bodů)
    },
    stats: {
      enjoyment: round2(level.avg_enjoyment),
      length: formatLength(level.length),                  // sekundy -> m:ss
      victors: orNull(level.victors),
      coins: orNull(level.coins),
      rating: toWord(RATING_NAMES, 'rating', level.rating),
      difficulty: toWord(DIFFICULTY_NAMES, 'difficulty', level.difficulty),
      game_version: normalizeVersion(level.game_version)
    },
    verifier: orNull(level.verifier),
    extra: level.is_extra ?? null,
    description: orNull(level.description?.trim()),
    packs: [],                                             // doplní se z /packs
    ncdl_id: level.id                                      // vnitřní ID v databázi NCDL
  };
}

/*// /packs: každý pack obsahuje své levely, podle ID levelu ve hře je přiřadíme k levelům
function attachPacks(levels, packs) {
  const byGdId = new Map(levels.filter(l => l.id !== null).map(l => [String(l.id), l]));
  let unknown = 0;
  for (const pack of packs) {
    for (const entry of pack.levels ?? []) {
      const level = byGdId.get(String(entry.level_id));
      if (level) level.packs.push(pack.name)
      else unknown++;
    }
  }
  return unknown;
}*/

// Zjistí, jestli endpointy /level/{x} berou vnitřní ID NCDL, nebo ID levelu ze hry
async function detectKey(level) {
  for (const key of ['ncdl_id', 'id']) {
    try {
      const detail = await getJson(`/level/${level[key]}`);
      if (String(detail.level_id) === String(level.id)) return key;
    } catch (error) {
      if (error instanceof RateLimitError) throw error;
    }
  }
  return null;
}

async function fetchDetails(levels) {
  const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8')) : {};
  const key = await detectKey(levels[0]);
  if (!key) {
    console.log('POZOR: /level/{id} nevrátil level, který by seděl. Detaily přeskočeny.');
    return { failed: levels.length, changeTypes: new Set() };
  }
  console.log(`Endpointy /level, /changelog a /approved_copies berou: ${key === 'ncdl_id' ? 'vnitřní ID NCDL (ncdl_id)' : 'ID levelu ze hry'}`);

  const changeTypes = new Set();
  let failed = 0;
  let sinceSave = 0;
  for (const level of levels) {
    const ref = level[key];
    if (!cache[ref]) {
      try {
        const detail = await getJson(`/level/${ref}`);
        // 404 = level nemá žádný záznam (např. úplně nový level), bereme jako prázdný seznam
        const changelog = await getJson(`/changelog/${ref}`).catch(emptyOn404);
        const copies = await getJson(`/approved_copies/${ref}`).catch(emptyOn404);
        cache[ref] = {
          worst_fail: orNull(detail.worst_fail),
          history: (Array.isArray(changelog) ? changelog : [])
            .map(c => ({ from: c.old_position, to: c.new_position, type: c.change_type, reason: orNull(c.reason), date: c.created_at }))
            .sort((a, b) => String(a.date).localeCompare(String(b.date))),
          copies: (Array.isArray(copies) ? copies : []).map(c => ({ id: Number(c.copy_level_id) || null, title: orNull(c.title), notes: orNull(c.notes)}))
        };
      } catch (error) {
        failed++;
        console.log(`  ${level.name}: ${error.message}`);
        if (error instanceof RateLimitError) {
          console.log('Zastavuji stahování detailů, spusť skript znovu později (hotové levely se uloží).');
          break;
        }
        continue;
      }
      await sleep(DELAY_MS);
    }
    if (++sinceSave >= 50) {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf-8');
      sinceSave = 0;
    }
    const d = cache[ref];
    level.stats.worst_fail = d.worst_fail;
    const day = date => date ? String(date).slice(0, 10) : null;   // "2026-07-23T01:19:50Z" -> "2026-07-23"
    level.added = day(d.history.find(change => change.type === 'CREATE')?.date);
    level.history = d.history.map(change => ({ ...change, date: day(change.date) }));
    level.copies = d.copies;
    for (const change of d.history) changeTypes.add(change.type);
  }
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf-8');
  return { failed, changeTypes };
}

// Vypíše, co je potřeba v datech zkontrolovat
function report(levels, raw, extra) {
  const count = test => levels.filter(test).length;
  console.log(`Levelů: ${levels.length}`);
  console.log(`Extra (is_extra): ${count(l => l.extra === true)}`);
  if (unknownCodes.size) console.log(`POZOR, neznámé kódy (nechány jako čísla): ${[...unknownCodes].join(', ')}`);
  console.log(`Bez ID levelu: ${count(l => l.id === null)}`);
  console.log(`Bez tvůrce: ${count(l => !l.creator)}, bez délky: ${count(l => l.stats.length === null)}`);
  console.log(`V nějakém packu: ${count(l => l.packs.length)} (levely z packů, které nejsou v seznamu: ${extra.unknownInPacks})`);
  if (extra.details) {
    console.log(`Detaily: s historií ${count(l => l.history?.length)}, s kopiemi ${count(l => l.copies?.length)}, s worst_fail ${count(l => l.stats.worst_fail)}, selhalo ${extra.details.failed}`);
    console.log(`  druhy změn v changelogu: ${[...extra.details.changeTypes].join(', ') || '-'}`);
  }

  const byId = new Map();
  for (const level of levels) {
    if (level.id !== null) byId.set(level.id, [...(byId.get(level.id) || []), level]);
  }
  const shared = [...byId].filter(([, group]) => group.length > 1);
  console.log(`Stejné ID u více levelů: ${shared.length}`);
  for (const [id, group] of shared) console.log(`  ${id}: ${group.map(l => `${l.name} (#${l.tiers.ncdl})`).join(' | ')}`);

  const positions = levels.map(l => l.tiers.ncdl);
  console.log(`Pozice se opakují: ${positions.length - new Set(positions).size}`);

  const renamed = raw.filter((level, index) => level.name !== levels[index].name);
  console.log(`Upravené názvy (závorky, speciální znaky): ${renamed.length}`);
  for (const level of renamed.slice(0, 20)) console.log(`  ${level.name} -> ${cleanName(level.name)}`);
}

async function buildNCDLList() {
  try {
    console.log('Stahuji a zpracovávám NCDL data...');
    const data = await getJson('/list?sort_by=position&order=asc');
    if (!Array.isArray(data) || data.length === 0) throw new Error('NCDL nevrátil žádné levely.');

    const levels = data.map(toLevel);

    const packs = await getJson('/packs');
    const unknownInPacks = attachPacks(levels, Array.isArray(packs) ? packs : []);
    console.log(`Packů: ${Array.isArray(packs) ? packs.length : 0}`);

    let details = null;
    if (FETCH_DETAILS) {
      console.log(`Stahuji detaily levelů (${levels.length} levelů, 3 požadavky na level, pár minut)...`);
      try {
        details = await fetchDetails(levels);
      } catch (error) {
        if (!(error instanceof RateLimitError)) throw error;
        console.log(error.message);
      }
    }

    report(levels, data, { unknownInPacks, details });

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(levels, null, 2), 'utf-8');
    console.log(`\nHOTOVO! ${OUTPUT_FILE} obsahuje ${levels.length} levelů.`);

  } catch (error) {
    console.error('Chyba při sestavování NCDL:', error.message);
  }
}

buildNCDLList();
