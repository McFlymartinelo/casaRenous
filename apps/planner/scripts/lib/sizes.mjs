/**
 * Cotes d'un article à partir de ses champs et de son titre.
 *
 * Les places de marché mélangent cotes du produit, cotes du colis et ordre des
 * valeurs. Une cote n'est donc retenue que si elle est vraisemblable pour le type
 * de meuble : au besoin les valeurs sont réordonnées, sinon l'article est écarté.
 */

/** Bornes [min, max] en mètres. `wide` : la plus grande emprise est la largeur. */
const RULES = {
  fridge: { w: [0.4, 1.1], d: [0.4, 0.9], h: [0.45, 2.1] },
  microwave: { w: [0.35, 0.65], d: [0.25, 0.6], h: [0.2, 0.45] },
  coffeeMachine: { w: [0.08, 0.5], d: [0.15, 0.6], h: [0.2, 0.5] },
  hood: { w: [0.45, 1.2], d: [0.2, 0.6], h: [0.06, 1.2], wide: true },
  diningChair: { w: [0.38, 0.8], d: [0.38, 0.8], h: [0.7, 1.2] },
  parasol: { w: [1.5, 4], d: [1.5, 4], h: [1.8, 3.2] },
  bbq: { w: [0.3, 1.7], d: [0.3, 0.9], h: [0.4, 1.5], wide: true },
  planter: { w: [0.15, 1.6], d: [0.12, 0.9], h: [0.12, 1], wide: true },
  coffeeTable: { w: [0.4, 1.5], d: [0.35, 1.1], h: [0.25, 0.65], wide: true },
  shelf: { w: [0.3, 2.2], d: [0.18, 0.5], h: [0.6, 2.3], wide: true },
  floorLamp: { w: [0.15, 1], d: [0.15, 1], h: [1.2, 2.1] },
  vase: { w: [0.05, 0.5], d: [0.05, 0.5], h: [0.1, 0.9] },
  plant: { w: [0.15, 1.2], d: [0.15, 1.2], h: [0.25, 2.2] },
  diningTable: { w: [0.7, 2.6], d: [0.55, 1.3], h: [0.68, 0.8], wide: true },
  sideTable: { w: [0.25, 0.7], d: [0.2, 0.7], h: [0.4, 0.75], wide: true },
  consoleTable: { w: [0.6, 2], d: [0.2, 0.5], h: [0.65, 1], wide: true },
  tableLamp: { w: [0.08, 0.5], d: [0.08, 0.5], h: [0.2, 0.8] },
  pendant: { w: [0.12, 1.2], d: [0.12, 1.2], h: [0.12, 1.5], wide: true },
  sofa: { w: [1.2, 3.2], d: [0.6, 1.8], h: [0.6, 1.15], wide: true },
  armchair: { w: [0.55, 1.1], d: [0.55, 1.1], h: [0.65, 1.2] },
  bed: { w: [0.8, 2.15], d: [1.85, 2.35], h: [0.25, 1.5] },
  chestOfDrawers: { w: [0.4, 1.8], d: [0.25, 0.6], h: [0.5, 1.4], wide: true },
  nightstand: { w: [0.25, 0.65], d: [0.2, 0.55], h: [0.35, 0.8], wide: true },
  wardrobe: { w: [0.6, 2.6], d: [0.35, 0.7], h: [1.4, 2.4], wide: true },
  desk: { w: [0.7, 2], d: [0.4, 0.95], h: [0.7, 0.95], wide: true },
  officeChair: { w: [0.45, 0.8], d: [0.45, 0.8], h: [0.85, 1.4] },
  tvUnit: { w: [0.9, 2.4], d: [0.28, 0.55], h: [0.3, 0.75], wide: true },
}
/** Objets plats : deux cotes suffisent, l'épaisseur est fixée. */
const FLAT = {
  rug: { side: [0.5, 4], thickness: 0.014 },
  art: { side: [0.15, 2], thickness: 0.02 },
  mirror: { side: [0.2, 2], thickness: 0.03 },
}

const UNITS = [
  [/^(?:mm|millim)/i, 0.001],
  [/^(?:cm|centim)/i, 0.01],
  [/^(?:m\b|m[eè]tre|meter)/i, 1],
  [/^(?:in\b|inch|pouce|")/i, 0.0254],
]
const NUMBER = String.raw`(?:\b([DWLPH])\.?\s*)?(\d+(?:[.,]\d+)?)\s*(?:cm|mm)?\s*([DWLPH]\b)?`
const SEPARATOR = String.raw`\s*[x×*]\s*`
const TRIPLE = new RegExp(`${NUMBER}${SEPARATOR}${NUMBER}${SEPARATOR}${NUMBER}`, "i")
const PAIR = new RegExp(`${NUMBER}${SEPARATOR}${NUMBER}`, "i")

const round = (value) => Math.round(value * 1000) / 1000
const within = (value, [min, max]) => value >= min && value <= max

/** Lit « 80 x 40 x 75 cm », « 35D x 21W x 11H centimetres », « L80 x P40 x H75 cm ». */
function readValues(text, pattern, defaultUnit) {
  const raw = String(text ?? "").replace(/\u00a0/g, " ")
  const match = raw.match(pattern)
  if (!match) return null
  const written = match[0].match(/(mm|cm)/i)?.[0] ?? raw.slice(match.index + match[0].length).trim()
  const factor = UNITS.find(([unit]) => unit.test(written))?.[1] ?? defaultUnit
  if (!factor) return null
  const values = []
  for (let i = 1; i < match.length; i += 3) {
    values.push({
      label: (match[i] ?? match[i + 2] ?? "").toUpperCase(),
      value: Number(match[i + 1].replace(",", ".")) * factor,
    })
  }
  return values
}

function labelled(values) {
  const get = (...labels) => values.find(({ label }) => labels.includes(label))?.value
  const h = get("H")
  const w = get("W") ?? get("L")
  const d = get("D", "P") ?? (get("W") !== undefined ? get("L") : undefined)
  return [w, d, h].every((value) => value !== undefined) ? { w, d, h } : null
}

function fit({ w, d, h }, rule) {
  if (rule.wide && d > w) [w, d] = [d, w]
  if (!within(w, rule.w) || !within(d, rule.d) || !within(h, rule.h)) return null
  return { w: round(w), d: round(d), h: round(h) }
}

/** Essaie les autres ordres, la plus grande hauteur d'abord. */
function reorder(values, rule) {
  const sorted = [...values].sort((a, b) => b - a)
  for (let i = 0; i < 3; i += 1) {
    const [a, b] = sorted.filter((_, index) => index !== i)
    const found = fit({ w: a, d: b, h: sorted[i] }, rule) ?? fit({ w: b, d: a, h: sorted[i] }, rule)
    if (found) return found
  }
  return null
}

/** `rows` : [{ name, value }]. Renvoie null si aucune cote n'est vraisemblable. */
export function plausibleSize(kind, rows, title) {
  const sources = (rows ?? [])
    .filter(({ name }) => /dimension|^size$|^taille$/i.test(name) && !/package|colis|emball/i.test(name))
    .map(({ value }) => ({ text: value, unit: 0.01 }))
  // Dans un titre, l'unité doit être écrite : « 2 x 5 x 10 » peut être un lot.
  sources.push({ text: title, unit: null })

  const flat = FLAT[kind]
  if (flat) {
    for (const { text, unit } of sources) {
      const values = readValues(text, PAIR, unit)?.map(({ value }) => value)
      if (!values || TRIPLE.test(String(text)) || !values.every((value) => within(value, flat.side))) continue
      const [long, short] = [Math.max(...values), Math.min(...values)].map(round)
      return kind === "rug"
        ? { w: long, d: short, h: flat.thickness }
        : { w: short, d: flat.thickness, h: long }
    }
    return null
  }

  const rule = RULES[kind]
  if (!rule) return null
  const triples = sources.map(({ text, unit }) => readValues(text, TRIPLE, unit)).filter(Boolean)
  for (const values of triples) {
    const named = labelled(values)
    const found = named && fit(named, rule)
    if (found) return found
  }
  for (const values of triples) {
    const [w, d, h] = values.map(({ value }) => value)
    const found = fit({ w, d, h }, rule) ?? reorder([w, d, h], rule)
    if (found) return found
  }

  if (kind === "floorLamp") {
    // Colis à plat, mais hauteur réelle donnée à part sous le nom « Shade Height ».
    const height = (rows ?? []).find(({ name }) => /shade height/i.test(name))?.value
    const h = Number(String(height ?? "").match(/^[\d.]+(?= ?cent)/i)?.[0]) / 100
    if (triples[0] && within(h, rule.h)) {
      const [w, d] = triples[0].map(({ value }) => value).sort((a, b) => b - a)
      return fit({ w, d, h }, rule)
    }
  }
  if (kind === "parasol") {
    for (const { text, unit } of sources) {
      const values = readValues(text, PAIR, unit)
      const w = values?.find(({ label }) => label === "W")?.value
      const h = values?.find(({ label }) => label === "H")?.value
      const found = w && h && fit({ w, d: w, h }, rule)
      if (found) return found
    }
  }
  return null
}
