// Live check against the real free APIs: node scripts/smoke.mjs [region] [countryCode] [days]
import { searchRegions, focusRegion, fetchWeather, fetchPois, fetchRoute } from '../api.js'
import { buildItinerary, dateRange, addDays, weatherLabel, travelMode, haversineKm, PREFERENCES, SEASONS, HOTEL_TYPES } from '../planner.js'

const realFetch = globalThis.fetch
globalThis.fetch = (url, init = {}) =>
  realFetch(url, { ...init, headers: { 'User-Agent': 'travel-planner-smoke/1.0 (open-source demo)', ...init.headers } })

const [query = '京都', country = 'JP', days = '3'] = process.argv.slice(2)
const today = new Date().toISOString().slice(0, 10)
const start = addDays(today, 5)
const end = addDays(start, Number(days) - 1)
const t0 = Date.now()
const lap = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`

const regions = await searchRegions(query, country)
console.log(`[${lap()}] region candidates for "${query}" (${country}):`)
for (const r of regions.slice(0, 5)) console.log(`  - ${r.label} [${r.type}] center=${r.center.lat.toFixed(4)},${r.center.lon.toFixed(4)} bbox=${r.bbox ? 'yes' : 'no'}`)
if (!regions.length) throw new Error('no region found')
const region = await focusRegion(regions[0])
if (region !== regions[0]) console.log(`[${lap()}] large region, focused on densest sights at ${region.center.lat.toFixed(4)},${region.center.lon.toFixed(4)}`)

const req = {
  country: { code: country, name: country },
  region,
  start,
  end,
  travelers: { adults: 2, children: 0 },
  prefs: ['culture', 'religious', 'nature', 'landmark'],
  pace: 'normal',
}

const [weather, { pois, widenedToKm }] = await Promise.all([
  fetchWeather(region.center, dateRange(start, end), today),
  fetchPois(req, { onWiden: (km) => console.log(`[${lap()}] few results, widening to ${km} km`) }),
])
const count = (kind) => pois.filter((p) => p.kind === kind).length
console.log(`[${lap()}] weather days: ${Object.keys(weather).length}, POIs: ${count('attraction')} attractions / ${count('restaurant')} restaurants / ${count('hotel')} hotels${widenedToKm ? ` (widened to ${widenedToKm} km)` : ''}`)

const it = buildItinerary(req, pois, weather)
const h = it.hotel
console.log(`\n${region.name} ${start} → ${end}`)
console.log(`住宿：${h ? `${h.name}（${HOTEL_TYPES[h.category]?.label ?? h.category}）${h.id}` : '無'}`)
for (const [i, d] of it.days.entries()) {
  const w = d.weather
  console.log(`\n第 ${i + 1} 天 ${d.date} ${SEASONS[d.season].label} ${w ? `${weatherLabel(w.code)} ${w.tMin}~${w.tMax}°C 降雨 ${w.precipMm}mm (${w.source})` : '無天氣資料'}，約 ${d.totalKm} km`)
  const entries = [
    ...d.stops.map((s) => [s.arrive, `${s.arrive}-${s.leave} ${s.poi.name} [${PREFERENCES[s.poi.category].label}${s.poi.indoor ? '・室內' : ''}] 交通 ${s.travelMinutes} 分`]),
    ...(d.lunch ? [[d.lunchAt, `${d.lunchAt} 午餐 ${d.lunch.name}`]] : []),
    ...(d.dinner ? [[d.dinnerAt, `${d.dinnerAt} 晚餐 ${d.dinner.name}`]] : []),
  ].sort((a, b) => a[0].localeCompare(b[0]))
  for (const [, line] of entries) console.log(`  ${line}`)
}

const day1 = it.days[0]
const pts = [h ?? day1.stops[0].poi, ...day1.stops.map((s) => s.poi)]
const longest = Math.max(...pts.slice(1).map((p, i) => haversineKm(pts[i], p)))
const line = await fetchRoute(pts, travelMode(longest))
console.log(`\n[${lap()}] OSRM day-1 route (${travelMode(longest)}): ${line ? `${line.length} points` : 'failed, UI would draw straight lines'}`)

const ids = it.days.flatMap((d) => d.stops.map((s) => s.poi.id))
const meals = it.days.flatMap((d) => [d.lunch, d.dinner]).filter(Boolean).map((r) => r.name)
console.log(`checks: duplicate stops=${ids.length - new Set(ids).size}, repeated restaurants=${meals.length - new Set(meals).size}, days=${it.days.length}`)
