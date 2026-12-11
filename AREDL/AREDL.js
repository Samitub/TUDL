const fs = require('fs');

// AREDL (All Rated Extreme Demons List)
const API_URL = 'https://api.aredl.net/v2/api/aredl/levels';
const OUTPUT_FILE = 'aredl_list.json';
const INCLUDE_LEGACY = false;            // false = vynechat levely se statusem Legacy

// AREDL neposílá přesnou délku, jen kategorii mezi tagy
const LENGTH_TAGS = ['Tiny', 'Short', 'Medium', 'Long', 'XL', 'XXL', 'XXL+'];

// smaže závorky i s obsahem a speciální znaky
const cleanName = text => {
  const original = String(text ?? '');
  return original.replace(/\([^)]*\)/g, '').replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, ' ').trim() || original;
};

// zaokrouhlí na 2 desetinná místa, prázdná hodnota zůstane null (ne 0)
const round2 = value => value === null || value === undefined ? null : Math.round(value * 100) / 100;

function toLevel(level, rank) {
  return {
    id: level.level_id,
    name: cleanName(level.name),
    tiers: {
      aredl: rank                   // pořadí po vyřazení 2P a Legacy, 1 = nejtěžší (souvislé 1..N)
    },
    stats: {
      original_position: level.position,    // původní pozice na webu AREDL (má mezery po vyřazených záznamech)
      gddl_tier: round2(level.gddl_tier),   // tier z GDDL, který AREDL u levelu uvádí
      nlw_tier: level.nlw_tier ?? null,     // tier z NLW, který AREDL u levelu uvádí
      enjoyment: round2(level.edel_enjoyment),   // EDEL, 0-100
      length_category: level.tags?.find(tag => LENGTH_TAGS.includes(tag)) ?? null
    },
    tags: (level.tags ?? []).filter(tag => !LENGTH_TAGS.includes(tag)),   // verze hry a skillsety (Wave, Timings ...)
    song_id: level.song ?? null,
    notes: level.description?.trim() || null,
    legacy: level.status === 'Legacy'
  };
}

function report(levels, rawItems) {
  const count = test => levels.filter(test).length;
  console.log(`Levelů: ${levels.length} (AREDL poslal ${rawItems.length})`);
  console.log(`Legacy: ${count(l => l.legacy)}`);
  console.log(`Bez délky (kategorie): ${count(l => !l.stats.length_category)}`);
  console.log(`Bez enjoymentu: ${count(l => l.stats.enjoyment === null)}`);
  console.log(`Bez GDDL tieru: ${count(l => l.stats.gddl_tier === null)}, bez NLW tieru: ${count(l => l.stats.nlw_tier === null)}`);

  // 2P verze jsou vyfiltrované, takže každé opakované ID je chyba
  const seen = new Set();
  const duplicates = levels.filter(l => seen.size === seen.add(l.id).size);
  console.log(`Opakující se ID: ${duplicates.length}`);
  for (const level of duplicates) console.log(`  ${level.id}: ${level.name}`);

  const renamed = rawItems.filter(item => item.name !== cleanName(item.name));
  console.log(`Upravené názvy (závorky, speciální znaky): ${renamed.length}`);
  for (const item of renamed.slice(0, 15)) console.log(`  ${item.name} -> ${cleanName(item.name)}`);
}

async function buildAREDLList() {
  try {
    console.log('Stahuji a zpracovávám AREDL data...');
    const res = await fetch(API_URL);
    if (!res.ok) throw new Error(`AREDL API chyba: ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) throw new Error('AREDL nevrátil žádné levely.');

    const kept = data
      .filter(level => level.level_id && !level.two_player && (INCLUDE_LEGACY || level.status !== 'Legacy'))
      .sort((a, b) => a.position - b.position);
    const levels = kept.map((level, index) => toLevel(level, index + 1));

    report(levels, kept);

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(levels, null, 2), 'utf-8');
    console.log(`\nHOTOVO! ${OUTPUT_FILE} obsahuje ${levels.length} levelů.`);

  } catch (error) {
    console.error('Chyba při sestavování AREDL:', error.message);
  }
}

buildAREDLList();