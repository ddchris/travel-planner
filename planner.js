// Pure planning core: no DOM, no network. Every function here is deterministic.

/**
 * @typedef {'nature'|'culture'|'religious'|'family'|'food'|'shopping'|'viewpoint'|'nightlife'|'landmark'} PrefId
 * @typedef {'relaxed'|'normal'|'packed'} Pace
 * @typedef {'spring'|'summer'|'autumn'|'winter'|'tropical'} SeasonId
 * @typedef {{ lat: number, lon: number }} LatLon
 * @typedef {{ south: number, west: number, north: number, east: number }} BBox
 * @typedef {{ code: string, name: string }} Country
 * @typedef {{ name: string, label?: string, bbox: BBox|null, center: LatLon }} Region
 * @typedef {{ adults: number, children: number }} Travelers
 * @typedef {{ country: Country, region: Region, start: string, end: string, travelers: Travelers, prefs: PrefId[], pace: Pace }} TripRequest
 * @typedef {{ id: string, kind: 'attraction'|'restaurant'|'hotel', category: string, name: string, lat: number, lon: number, indoor: boolean, tags: Record<string, string> }} Poi
 * @typedef {{ date: string, tMax: number, tMin: number, precipMm: number, precipProb: number|null, code: number|null, source: 'forecast'|'history' }} DayWeather
 * @typedef {{ poi: Poi, arrive: string, leave: string, travelMinutes: number }} Stop
 * @typedef {{ date: string, season: SeasonId, weather: DayWeather|null, stops: Stop[], lunch: Poi|null, lunchAt: string|null, dinner: Poi|null, dinnerAt: string|null, totalKm: number }} Day
 * @typedef {{ hotel: Poi|null, days: Day[] }} Itinerary
 * @typedef {[key: string, values: string, override?: { indoor: boolean }]} Selector
 */

/** Registry order is classification priority: a temple tagged tourism=attraction is "religious", not "landmark". */
/** @type {Record<PrefId, { label: string, selectors: Selector[], dwellMinutes: number, indoor: boolean, kids?: number, evening?: boolean }>} */
export const PREFERENCES = {
  nature: {
    label: '自然景觀',
    selectors: [['leisure', 'park|garden|nature_reserve'], ['natural', 'beach|peak|waterfall']],
    dwellMinutes: 90,
    indoor: false,
  },
  culture: {
    label: '文化歷史',
    selectors: [
      ['tourism', 'museum|gallery'],
      ['historic', 'castle|ruins|archaeological_site|monument|fort|city_gate|manor', { indoor: false }],
    ],
    dwellMinutes: 90,
    indoor: true,
  },
  religious: {
    label: '寺廟宗教',
    selectors: [['amenity', 'place_of_worship']],
    dwellMinutes: 60,
    indoor: false,
  },
  family: {
    label: '親子同樂',
    selectors: [['tourism', 'aquarium', { indoor: true }], ['tourism', 'zoo|theme_park'], ['leisure', 'water_park']],
    dwellMinutes: 150,
    indoor: false,
    kids: 3,
  },
  food: {
    label: '在地美食',
    selectors: [['amenity', 'marketplace|food_court']],
    dwellMinutes: 60,
    indoor: true,
  },
  shopping: {
    label: '購物',
    selectors: [['shop', 'mall|department_store']],
    dwellMinutes: 90,
    indoor: true,
  },
  viewpoint: {
    label: '觀景點',
    selectors: [['tourism', 'viewpoint']],
    dwellMinutes: 45,
    indoor: false,
  },
  nightlife: {
    label: '夜生活',
    selectors: [['amenity', 'bar|pub|nightclub']],
    dwellMinutes: 90,
    indoor: true,
    kids: -10,
    evening: true,
  },
  landmark: {
    label: '熱門地標',
    selectors: [['tourism', 'attraction']],
    dwellMinutes: 60,
    indoor: false,
  },
}

export const RESTAURANT_SELECTOR = /** @type {Selector} */ (['amenity', 'restaurant'])

/** `fit` is the bonus for families (children or 4+ people), `base` applies to everyone. */
export const HOTEL_TYPES = {
  hotel: { label: '飯店', base: 2, fit: 1 },
  apartment: { label: '公寓式住宿', base: 0, fit: 4 },
  guest_house: { label: '民宿', base: 1, fit: 1 },
  motel: { label: '汽車旅館', base: 0, fit: 0 },
  hostel: { label: '青年旅館', base: 0, fit: -3 },
}

export const PACES = {
  relaxed: { label: '悠閒', min: 2, max: 3, dwell: 1.2, endBy: 17 * 60 + 30 },
  normal: { label: '適中', min: 3, max: 4, dwell: 1, endBy: 18 * 60 + 30 },
  packed: { label: '緊湊', min: 5, max: 6, dwell: 0.75, endBy: 20 * 60 },
}

/** @type {Record<SeasonId, { label: string, outdoorWeight: number, tips: string[] }>} */
export const SEASONS = {
  spring: { label: '春季', outdoorWeight: 1.1, tips: ['氣候宜人，多安排戶外景點與散步路線', '早晚溫差大，記得帶件薄外套'] },
  summer: { label: '夏季', outdoorWeight: 0.95, tips: ['避開正午戶外活動，中午前後可安排室內景點', '注意防曬、多補充水分'] },
  autumn: { label: '秋季', outdoorWeight: 1.1, tips: ['賞楓好時節，戶外景點值得多停留', '日落提早，戶外行程盡量排在下午 4 點前'] },
  winter: { label: '冬季', outdoorWeight: 0.85, tips: ['冬季優先安排室內景點', '日照時間短，戶外行程排在白天並注意保暖'] },
  tropical: { label: '熱帶', outdoorWeight: 1, tips: ['熱帶地區午後常有陣雨，戶外景點盡量排在上午', '注意防曬與防蚊'] },
}

export const MAX_TRIP_DAYS = 14
export const SEARCH_RADII_KM = [12, 25, 40]

const DAY_START = 9 * 60
const LUNCH_FROM = 11 * 60 + 15
const LUNCH_MINUTES = 60
const DINNER_AT = 18 * 60
const DINNER_MINUTES = 75
const DISTANCE_PENALTY = 0.5
const RAIN_SHIFT = 3
const DIVERSITY = 0.8

const WEATHER_CODES = [
  [0, '晴'], [1, '晴時多雲'], [3, '多雲'], [48, '霧'], [57, '毛毛雨'], [67, '雨'], [77, '雪'], [82, '陣雨'], [86, '陣雪'], [99, '雷雨'],
]

export const weatherLabel = (code) => (code == null ? '' : (WEATHER_CODES.find(([max]) => code <= max) ?? [0, ''])[1])

/** @param {DayWeather|null|undefined} w */
export const isRainy = (w) => !!w && (w.precipMm >= 5 || (w.precipProb ?? 0) >= 60)

/** @returns {SeasonId} */
export function seasonFor(date, lat) {
  if (Math.abs(lat) < 23.5) return 'tropical'
  const month = Number(date.slice(5, 7))
  const m = lat < 0 ? ((month + 5) % 12) + 1 : month
  return m >= 3 && m <= 5 ? 'spring' : m >= 6 && m <= 8 ? 'summer' : m >= 9 && m <= 11 ? 'autumn' : 'winter'
}

const toDay = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))
const fromDay = (ms) => new Date(ms).toISOString().slice(0, 10)
export const addDays = (iso, n) => fromDay(toDay(iso) + n * 86400000)
export const daysBetween = (a, b) => Math.round((toDay(b) - toDay(a)) / 86400000)

export function dateRange(start, end) {
  const out = []
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d)
  return out
}

/** Feb 29 has no counterpart last year, so it falls back to Feb 28. */
export function lastYear(iso) {
  const y = String(+iso.slice(0, 4) - 1).padStart(4, '0')
  const md = iso.slice(5) === '02-29' ? '02-28' : iso.slice(5)
  return `${y}-${md}`
}

/** Open-Meteo forecasts reach 16 days ahead; anything later uses the same dates last year. */
export function splitWeatherDates(dates, today) {
  const horizon = addDays(today, 15)
  return { forecast: dates.filter((d) => d <= horizon), history: dates.filter((d) => d > horizon) }
}

/** @param {TripRequest} req @returns {string[]} */
export function validateRequest(req, today) {
  const errors = []
  if (!req.country?.code) errors.push('請選擇國家')
  if (!req.region?.center) errors.push('請輸入並選擇要前往的地區')
  const iso = /^\d{4}-\d{2}-\d{2}$/
  if (!iso.test(req.start ?? '') || !iso.test(req.end ?? '')) errors.push('請選擇出發與回程日期')
  else if (req.start < today) errors.push('出發日期不能早於今天')
  else if (req.end < req.start) errors.push('回程日期不能早於出發日期')
  else if (daysBetween(req.start, req.end) + 1 > MAX_TRIP_DAYS) errors.push(`行程最多 ${MAX_TRIP_DAYS} 天，請縮短日期範圍`)
  const { adults = 0, children = 0 } = req.travelers ?? {}
  if (!Number.isInteger(adults) || !Number.isInteger(children) || adults < 0 || children < 0) errors.push('人數必須是 0 以上的整數')
  else if (adults < 1) errors.push('至少需要 1 位成人')
  if (!req.prefs?.length) errors.push('請至少選擇一種旅遊偏好')
  return errors
}

const rad = (d) => (d * Math.PI) / 180
/** @param {LatLon} a @param {LatLon} b */
export function haversineKm(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Walking under 1.5 km (4.5 km/h), otherwise transit at ~25 km/h plus 10 minutes of waiting. Rounded up to 5 minutes. */
export function travelMinutes(km) {
  const raw = km < 1.5 ? (km / 4.5) * 60 : (km / 25) * 60 + 10
  return Math.max(5, Math.ceil(raw / 5) * 5)
}
export const travelMode = (km) => (km < 1.5 ? 'walk' : 'transit')

const centroid = (points) => ({
  lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
  lon: points.reduce((s, p) => s + p.lon, 0) / points.length,
})

function boxAround(c, km) {
  const dLat = km / 111.32
  const dLon = km / (111.32 * Math.max(0.1, Math.cos(rad(c.lat))))
  return { south: c.lat - dLat, west: c.lon - dLon, north: c.lat + dLat, east: c.lon + dLon }
}

/** Attempt 0 stays inside the region (capped to a radius); later attempts widen beyond it. */
/** @param {Region} region @returns {BBox} */
export function searchArea(region, attempt = 0) {
  const box = boxAround(region.center, SEARCH_RADII_KM[Math.min(attempt, SEARCH_RADII_KM.length - 1)])
  const b = region.bbox
  if (attempt > 0 || !b || bboxDiagonalKm(b) < 6) return box
  return { south: Math.max(b.south, box.south), west: Math.max(b.west, box.west), north: Math.min(b.north, box.north), east: Math.min(b.east, box.east) }
}

export const FOCUS_ABOVE_KM = 80
export const bboxDiagonalKm = (b) => haversineKm({ lat: b.south, lon: b.west }, { lat: b.north, lon: b.east })

/** Centre of the busiest cluster: a province's centroid is often countryside, its sights are not. */
/** @param {LatLon[]} points @returns {LatLon|null} */
export function densestCenter(points, radiusKm) {
  let best = []
  for (const p of points) {
    const near = points.filter((q) => haversineKm(p, q) <= radiusKm)
    if (near.length > best.length) best = near
  }
  return best.length ? centroid(best) : null
}

/** @param {Poi[]} pois @param {TripRequest} req */
export function needsWiderSearch(pois, req) {
  const days = daysBetween(req.start, req.end) + 1
  const attractions = pois.filter((p) => p.kind === 'attraction').length
  const restaurants = pois.filter((p) => p.kind === 'restaurant').length
  return attractions < days * PACES[req.pace].min || restaurants < days * 2
}

const matches = (value, values) => value != null && values.split('|').includes(value)

/** Maps raw OSM tags to a POI kind using the registries above; null when nothing matches. */
/** @param {Record<string, string>} tags @param {PrefId[]} prefs */
export function classifyTags(tags, prefs) {
  for (const [id, pref] of Object.entries(PREFERENCES)) {
    if (!prefs.includes(/** @type {PrefId} */ (id))) continue
    const hit = pref.selectors.find(([k, v]) => matches(tags[k], v))
    if (hit) return { kind: 'attraction', category: id, indoor: hit[2]?.indoor ?? pref.indoor }
  }
  if (matches(tags[RESTAURANT_SELECTOR[0]], RESTAURANT_SELECTOR[1])) return { kind: 'restaurant', category: tags.cuisine ?? 'restaurant', indoor: true }
  if (tags.tourism in HOTEL_TYPES) return { kind: 'hotel', category: tags.tourism, indoor: true }
  return null
}

export const displayName = (tags) => tags['name:zh-Hant'] ?? tags['name:zh-TW'] ?? tags['name:zh'] ?? tags.name

/** Fame is approximated by Wikidata/Wikipedia links and how many languages the name is translated into. */
/** @param {Poi} poi @param {TripRequest} req @param {SeasonId} season @param {DayWeather|null} [dayWeather] */
export function scoreAttraction(poi, req, season, dayWeather) {
  const t = poi.tags
  const pref = PREFERENCES[/** @type {PrefId} */ (poi.category)]
  const translations = Object.keys(t).filter((k) => k.startsWith('name:')).length
  let s = 1 + (t.wikidata ? 2 : 0) + (t.wikipedia ? 1 : 0) + (t.heritage ? 1 : 0) + Math.min(4, Math.log2(1 + translations))
  if (t.tourism === 'attraction' && poi.category !== 'landmark') s += 1
  if (!poi.indoor) s *= SEASONS[season].outdoorWeight
  if (isRainy(dayWeather)) s += poi.indoor ? RAIN_SHIFT : -RAIN_SHIFT
  if (req.travelers.children > 0) s += pref?.kids ?? 0
  return s
}

/** @param {Poi[]} hotels @param {LatLon} center @param {Travelers} travelers */
export function pickHotel(hotels, center, travelers) {
  const family = travelers.children > 0 || travelers.adults + travelers.children >= 4
  let best = null
  let bestScore = -Infinity
  for (const h of hotels) {
    const type = HOTEL_TYPES[h.category] ?? HOTEL_TYPES.hotel
    const stars = Math.min(5, parseFloat(h.tags.stars) || 0)
    const score = type.base + (family ? type.fit : 0) + stars * 0.3 + (h.tags.wikidata ? 1 : 0) - haversineKm(h, center) * 0.6
    if (score > bestScore) [best, bestScore] = [h, score]
  }
  return best
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Seeded k-means++ on lat/lon, then a capacity-bounded assignment so every day gets an even share. */
/** @template {LatLon} T @param {T[]} points @param {number} k @param {number} capacity @returns {T[][]} */
export function clusterByDay(points, k, capacity = Math.ceil(points.length / k), seed = 7) {
  if (!points.length) return Array.from({ length: k }, () => [])
  const rand = mulberry32(seed)
  const centers = [points[Math.floor(rand() * points.length)]]
  while (centers.length < Math.min(k, points.length)) {
    const w = points.map((p) => Math.min(...centers.map((c) => haversineKm(p, c))) ** 2)
    let r = rand() * w.reduce((a, b) => a + b, 0)
    centers.push(points[Math.max(0, w.findIndex((x) => (r -= x) <= 0))])
  }
  let means = centers.map((c) => ({ lat: c.lat, lon: c.lon }))
  for (let iter = 0; iter < 30; iter++) {
    const groups = means.map(() => /** @type {T[]} */ ([]))
    for (const p of points) groups[nearestIndex(means, p)].push(p)
    const next = groups.map((g, i) => (g.length ? centroid(g) : means[i]))
    if (next.every((m, i) => m.lat === means[i].lat && m.lon === means[i].lon)) break
    means = next
  }
  while (means.length < k) means.push(means[means.length - 1])
  const pairs = []
  points.forEach((p, i) => means.forEach((m, c) => pairs.push([haversineKm(p, m), i, c])))
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
  const out = means.map(() => /** @type {T[]} */ ([]))
  const taken = new Set()
  for (const [, i, c] of pairs) {
    if (taken.has(i) || out[c].length >= capacity) continue
    taken.add(i)
    out[c].push(points[i])
  }
  return out
}

const nearestIndex = (list, p) => list.reduce((best, x, i) => (haversineKm(x, p) < haversineKm(list[best], p) ? i : best), 0)

/** Nearest-neighbour from `start`, then 2-opt on the open path (start stays fixed). */
/** @template {LatLon} T @param {LatLon} start @param {T[]} points @returns {T[]} */
export function orderRoute(start, points) {
  const left = [...points]
  const route = []
  let at = start
  while (left.length) {
    const next = left.splice(nearestIndex(left, at), 1)[0]
    route.push(next)
    at = next
  }
  const path = [start, ...route]
  const d = (i, j) => (j < path.length ? haversineKm(path[i], path[j]) : 0)
  for (let improved = true; improved; ) {
    improved = false
    for (let i = 1; i < path.length - 1; i++) {
      for (let j = i + 1; j < path.length; j++) {
        if (d(i - 1, j) + d(i, j + 1) < d(i - 1, i) + d(j, j + 1) - 1e-9) {
          path.splice(i, j - i + 1, ...path.slice(i, j + 1).reverse())
          improved = true
        }
      }
    }
  }
  return /** @type {T[]} */ (path.slice(1))
}

export const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`

/** Keyed by name so a chain restaurant or bar is not repeated on another day. */
function nearestFree(pois, point, used) {
  let best = null
  for (const p of pois) if (!used.has(p.name) && (!best || haversineKm(p, point) < haversineKm(best, point))) best = p
  if (best) used.add(best.name)
  return best
}

const dwell = (poi, pace) => Math.round((PREFERENCES[poi.category]?.dwellMinutes ?? 60) * PACES[pace].dwell / 5) * 5

/** Timeline for one day; meals are placed here because where lunch happens changes the travel times around it. */
function scheduleDay(origin, ordered, ctx) {
  const { restaurants, usedMeals, pace, evening, usedEvening } = ctx
  let t = DAY_START
  let at = origin
  let km = 0
  const go = (to) => {
    const d = haversineKm(at, to)
    km += d
    at = to
    return travelMinutes(d)
  }
  const day = { stops: /** @type {Stop[]} */ ([]), lunch: null, lunchAt: null, dinner: null, dinnerAt: null }
  const eat = (meal, near, earliest, minutes) => {
    const r = nearestFree(restaurants, near, usedMeals)
    if (!r) return
    t = Math.max(t + go(r), earliest)
    day[meal] = r
    day[`${meal}At`] = hhmm(t)
    t += minutes
  }
  const visit = (poi) => {
    const travel = go(poi)
    const arrive = t + travel
    t = arrive + dwell(poi, pace)
    day.stops.push({ poi, arrive: hhmm(arrive), leave: hhmm(t), travelMinutes: travel })
  }
  for (const poi of ordered) {
    if (!day.lunch && t >= LUNCH_FROM) eat('lunch', { lat: (at.lat + poi.lat) / 2, lon: (at.lon + poi.lon) / 2 }, t, LUNCH_MINUTES)
    visit(poi)
  }
  if (!day.lunch) eat('lunch', at, LUNCH_FROM, LUNCH_MINUTES)
  const lastStopEnd = t
  eat('dinner', at, DINNER_AT, DINNER_MINUTES)
  const night = nearestFree(evening, at, usedEvening)
  if (night) visit(night)
  return { ...day, km, lastStopEnd }
}

/** Drop the weakest stop until the day finishes by the pace's end time (never below the pace minimum). */
function planDay(origin, picks, ctx, score) {
  let chosen = picks
  for (;;) {
    const ordered = orderRoute(origin, chosen)
    const probe = scheduleDay(origin, ordered, { ...ctx, usedMeals: new Set(ctx.usedMeals), usedEvening: new Set(ctx.usedEvening) })
    if (probe.lastStopEnd <= PACES[ctx.pace].endBy || chosen.length <= PACES[ctx.pace].min) return scheduleDay(origin, ordered, ctx)
    const weakest = chosen.reduce((w, p) => (score(p) < score(w) ? p : w))
    chosen = chosen.filter((p) => p !== weakest)
  }
}

/** Greedy pick where each repeat of a category is worth 20% less, so a museum-heavy city still gets its temples. */
function pickDiverse(ranked, n, score) {
  const left = [...ranked]
  const counts = {}
  const out = []
  while (out.length < n && left.length) {
    let best = 0
    let bestValue = -Infinity
    left.forEach((p, i) => {
      const v = score(p) * DIVERSITY ** (counts[p.category] ?? 0)
      if (v > bestValue) [best, bestValue] = [i, v]
    })
    const [p] = left.splice(best, 1)
    counts[p.category] = (counts[p.category] ?? 0) + 1
    out.push(p)
  }
  return out
}

/** Drops POIs that OSM maps twice (e.g. a temple node and its outline) by name within 1 km; keeps the first. */
function dedupe(pois) {
  const kept = []
  const ids = new Set()
  for (const p of pois) {
    if (ids.has(p.id) || kept.some((k) => k.name === p.name && haversineKm(k, p) < 1)) continue
    ids.add(p.id)
    kept.push(p)
  }
  return kept
}

/**
 * @param {TripRequest} req
 * @param {Poi[]} pois
 * @param {Record<string, DayWeather>} [weather]
 * @returns {Itinerary}
 */
export function buildItinerary(req, pois, weather = {}) {
  const dates = dateRange(req.start, req.end)
  const pace = PACES[req.pace]
  const lat = req.region.center.lat
  const tripSeason = seasonFor(dates[Math.floor(dates.length / 2)], lat)
  const baseScore = (p) => scoreAttraction(p, req, tripSeason)
  const byScore = (score) => (a, b) => score(b) - score(a) || (a.id < b.id ? -1 : 1)

  const attractions = dedupe(pois.filter((p) => p.kind === 'attraction' && req.prefs.includes(/** @type {PrefId} */ (p.category))).sort(byScore(baseScore)))
  const isEvening = (p) => !!PREFERENCES[p.category].evening
  const daytime = attractions.filter((p) => !isEvening(p))
  const evening = req.travelers.children > 0 ? [] : attractions.filter(isEvening)
  const restaurants = dedupe(pois.filter((p) => p.kind === 'restaurant'))
  const hotels = pois.filter((p) => p.kind === 'hotel')

  const candidates = pickDiverse(daytime, dates.length * pace.max, baseScore)
  const hotel = pickHotel(hotels, candidates.length ? centroid(candidates) : req.region.center, req.travelers)
  const origin = hotel ?? (candidates.length ? centroid(candidates) : req.region.center)
  const capacity = Math.min(pace.max, Math.ceil(candidates.length / dates.length))
  const groups = clusterByDay(candidates, dates.length, capacity)

  const rain = (d) => weather[d]?.precipMm ?? 0
  const indoorShare = (g) => (g.length ? g.filter((p) => p.indoor).length / g.length : 0)
  const wettestFirst = [...dates].sort((a, b) => rain(b) - rain(a) || (a < b ? -1 : 1))
  const groupsByIndoor = [...groups].sort((a, b) => indoorShare(b) - indoorShare(a))
  const picksFor = new Map(wettestFirst.map((d, i) => [d, groupsByIndoor[i]]))

  const assigned = new Set(candidates.map((p) => p.id))
  for (const date of wettestFirst) {
    const group = picksFor.get(date)
    if (!group.length || !isRainy(weather[date])) continue
    const season = seasonFor(date, lat)
    const center = centroid(group)
    const fit = (p) => scoreAttraction(p, req, season, weather[date]) - haversineKm(p, center) * DISTANCE_PENALTY
    picksFor.set(date, group.map((p) => {
      const best = daytime.reduce((b, u) => (!assigned.has(u.id) && (!b || fit(u) > fit(b)) ? u : b), null)
      if (!best || fit(best) <= fit(p)) return p
      assigned.delete(p.id)
      assigned.add(best.id)
      return best
    }))
  }

  const ctx = { restaurants, usedMeals: new Set(), pace: req.pace, evening, usedEvening: new Set() }
  const days = dates.map((date) => {
    const season = seasonFor(date, lat)
    const w = weather[date] ?? null
    const plan = planDay(origin, picksFor.get(date), ctx, (p) => scoreAttraction(p, req, season, w))
    return {
      date,
      season,
      weather: w,
      stops: plan.stops,
      lunch: plan.lunch,
      lunchAt: plan.lunchAt,
      dinner: plan.dinner,
      dinnerAt: plan.dinnerAt,
      totalKm: Math.round(plan.km * 10) / 10,
    }
  })
  return { hotel, days }
}
