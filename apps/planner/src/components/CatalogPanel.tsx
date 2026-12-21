import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { CATALOG, CATEGORIES, getVariant } from "@/catalog/catalog"
import { addCatalogAt } from "@/lib/place"
import { formatDimensions, formatPrice } from "@/lib/format"
import { usePlanner } from "@/store/planner"
import type { CatalogItem, FurnitureCategory, LevelId } from "@/types"
import { FurnitureThumb } from "./FurnitureThumb"
import { GripIcon, SearchIcon, CloseIcon, PlusIcon } from "./Icons"

const DEFAULT_POINTS: Record<LevelId, Record<FurnitureCategory, [number, number]>> = {
  rdc: {
    Salon: [2.1, 10.8],
    Cuisine: [2.0, 6.15],
    Chambre: [1.9, 1.8],
    "Salle d'eau": [1.2, 4.05],
    Déco: [5.3, 11.4],
    Garage: [5.3, 2.88],
    Bureau: [2.7, 0.8],
    Enfant: [1.9, 1.8],
    Jardin: [3.6, 15.0],
  },
  etage: {
    Salon: [2.3, 11.5],
    Cuisine: [3.0, 9.0],
    Chambre: [2.0, 2.2],
    "Salle d'eau": [5.6, 6.0],
    Déco: [3.8, 9.0],
    Garage: [5.3, 2.88],
    Bureau: [1.9, 6.2],
    Enfant: [1.9, 11.1],
    Jardin: [3.6, 15.0],
  },
}

/** Hauteurs fixes (voir `.catalog-row` dans index.css) : pas de mesure au défilement. */
const HEAD_HEIGHT = 40
const CARD_HEIGHT = 77
const OVERSCAN = 400

type Group = readonly [FurnitureCategory, CatalogItem[]]
type Row = { key: string; top: number; height: number } & (
  | { type: "head"; label: string; count: number }
  | { type: "card"; item: CatalogItem }
)

const CatalogCard = memo(function CatalogCard({
  item,
  onPlace,
}: {
  item: CatalogItem
  onPlace: (item: CatalogItem) => void
}) {
  const variant = getVariant(item, item.defaultVariant ?? item.variants[0]?.id ?? "")
  return (
    <div
      className="catalog-card"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("application/x-planner-item", item.id)
        event.dataTransfer.setData("text/plain", item.id)
        event.dataTransfer.effectAllowed = "copy"
      }}
      onClick={() => onPlace(item)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onPlace(item)
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Poser ${item.name}`}
    >
      <div className="catalog-card__thumb" style={{ background: `${variant.secondary}22` }}>
        <FurnitureThumb item={item} variant={variant} />
      </div>
      <div className="catalog-card__body">
        <div className="catalog-card__name">{item.name}</div>
        <div className="catalog-card__dims">
          {formatDimensions(item.w, item.d)}
          {item.model ? <span className="catalog-card__badge">GLB</span> : null}
          {item.price !== undefined ? (
            <span className="catalog-card__price" title="Prix indicatif à l'import">
              {formatPrice(item.price)}
            </span>
          ) : null}
        </div>
        <div className="catalog-card__variants" aria-hidden="true">
          {item.variants.slice(0, 4).map((entry) => (
            <span key={entry.id} style={{ background: entry.primary }} />
          ))}
        </div>
      </div>
      <span className="catalog-card__add" aria-hidden="true">
        <PlusIcon size={14} />
      </span>
    </div>
  )
})

/** N'affiche que les cartes proches de la zone visible : le catalogue en compte près de 500. */
function CatalogRows({
  groups,
  scroller,
  onPlace,
}: {
  groups: Group[]
  scroller: RefObject<HTMLDivElement | null>
  onPlace: (item: CatalogItem) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState<[number, number]>([0, 0])

  const { rows, total } = useMemo(() => {
    const result: Row[] = []
    let top = 0
    for (const [label, items] of groups) {
      result.push({ type: "head", key: `head-${label}`, top, height: HEAD_HEIGHT, label, count: items.length })
      top += HEAD_HEIGHT
      for (const item of items) {
        result.push({ type: "card", key: item.id, top, height: CARD_HEIGHT, item })
        top += CARD_HEIGHT
      }
    }
    return { rows: result, total: top }
  }, [groups])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    function update() {
      const offset = list.current?.offsetTop ?? 0
      const start = element!.scrollTop - offset - OVERSCAN
      const end = start + element!.clientHeight + OVERSCAN * 2
      let first = rows.findIndex((row) => row.top + row.height > start)
      if (first < 0) first = 0
      let last = first
      while (last < rows.length && rows[last]!.top < end) last += 1
      setRange((current) => (current[0] === first && current[1] === last ? current : [first, last]))
    }
    update()
    element.addEventListener("scroll", update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      element.removeEventListener("scroll", update)
      observer.disconnect()
    }
  }, [rows, scroller])

  return (
    <div ref={list} className="catalog-rows" style={{ height: total }}>
      {rows.slice(range[0], range[1]).map((row) => (
        <div key={row.key} className="catalog-row" style={{ top: row.top, height: row.height }}>
          {row.type === "head" ? (
            <div className="catalog-group__head">
              <h3>{row.label}</h3>
              <span>{row.count}</span>
            </div>
          ) : (
            <CatalogCard item={row.item} onPlace={onPlace} />
          )}
        </div>
      ))}
    </div>
  )
}

export function CatalogPanel() {
  const level = usePlanner((state) => state.level)
  const scroller = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState<FurnitureCategory | "Tout">("Tout")

  const results = useMemo(() => {
    const normalized = query
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim()
    return CATALOG.filter((item) => {
      if (category !== "Tout" && item.category !== category) return false
      if (!normalized) return true
      const haystack = `${item.name} ${item.category} ${item.keywords ?? ""}`
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
      return haystack.includes(normalized)
    })
  }, [category, query])

  const groups = useMemo(() => {
    const map = new Map<FurnitureCategory, typeof CATALOG>()
    for (const item of results) {
      const list = map.get(item.category) ?? []
      list.push(item)
      map.set(item.category, list)
    }
    return CATEGORIES.filter((cat) => map.has(cat)).map((cat) => [cat, map.get(cat) ?? []] as const)
  }, [results])

  const place = useCallback(
    (item: CatalogItem) => {
      addCatalogAt(item.id, DEFAULT_POINTS[level][item.category])
    },
    [level],
  )

  // Un nouveau filtre repart du haut de la liste.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [category, query])

  return (
    <aside className="panel catalog-panel">
      <div className="panel__head catalog-panel__head">
        <div className="panel__title-row">
          <div>
            <p className="eyebrow">Catalogue</p>
            <h2 className="panel__title">Meubles</h2>
          </div>
          <span className="count-pill">{CATALOG.length}</span>
        </div>
        <label className="search-field">
          <SearchIcon size={17} className="search-field__icon" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Rechercher un meuble"
            aria-label="Rechercher un meuble"
          />
          {query ? (
            <button type="button" className="search-field__clear" onClick={() => setQuery("")} aria-label="Effacer la recherche">
              <CloseIcon size={14} />
            </button>
          ) : (
            <kbd className="search-field__kbd">/</kbd>
          )}
        </label>
        <div className="chip-row catalog-chips" role="group" aria-label="Filtrer par catégorie">
          <button
            type="button"
            className={`chip${category === "Tout" ? " chip--active" : ""}`}
            onClick={() => setCategory("Tout")}
            aria-pressed={category === "Tout"}
          >
            Tout
          </button>
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`chip${category === cat ? " chip--active" : ""}`}
              onClick={() => setCategory(cat)}
              aria-pressed={category === cat}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div className="catalog-panel__scroll" ref={scroller}>
        <div className="catalog-hint">
          <GripIcon size={16} />
          <span>Glissez un meuble dans la scène, ou cliquez pour le poser.</span>
        </div>

        {groups.length === 0 ? (
          <div className="catalog-empty">
            <p>Aucun meuble ne correspond.</p>
            <button type="button" className="button button--ghost button--sm" onClick={() => { setQuery(""); setCategory("Tout") }}>
              Réinitialiser les filtres
            </button>
          </div>
        ) : null}

        <CatalogRows groups={groups} scroller={scroller} onPlace={place} />
      </div>
    </aside>
  )
}
