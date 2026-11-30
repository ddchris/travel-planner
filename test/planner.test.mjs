import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildItinerary, seasonFor, validateRequest, classifyTags, clusterByDay, searchArea, densestCenter, haversineKm, PACES } from '../planner.js'

const KYOTO = { lat: 35.0, lon: 135.77 }

function poi(id, kind, category, i, { indoor = false, tags = {} } = {}) {
  const ring = Math.floor(i / 8) + 1
  const angle = (i % 8) * (Math.PI / 4) + ring
  return {
    id: `${kind}/${id}`,
    kind,
    category,
    name: `${kind}-${id}`,
    lat: KYOTO.lat + Math.sin(angle) * 0.004 * ring,
    lon: KYOTO.lon + Math.cos(angle) * 0.005 * ring,
    indoor,
    tags: { name: `${kind}-${id}`, ...tags },
  }
}

function fixture({ outdoor = 30, indoor = 30, restaurants = 40, outdoorTags = {} } = {}) {
  return [
    ...Array.from({ length: outdoor }, (_, i) => poi(`park${i}`, 'attraction', 'nature', i, { tags: outdoorTags })),
    ...Array.from({ length: indoor }, (_, i) => poi(`museum${i}`, 'attraction', 'culture', i + 3, { indoor: true })),
    ...Array.from({ length: restaurants }, (_, i) => poi(`r${i}`, 'restaurant', 'restaurant', i)),
    poi('h1', 'hotel', 'hotel', 2),
    poi('h2', 'hotel', 'apartment', 5),
  ]
}

function request(overrides = {}) {
  return {
    country: { code: 'JP', name: '日本' },
    region: { name: '京都', bbox: null, center: KYOTO },
    start: '2027-04-10',
    end: '2027-04-12',
    travelers: { adults: 2, children: 0 },
    prefs: ['nature', 'culture'],
    pace: 'normal',
    ...overrides,
  }
}

const allStops = (it) => it.days.flatMap((d) => d.stops.map((s) => s.poi))

test('one day per date in the range, in order', () => {
  const it = buildItinerary(request({ start: '2027-04-10', end: '2027-04-13' }), fixture())
  assert.deepEqual(it.days.map((d) => d.date), ['2027-04-10', '2027-04-11', '2027-04-12', '2027-04-13'])
})

test('a single-day trip still gets a full day', () => {
  const it = buildItinerary(request({ start: '2027-04-10', end: '2027-04-10' }), fixture())
  assert.equal(it.days.length, 1)
  assert.ok(it.days[0].stops.length >= PACES.normal.min)
})

test('no attraction is visited twice and no restaurant is reused across the trip', () => {
  const it = buildItinerary(request({ start: '2027-04-10', end: '2027-04-16' }), fixture())
  const ids = allStops(it).map((p) => p.id)
  assert.equal(new Set(ids).size, ids.length)
  const meals = it.days.flatMap((d) => [d.lunch, d.dinner]).filter(Boolean).map((r) => r.name)
  assert.equal(meals.length, 14)
  assert.equal(new Set(meals).size, meals.length)
})

test('only attractions matching the chosen preferences are scheduled', () => {
  const it = buildItinerary(request({ prefs: ['culture'] }), fixture())
  assert.ok(allStops(it).length > 0)
  assert.ok(allStops(it).every((p) => p.category === 'culture'))
})

test('stops per day follow the pace', () => {
  for (const [pace, { min, max }] of Object.entries(PACES)) {
    const it = buildItinerary(request({ pace }), fixture())
    for (const day of it.days) {
      assert.ok(day.stops.length >= min && day.stops.length <= max, `${pace}: ${day.stops.length} stops on ${day.date}`)
    }
  }
})

test('the day runs forward from 09:00 with lunch around midday and dinner in the evening', () => {
  const it = buildItinerary(request(), fixture())
  for (const day of it.days) {
    const times = day.stops.flatMap((s) => [s.arrive, s.leave])
    assert.ok(times[0] >= '09:00')
    assert.deepEqual(times, [...times].sort())
    assert.ok(day.lunchAt >= '11:00' && day.lunchAt <= '15:00', `lunch at ${day.lunchAt}`)
    assert.ok(day.dinnerAt >= '18:00', `dinner at ${day.dinnerAt}`)
    assert.ok(day.totalKm > 0)
  }
})

test('rain on a day swaps its outdoor stops for indoor ones', () => {
  const pois = fixture({ outdoor: 20, indoor: 20, outdoorTags: { wikidata: 'Q1', wikipedia: 'ja:x' } })
  const req = request({ start: '2027-04-10', end: '2027-04-11' })
  const dry = (date) => ({ date, tMax: 20, tMin: 10, precipMm: 0, precipProb: 5, code: 0, source: 'forecast' })
  const wet = { date: '2027-04-11', tMax: 15, tMin: 10, precipMm: 22, precipProb: 90, code: 63, source: 'forecast' }
  const indoorOn = (it, i) => it.days[i].stops.filter((s) => s.poi.indoor).length

  const sunny = buildItinerary(req, pois, { '2027-04-10': dry('2027-04-10'), '2027-04-11': dry('2027-04-11') })
  assert.ok(indoorOn(sunny, 1) < sunny.days[1].stops.length, 'without rain the day mixes in outdoor spots')

  const rainy = buildItinerary(req, pois, { '2027-04-10': dry('2027-04-10'), '2027-04-11': wet })
  assert.equal(rainy.days[1].weather, wet)
  assert.ok(rainy.days[1].stops.length > 0)
  assert.equal(indoorOn(rainy, 1), rainy.days[1].stops.length, 'rainy day is all indoor')
  assert.ok(indoorOn(rainy, 0) < rainy.days[0].stops.length, 'the dry day still goes outdoors')
})

test('several chosen preferences are all represented, not just the highest-scoring kind', () => {
  const famousMuseums = Array.from({ length: 20 }, (_, i) =>
    poi(`m${i}`, 'attraction', 'culture', i, { indoor: true, tags: { wikidata: 'Q', wikipedia: 'x', 'name:en': 'x', 'name:ja': 'x' } }))
  const temples = Array.from({ length: 20 }, (_, i) => poi(`t${i}`, 'attraction', 'religious', i + 4, { tags: { wikidata: 'Q' } }))
  const restaurants = fixture().filter((p) => p.kind !== 'attraction')
  const it = buildItinerary(request({ prefs: ['culture', 'religious'], start: '2026-12-10', end: '2026-12-12' }), [...famousMuseums, ...temples, ...restaurants])
  const categories = allStops(it).map((p) => p.category)
  assert.ok(categories.filter((c) => c === 'religious').length >= 3, categories.join(','))
  assert.ok(categories.filter((c) => c === 'culture').length >= 3, categories.join(','))
})

test('seasons flip in the southern hemisphere and become tropical near the equator', () => {
  assert.equal(seasonFor('2027-07-15', 35), 'summer')
  assert.equal(seasonFor('2027-07-15', -33.9), 'winter')
  assert.equal(seasonFor('2027-01-15', -33.9), 'summer')
  assert.equal(seasonFor('2027-04-15', -37.8), 'autumn')
  assert.equal(seasonFor('2027-07-15', 13.7), 'tropical')
  const sydney = { lat: -33.87, lon: 151.21 }
  const shifted = fixture().map((p) => ({ ...p, lat: p.lat - KYOTO.lat + sydney.lat, lon: p.lon - KYOTO.lon + sydney.lon }))
  const it = buildItinerary(request({ region: { name: 'Sydney', bbox: null, center: sydney }, start: '2027-07-01', end: '2027-07-02' }), shifted)
  assert.deepEqual(it.days.map((d) => d.season), ['winter', 'winter'])
})

test('families get an apartment over a plain hotel at the same spot', () => {
  const pois = fixture()
  const apt = { ...pois.find((p) => p.id === 'hotel/h2'), lat: KYOTO.lat, lon: KYOTO.lon }
  const hotel = { ...pois.find((p) => p.id === 'hotel/h1'), lat: KYOTO.lat, lon: KYOTO.lon }
  const rest = pois.filter((p) => p.kind !== 'hotel')
  assert.equal(buildItinerary(request(), [...rest, hotel, apt]).hotel.id, 'hotel/h1')
  assert.equal(buildItinerary(request({ travelers: { adults: 2, children: 2 } }), [...rest, hotel, apt]).hotel.id, 'hotel/h2')
})

test('kids skip nightlife; adults get one evening stop after dinner', () => {
  const bars = Array.from({ length: 5 }, (_, i) => poi(`bar${i}`, 'attraction', 'nightlife', i, { indoor: true }))
  const req = request({ prefs: ['culture', 'nightlife'] })
  const adults = buildItinerary(req, [...fixture(), ...bars])
  for (const day of adults.days) {
    const last = day.stops.at(-1)
    assert.equal(last.poi.category, 'nightlife')
    assert.ok(last.arrive > day.dinnerAt)
    assert.ok(day.stops.slice(0, -1).every((s) => s.poi.category !== 'nightlife'))
  }
  const kids = buildItinerary({ ...req, travelers: { adults: 2, children: 1 } }, [...fixture(), ...bars])
  assert.ok(allStops(kids).every((p) => p.category !== 'nightlife'))
})

test('with too few attractions the plan degrades instead of failing', () => {
  const it = buildItinerary(request({ start: '2027-04-10', end: '2027-04-13' }), fixture({ outdoor: 3, indoor: 0, restaurants: 2 }))
  assert.equal(it.days.length, 4)
  assert.equal(allStops(it).length, 3)
  assert.equal(it.days.filter((d) => d.lunch).length + it.days.filter((d) => d.dinner).length, 2)
})

test('no POIs at all yields empty days, not an exception', () => {
  const it = buildItinerary(request(), [])
  assert.equal(it.hotel, null)
  assert.equal(it.days.length, 3)
  assert.ok(it.days.every((d) => d.stops.length === 0 && d.lunch === null))
})

test('validation explains what is wrong in Traditional Chinese', () => {
  const ok = request()
  assert.deepEqual(validateRequest(ok, '2027-01-01'), [])
  assert.deepEqual(validateRequest({ ...ok, end: '2027-04-09' }, '2027-01-01'), ['回程日期不能早於出發日期'])
  assert.deepEqual(validateRequest({ ...ok, end: '2027-04-30' }, '2027-01-01'), ['行程最多 14 天，請縮短日期範圍'])
  assert.deepEqual(validateRequest({ ...ok, start: '2026-12-01' }, '2027-01-01'), ['出發日期不能早於今天'])
  assert.deepEqual(validateRequest({ ...ok, travelers: { adults: 0, children: 2 } }, '2027-01-01'), ['至少需要 1 位成人'])
  assert.deepEqual(validateRequest({ ...ok, prefs: [], region: null }, '2027-01-01'), ['請輸入並選擇要前往的地區', '請至少選擇一種旅遊偏好'])
})

test('OSM tags map to the most specific chosen preference', () => {
  const temple = { amenity: 'place_of_worship', tourism: 'attraction', name: '清水寺' }
  assert.equal(classifyTags(temple, ['religious', 'landmark']).category, 'religious')
  assert.equal(classifyTags(temple, ['landmark']).category, 'landmark')
  assert.equal(classifyTags({ tourism: 'aquarium' }, ['family']).indoor, true)
  assert.equal(classifyTags({ tourism: 'zoo' }, ['family']).indoor, false)
  assert.equal(classifyTags({ amenity: 'restaurant', cuisine: 'ramen' }, ['nature']).kind, 'restaurant')
  assert.equal(classifyTags({ tourism: 'guest_house' }, ['nature']).kind, 'hotel')
  assert.equal(classifyTags({ shop: 'bakery' }, ['nature']), null)
})

test('day clusters are deterministic and evenly sized', () => {
  const points = fixture().filter((p) => p.kind === 'attraction').slice(0, 12)
  const a = clusterByDay(points, 3, 4)
  assert.deepEqual(a, clusterByDay(points, 3, 4))
  assert.deepEqual(a.map((g) => g.length), [4, 4, 4])
})

test('a huge region is capped to a radius around its center; later attempts widen', () => {
  const hokkaido = { name: '北海道', center: { lat: 43.06, lon: 141.35 }, bbox: { south: 41.15, west: 139.07, north: 45.71, east: 145.92 } }
  const first = searchArea(hokkaido, 0)
  assert.ok(first.north - first.south < 0.3)
  const wider = searchArea(hokkaido, 2)
  assert.ok(wider.north - wider.south > first.north - first.south)
  const town = { name: 'town', center: { lat: 35, lon: 135 }, bbox: { south: 34.95, west: 134.95, north: 35.05, east: 135.05 } }
  assert.deepEqual(searchArea(town, 0), town.bbox)
})

test('a large region is re-centred on its busiest cluster of sights, not its geometric middle', () => {
  const sapporo = { lat: 43.06, lon: 141.35 }
  const city = Array.from({ length: 12 }, (_, i) => ({ lat: sapporo.lat + (i % 4) * 0.01, lon: sapporo.lon + Math.floor(i / 4) * 0.01 }))
  const scattered = [{ lat: 43.45, lon: 142.82 }, { lat: 42.0, lon: 143.2 }, { lat: 44.3, lon: 142.4 }, { lat: 41.77, lon: 140.73 }]
  const center = densestCenter([...scattered, ...city], 12)
  assert.ok(haversineKm(center, sapporo) < 5, JSON.stringify(center))
  assert.equal(densestCenter([], 12), null)
})
