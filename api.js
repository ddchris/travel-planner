// Every network call lives here. Raw responses are parsed into planner.js types before they leave this module.
import {
  PREFERENCES, RESTAURANT_SELECTOR, HOTEL_TYPES, SEARCH_RADII_KM,
  classifyTags, displayName, searchArea, needsWiderSearch, splitWeatherDates, lastYear, densestCenter, bboxDiagonalKm, FOCUS_ABOVE_KM,
} from './planner.js'

/** kind: 'busy' | 'timeout' | 'network' | 'http' — the UI maps each kind to a message. */
export class ApiError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true })
  })

async function getJson(url, { signal, timeout = 20000, init } = {}) {
  const combined = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])])
  let res
  try {
    res = await fetch(url, { ...init, signal: combined })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new ApiError(e?.name === 'TimeoutError' ? 'timeout' : 'network', `${url}: ${e?.message ?? e}`)
  }
  if (!res.ok) throw new ApiError(res.status === 429 || res.status >= 500 ? 'busy' : 'http', `${url}: HTTP ${res.status}`)
  try {
    return await res.json()
  } catch {
    throw new ApiError('busy', `${url}: not JSON`)
  }
}

// ---------- Countries (restcountries.com v1-v4 now requires an API key, so the list is local) ----------

const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
  'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT ' +
  'JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' +
  'TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ')

export const POPULAR_COUNTRIES = ['JP', 'KR', 'TW', 'TH', 'VN', 'SG', 'HK', 'MY', 'US', 'FR', 'GB', 'IT', 'AU']

/** @returns {{ code: string, name: string }[]} sorted for zh-TW readers */
export function listCountries() {
  const names = new Intl.DisplayNames(['zh-TW'], { type: 'region' })
  const collator = new Intl.Collator('zh-TW')
  return COUNTRY_CODES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) => collator.compare(a.name, b.name))
}

// ---------- Region search: Photon (type-ahead, handles CJK prefixes) then Nominatim ----------

const PLACE_TYPES = { city: '城市', state: '州／省', county: '郡／縣', district: '行政區', locality: '地點' }
let nominatimFreeAt = 0

/** Nominatim's usage policy allows one request per second; this queues callers to honour it. */
async function nominatim(params, signal) {
  const wait = nominatimFreeAt - Date.now()
  nominatimFreeAt = Math.max(Date.now(), nominatimFreeAt) + 1100
  if (wait > 0) await sleep(wait)
  const qs = new URLSearchParams({ format: 'jsonv2', 'accept-language': 'zh-TW', ...params })
  return getJson(`https://nominatim.openstreetmap.org/search?${qs}`, { signal })
}

const num = (s) => Number.parseFloat(s)

async function photonSearch(query, countryCode, signal) {
  const qs = new URLSearchParams({ q: query, limit: '8', countrycode: countryCode, lang: 'default' })
  for (const layer of Object.keys(PLACE_TYPES)) qs.append('layer', layer)
  const json = await getJson(`https://photon.komoot.io/api/?${qs}`, { signal, timeout: 10000 })
  return (json.features ?? [])
    .filter((f) => f.properties?.countrycode?.toUpperCase() === countryCode.toUpperCase())
    .map((f) => {
      const p = f.properties
      const [lon, lat] = f.geometry.coordinates
      const e = p.extent
      return {
        name: p.name,
        label: [p.name, p.county !== p.name ? p.county : null, p.state !== p.name ? p.state : null].filter(Boolean).join('，'),
        type: PLACE_TYPES[p.type] ?? '地點',
        bbox: e ? { west: e[0], north: e[1], east: e[2], south: e[3] } : null,
        center: { lat, lon },
      }
    })
}

async function nominatimSearch(query, countryCode, signal) {
  const rows = await nominatim({ q: query, countrycodes: countryCode.toLowerCase(), limit: '8' }, signal)
  const areaFirst = (r) => (r.category === 'boundary' || r.category === 'place' ? 0 : 1)
  return rows
    .sort((a, b) => areaFirst(a) - areaFirst(b))
    .map((r) => {
      const [south, north, west, east] = r.boundingbox.map(num)
      return {
        name: r.name || r.display_name.split(',')[0],
        label: r.display_name,
        type: areaFirst(r) ? '地點' : PLACE_TYPES[r.addresstype] ?? '行政區',
        bbox: { south, west, north, east },
        center: { lat: num(r.lat), lon: num(r.lon) },
      }
    })
}

/** @returns {Promise<{ name: string, label: string, type: string, bbox: import('./planner.js').BBox|null, center: import('./planner.js').LatLon }[]>} */
export async function searchRegions(query, countryCode, signal) {
  const fromPhoton = await photonSearch(query, countryCode, signal).catch((e) => {
    if (signal?.aborted) throw e
    return []
  })
  if (fromPhoton.length) return fromPhoton
  return nominatimSearch(query, countryCode, signal)
}

export async function lookupCountry(code, signal) {
  const [row] = await nominatim({ country: code, limit: '1' }, signal)
  if (!row) return null
  const [south, north, west, east] = row.boundingbox.map(num)
  return { center: { lat: num(row.lat), lon: num(row.lon) }, bbox: { south, west, north, east } }
}

// ---------- POIs: Overpass ----------

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]
let overpassPreferred = 0

const selector = ([key, values]) => `nwr["${key}"~"^(${values})$"]["name"];`
const bboxParam = (b) => [b.south, b.west, b.north, b.east].map((n) => n.toFixed(5)).join(',')

/** Per preference: mapped areas with a Wikidata link first (usually the notable ones), then nodes, then the rest. */
export function overpassQuery(area, prefs) {
  const perPref = prefs.map((id) => [
    `(${PREFERENCES[id].selectors.map(selector).join('')})->.p;`,
    '(way.p["wikidata"];relation.p["wikidata"];);out tags center 60;',
    'node.p["wikidata"];out tags center 40;',
    '(.p;-nwr.p["wikidata"];);out tags center 25;',
  ].join(''))
  const hotels = Object.keys(HOTEL_TYPES).join('|')
  return [
    `[out:json][timeout:25][bbox:${bboxParam(area)}];`,
    ...perPref,
    `${selector(RESTAURANT_SELECTOR)}out tags center 300;`,
    `${selector(['tourism', hotels])}out tags center 120;`,
  ].join('\n')
}

const HEDGE_AFTER_MS = 12000
const RETRY_AFTER_MS = 8000

/**
 * Public mirrors are often at capacity or hang, so the next mirror starts when one fails or has been silent
 * for HEDGE_AFTER_MS. The first good answer wins and cancels the rest; the winner is tried first next time.
 */
function overpassOnce(query, signal) {
  const order = OVERPASS_ENDPOINTS.map((_, n) => (overpassPreferred + n) % OVERPASS_ENDPOINTS.length)
  const stop = new AbortController()
  const combined = AbortSignal.any([stop.signal, ...(signal ? [signal] : [])])
  return new Promise((resolve, reject) => {
    let started = 0
    let running = 0
    let settled = false
    let lastError = new ApiError('busy', 'no Overpass endpoint answered')
    let timer
    const finish = (fn, value) => {
      settled = true
      clearTimeout(timer)
      stop.abort()
      fn(value)
    }
    const launch = () => {
      if (settled || started >= order.length) return
      const i = order[started++]
      running++
      clearTimeout(timer)
      timer = setTimeout(launch, HEDGE_AFTER_MS)
      getJson(OVERPASS_ENDPOINTS[i], { signal: combined, timeout: 45000, init: { method: 'POST', body: new URLSearchParams({ data: query }) } })
        .then((json) => {
          if (/error|timed out/i.test(json.remark ?? '')) throw new ApiError('busy', json.remark)
          overpassPreferred = i
          if (!settled) finish(resolve, json)
        })
        .catch((e) => {
          running--
          if (settled) return
          if (signal?.aborted) return finish(reject, e)
          lastError = e
          if (started < order.length) launch()
          else if (!running) finish(reject, lastError instanceof ApiError ? lastError : new ApiError('network', String(e)))
        })
    }
    launch()
  })
}

/** Overpass asks clients to back off and retry when every slot is busy; one more round usually gets through. */
async function overpass(query, signal) {
  try {
    return await overpassOnce(query, signal)
  } catch (e) {
    if (signal?.aborted || !(e instanceof ApiError) || e.kind === 'http') throw e
    await sleep(RETRY_AFTER_MS, signal)
    return overpassOnce(query, signal)
  }
}

/** @returns {import('./planner.js').Poi[]} */
export function parseOverpass(json, prefs) {
  const seen = new Set()
  const pois = []
  for (const el of json.elements ?? []) {
    const tags = el.tags ?? {}
    const lat = el.lat ?? el.center?.lat
    const lon = el.lon ?? el.center?.lon
    const name = displayName(tags)
    const id = `${el.type}/${el.id}`
    if (lat == null || lon == null || !name || seen.has(id)) continue
    const kind = classifyTags(tags, prefs)
    if (!kind) continue
    seen.add(id)
    pois.push({ id, ...kind, name, lat, lon, tags })
  }
  return pois
}

/**
 * Regions wider than FOCUS_ABOVE_KM are re-centred on their densest cluster of notable sights.
 * Returns the same region object when no change is needed or the lookup fails.
 * @param {import('./planner.js').Region} region
 */
export async function focusRegion(region, signal) {
  if (!region.bbox || bboxDiagonalKm(region.bbox) <= FOCUS_ABOVE_KM) return region
  const query = `[out:json][timeout:25][bbox:${bboxParam(region.bbox)}];nwr["tourism"~"^(attraction|museum|viewpoint|zoo|theme_park)$"]["wikidata"];out center 600;`
  try {
    const json = await overpass(query, signal)
    const points = (json.elements ?? []).map((el) => ({ lat: el.lat ?? el.center?.lat, lon: el.lon ?? el.center?.lon })).filter((p) => p.lat != null)
    const center = densestCenter(points, SEARCH_RADII_KM[0])
    return center ? { ...region, center, bbox: null } : region
  } catch (e) {
    if (signal?.aborted) throw e
    return region
  }
}

/**
 * Queries the region, widening the radius while there are too few results.
 * @param {import('./planner.js').TripRequest} req
 */
export async function fetchPois(req, { signal, onWiden } = {}) {
  let pois = []
  for (let attempt = 0; attempt < SEARCH_RADII_KM.length; attempt++) {
    if (attempt > 0) onWiden?.(SEARCH_RADII_KM[attempt])
    pois = parseOverpass(await overpass(overpassQuery(searchArea(req.region, attempt), req.prefs), signal), req.prefs)
    if (!needsWiderSearch(pois, req)) return { pois, widenedToKm: attempt > 0 ? SEARCH_RADII_KM[attempt] : null }
  }
  return { pois, widenedToKm: SEARCH_RADII_KM.at(-1) }
}

// ---------- Weather: Open-Meteo forecast (≤16 days out) or last year's archive ----------

const DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code'

function readDaily(daily, source, toTripDate) {
  const out = {}
  daily.time.forEach((day, i) => {
    const date = toTripDate(day)
    out[date] = {
      date,
      tMax: Math.round(daily.temperature_2m_max[i]),
      tMin: Math.round(daily.temperature_2m_min[i]),
      precipMm: Math.round((daily.precipitation_sum[i] ?? 0) * 10) / 10,
      precipProb: daily.precipitation_probability_max?.[i] ?? null,
      code: daily.weather_code[i] ?? null,
      source,
    }
  })
  return out
}

/** @returns {Promise<Record<string, import('./planner.js').DayWeather>>} */
export async function fetchWeather(center, dates, today, signal) {
  const { forecast, history } = splitWeatherDates(dates, today)
  const at = `latitude=${center.lat.toFixed(3)}&longitude=${center.lon.toFixed(3)}&timezone=auto`
  const jobs = []
  if (forecast.length) {
    const url = `https://api.open-meteo.com/v1/forecast?${at}&daily=${DAILY},precipitation_probability_max&start_date=${forecast[0]}&end_date=${forecast.at(-1)}`
    jobs.push(getJson(url, { signal }).then((j) => readDaily(j.daily, 'forecast', (d) => d)))
  }
  if (history.length) {
    const back = new Map(history.map((d) => [lastYear(d), d]))
    const url = `https://archive-api.open-meteo.com/v1/archive?${at}&daily=${DAILY}&start_date=${lastYear(history[0])}&end_date=${lastYear(history.at(-1))}`
    jobs.push(getJson(url, { signal }).then((j) => readDaily(j.daily, 'history', (d) => back.get(d) ?? d)))
  }
  return Object.assign({}, ...(await Promise.all(jobs)))
}

// ---------- Route lines: OSRM (FOSSGIS foot server for walks, project-osrm demo for longer legs) ----------

/** @returns {Promise<[number, number][]|null>} lat/lon pairs, or null so the caller draws straight lines */
export async function fetchRoute(points, mode, signal) {
  if (points.length < 2) return null
  const coords = points.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';')
  const base = mode === 'walk' ? 'https://routing.openstreetmap.de/routed-foot/route/v1/foot' : 'https://router.project-osrm.org/route/v1/driving'
  try {
    const json = await getJson(`${base}/${coords}?overview=simplified&geometries=geojson`, { signal, timeout: 12000 })
    return json.routes?.[0]?.geometry?.coordinates?.map(([lon, lat]) => [lat, lon]) ?? null
  } catch (e) {
    if (signal?.aborted) throw e
    return null
  }
}
