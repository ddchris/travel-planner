import {
  PREFERENCES, PACES, SEASONS, HOTEL_TYPES, MAX_TRIP_DAYS,
  buildItinerary, validateRequest, dateRange, addDays, daysBetween, weatherLabel, isRainy, haversineKm, travelMode, bboxDiagonalKm, FOCUS_ABOVE_KM,
} from './planner.js'
import { listCountries, POPULAR_COUNTRIES, searchRegions, lookupCountry, focusRegion, fetchPois, fetchWeather, fetchRoute } from './api.js'

const STORAGE_KEY = 'travel-planner:last-plan:v1'
const DEFAULT_PREFS = ['landmark', 'culture', 'nature', 'religious']
const DAY_COLORS = ['#e4572e', '#2563eb', '#0f9d76', '#9333ea', '#d97706', '#db2777', '#0891b2', '#65a30d', '#7c3aed', '#dc2626', '#0d9488', '#ca8a04', '#4f46e5', '#be185d']
const WEEKDAYS = '日一二三四五六'
const STEPS = {
  weather: '查詢天氣（16 天內用預報，之後用去年同期）',
  pois: '查詢景點、餐廳與住宿',
  plan: '安排每日路線與用餐',
  routes: '繪製地圖路線',
}
const ERROR_TEXT = {
  busy: '景點資料伺服器（Overpass）目前很忙，已自動嘗試所有備用伺服器。請等 30 秒到 1 分鐘後再按一次「規劃行程」。',
  timeout: '查詢逾時，可能是伺服器忙碌或地區範圍太大。請稍後再試，或改選較小的城市。',
  network: '無法連線到資料來源，請確認網路連線後再試一次。',
  http: '資料來源回傳錯誤，請稍後再試。',
}
const CUISINES = {
  japanese: '日式', sushi: '壽司', ramen: '拉麵', udon: '烏龍麵', soba: '蕎麥麵', chinese: '中式', korean: '韓式', thai: '泰式',
  vietnamese: '越式', indian: '印度', italian: '義式', pizza: '披薩', french: '法式', spanish: '西班牙', burger: '漢堡',
  regional: '在地料理', local: '在地料理', seafood: '海鮮', steak_house: '牛排', barbecue: '燒肉', noodle: '麵食', curry: '咖哩',
  vegetarian: '素食', taiwanese: '台式', american: '美式', mexican: '墨西哥', tempura: '天婦羅', yakiniku: '燒肉', coffee_shop: '咖啡',
}

const $ = (id) => document.getElementById(id)
const els = {
  form: $('trip-form'), country: $('country'), region: $('region'), regionList: $('region-list'), regionHint: $('region-hint'),
  start: $('start'), end: $('end'), dateHint: $('date-hint'), adults: $('adults'), children: $('children'),
  prefs: $('prefs'), pace: $('pace'), errors: $('errors'), submit: $('submit'), progress: $('progress'), itinerary: $('itinerary'),
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const pad = (n) => String(n).padStart(2, '0')
const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const shortDate = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}（${WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()]}）`
const dayColor = (i) => DAY_COLORS[i % DAY_COLORS.length]

/** @type {{ req: any, itinerary: import('./planner.js').Itinerary, notes: string[], routes: Record<number, [number, number][]>, savedAt?: number } | null} */
let current = null
let selectedRegion = null
let planController = null
let activeDay = 'all'

// ---------- Map (no-op view when the Leaflet CDN is unreachable) ----------

function createMapView() {
  if (typeof L === 'undefined') {
    document.getElementById('map').innerHTML = '<p class="map-error">地圖元件載入失敗（無法連線到 unpkg.com），行程仍可正常使用。</p>'
    const noop = () => {}
    return { draw: noop, showDay: noop, focus: noop, fit: noop, setRoute: noop }
  }
  const map = L.map('map', { zoomControl: true }).setView([30, 125], 3)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> 貢獻者',
  }).addTo(map)
  let dayLayers = []
  let hotelLayer = null
  const markers = new Map()

  const icon = (text, color, cls = '') =>
    L.divIcon({ className: '', html: `<span class="pin ${cls}" style="--c:${color}">${esc(text)}</span>`, iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -14] })

  return {
    draw(plan, onMarkerClick) {
      dayLayers.forEach((l) => l.group.remove())
      hotelLayer?.remove()
      markers.clear()
      const { itinerary } = plan
      dayLayers = itinerary.days.map((day, d) => {
        const color = dayColor(d)
        const group = L.layerGroup()
        const pts = routePoints(day, itinerary.hotel)
        const routed = plan.routes[d]
        const line = L.polyline(routed ?? pts.map((p) => [p.lat, p.lon]), { color, weight: 4, opacity: 0.8, dashArray: routed ? null : '6 8' })
        group.addLayer(line)
        for (const e of dayEntries(day)) {
          const label = e.kind === 'stop' ? String(e.n) : e.kind === 'lunch' ? '午' : '晚'
          const marker = L.marker([e.poi.lat, e.poi.lon], { icon: icon(label, color, e.kind === 'stop' ? '' : 'meal'), title: e.poi.name })
            .bindPopup(`<strong>${esc(e.poi.name)}</strong><br>第 ${d + 1} 天 ${esc(e.time)} · ${esc(entryCaption(e))}<br>${placeLinks(e.poi, plan.req)}`)
            .on('click', () => onMarkerClick(entryKey(d, e)))
          markers.set(entryKey(d, e), { marker, day: d })
          group.addLayer(marker)
        }
        return { group, line, points: pts }
      })
      const h = itinerary.hotel
      hotelLayer = h
        ? L.marker([h.lat, h.lon], { icon: icon('宿', '#111827', 'hotel'), title: h.name, zIndexOffset: 500 })
            .bindPopup(`<strong>${esc(h.name)}</strong><br>${esc(HOTEL_TYPES[h.category]?.label ?? '住宿')}<br>${placeLinks(h, plan.req)}`)
            .addTo(map)
        : null
    },
    showDay(which) {
      const visible = dayLayers.filter((_, d) => which === 'all' || d === which)
      dayLayers.forEach((l) => (visible.includes(l) ? l.group.addTo(map) : l.group.remove()))
      const pts = visible.flatMap((l) => l.points.map((p) => [p.lat, p.lon]))
      if (pts.length) map.fitBounds(pts, { padding: [36, 36], maxZoom: 15 })
    },
    focus(key) {
      const hit = markers.get(key)
      if (!hit) return
      map.setView(hit.marker.getLatLng(), Math.max(map.getZoom(), 15), { animate: true })
      hit.marker.openPopup()
    },
    fit(place) {
      const b = place.bbox
      if (b) map.fitBounds([[b.south, b.west], [b.north, b.east]], { padding: [20, 20], maxZoom: 12 })
      else map.setView([place.center.lat, place.center.lon], 11)
    },
    setRoute(d, latlngs) {
      dayLayers[d]?.line.setLatLngs(latlngs).setStyle({ dashArray: null })
    },
  }
}

const mapView = createMapView()

// ---------- Itinerary helpers ----------

function dayEntries(day) {
  return [
    ...day.stops.map((s, i) => ({ kind: 'stop', time: s.arrive, n: i + 1, stop: s, poi: s.poi })),
    ...(day.lunch ? [{ kind: 'lunch', time: day.lunchAt, poi: day.lunch }] : []),
    ...(day.dinner ? [{ kind: 'dinner', time: day.dinnerAt, poi: day.dinner }] : []),
  ].sort((a, b) => a.time.localeCompare(b.time))
}

const routePoints = (day, hotel) => [...(hotel ? [hotel] : []), ...dayEntries(day).map((e) => e.poi)]
const entryKey = (d, e) => `${d}|${e.kind}|${e.poi.id}`
const cuisineLabel = (poi) => (poi.tags.cuisine ?? '').split(';').map((c) => CUISINES[c.trim()] ?? '').filter(Boolean)[0] ?? '餐廳'

function entryCaption(e) {
  if (e.kind === 'lunch') return `午餐 · ${cuisineLabel(e.poi)}`
  if (e.kind === 'dinner') return `晚餐 · ${cuisineLabel(e.poi)}`
  const pref = PREFERENCES[e.poi.category]
  return `${pref?.label ?? '景點'}${e.poi.indoor ? '・室內' : ''} · 停留到 ${e.stop.leave}`
}

function placeLinks(poi, req) {
  const query = encodeURIComponent(`${poi.tags.name ?? poi.name} ${req.region.name}`)
  return [
    `<a href="https://www.openstreetmap.org/${esc(poi.id)}" target="_blank" rel="noopener">OpenStreetMap</a>`,
    `<a href="https://www.google.com/maps/search/?api=1&query=${query}" target="_blank" rel="noopener">Google 地圖</a>`,
    /^https?:\/\//i.test(poi.tags.website ?? '') ? `<a href="${esc(poi.tags.website)}" target="_blank" rel="noopener nofollow">官網</a>` : '',
  ].filter(Boolean).join(' · ')
}

function weatherText(w) {
  if (!w) return ''
  const prob = w.precipProb != null ? ` · 降雨機率 ${w.precipProb}%` : ''
  return `${weatherLabel(w.code)} ${w.tMin}–${w.tMax}°C · 降水 ${w.precipMm} mm${prob}`
}

// ---------- Rendering ----------

function renderPlan(plan) {
  const { req, itinerary, notes } = plan
  const days = itinerary.days
  const seasons = [...new Set(days.map((d) => d.season))]
  const travelers = `成人 ${req.travelers.adults}${req.travelers.children ? ` · 兒童 ${req.travelers.children}` : ''}`
  const h = itinerary.hotel
  const stars = h && parseFloat(h.tags.stars) ? ` · ${parseFloat(h.tags.stars)} 星` : ''

  els.itinerary.innerHTML = `
    <div class="summary">
      <div class="summary-head">
        <div>
          <h2>${esc(req.region.name)} ${days.length} 天${days.length > 1 ? ` ${days.length - 1} 夜` : ''}</h2>
          <p class="meta">${esc(req.country.name)} · ${shortDate(req.start)} – ${shortDate(req.end)} · ${travelers} · 步調${PACES[req.pace].label}</p>
          <p class="meta">偏好：${req.prefs.map((p) => PREFERENCES[p].label).join('、')}</p>
        </div>
        <div class="actions">
          <button type="button" class="ghost" data-action="print">列印</button>
          <button type="button" class="ghost" data-action="clear">清除</button>
        </div>
      </div>
      ${notes.length ? `<ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      <div class="tips">
        ${seasons.map((s) => `<p><strong>${SEASONS[s].label}提醒</strong>${SEASONS[s].tips.map(esc).join('；')}</p>`).join('')}
      </div>
      <div class="hotel-card">
        <span class="pin hotel" style="--c:#111827">宿</span>
        ${h
          ? `<div><strong>${esc(h.name)}</strong><span class="muted"> · ${esc(HOTEL_TYPES[h.category]?.label ?? '住宿')}${stars}</span><div class="links">${placeLinks(h, req)}</div></div>`
          : '<div class="muted">附近查無住宿資料，每日行程以景點中心為起點，建議自行搜尋住宿。</div>'}
      </div>
    </div>
    <nav class="day-tabs" role="tablist" aria-label="選擇天數">
      <button type="button" role="tab" data-day="all">全部</button>
      ${days.map((d, i) => `<button type="button" role="tab" data-day="${i}" style="--c:${dayColor(i)}"><span class="dot"></span>第 ${i + 1} 天</button>`).join('')}
    </nav>
    ${days.map((day, d) => renderDay(day, d, plan)).join('')}
  `
  mapView.draw(plan, (key) => highlightEntry(key, true))
  showDay(activeDay === 'all' || activeDay < days.length ? activeDay : 'all')
}

function renderDay(day, d, plan) {
  const { hotel } = plan.itinerary
  const w = day.weather
  const rainy = isRainy(w)
  let prev = hotel
  const items = dayEntries(day).map((e) => {
    const from = prev
    prev = e.poi
    const key = entryKey(d, e)
    if (e.kind !== 'stop') {
      return `<li class="entry meal" data-key="${esc(key)}" tabindex="0">
        <time>${e.time}</time><span class="pin meal" style="--c:${dayColor(d)}">${e.kind === 'lunch' ? '午' : '晚'}</span>
        <div class="body"><div class="name">${esc(e.poi.name)}</div><div class="sub">${esc(entryCaption(e))}</div><div class="links">${placeLinks(e.poi, plan.req)}</div></div>
      </li>`
    }
    const km = from ? haversineKm(from, e.poi) : 0
    const move = from ? `${from === hotel ? '從住宿' : ''}${travelMode(km) === 'walk' ? '步行' : '搭車'}約 ${e.stop.travelMinutes} 分（${km.toFixed(1)} 公里）` : ''
    const original = e.poi.tags.name && e.poi.tags.name !== e.poi.name ? `<small>${esc(e.poi.tags.name)}</small>` : ''
    return `<li class="entry" data-key="${esc(key)}" tabindex="0">
      <time>${e.time}</time><span class="pin" style="--c:${dayColor(d)}">${e.n}</span>
      <div class="body">
        <div class="name">${esc(e.poi.name)} ${original}</div>
        <div class="sub">${esc(entryCaption(e))}${move ? ` · ${esc(move)}` : ''}</div>
        <div class="links">${placeLinks(e.poi, plan.req)}</div>
      </div>
    </li>`
  })
  const empty = day.stops.length ? '' : '<p class="muted day-empty">這天附近的景點資料不足，建議安排自由活動，或增加偏好類型後重新規劃。</p>'
  return `<article class="day" data-day="${d}" style="--c:${dayColor(d)}">
    <header>
      <h3><span class="day-no">${d + 1}</span>第 ${d + 1} 天 · ${shortDate(day.date)}</h3>
      <div class="day-meta">
        ${w ? `<span class="chip-info ${rainy ? 'rain' : ''}">${esc(weatherText(w))}<small>${w.source === 'forecast' ? '預報' : '去年同期參考'}</small></span>` : '<span class="chip-info muted">無天氣資料</span>'}
        <span class="chip-info">${SEASONS[day.season].label}</span>
        <span class="chip-info">移動約 ${day.totalKm} 公里</span>
      </div>
      ${rainy ? '<p class="rain-note">這天可能下雨，已優先安排室內景點。</p>' : ''}
    </header>
    ${empty}
    <ol class="timeline">${items.join('')}</ol>
  </article>`
}

function showDay(which) {
  activeDay = which
  els.itinerary.querySelectorAll('.day-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.day === String(which))))
  els.itinerary.querySelectorAll('article.day').forEach((a) => (a.hidden = which !== 'all' && a.dataset.day !== String(which)))
  mapView.showDay(which)
}

function highlightEntry(key, scroll) {
  els.itinerary.querySelectorAll('.entry.active').forEach((x) => x.classList.remove('active'))
  const li = [...els.itinerary.querySelectorAll('.entry')].find((x) => x.dataset.key === key)
  if (!li) return
  li.classList.add('active')
  if (scroll) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

els.itinerary.addEventListener('click', (ev) => {
  const t = /** @type {HTMLElement} */ (ev.target)
  if (t.closest('a')) return
  const tab = t.closest('.day-tabs button')
  if (tab) return showDay(tab.dataset.day === 'all' ? 'all' : Number(tab.dataset.day))
  const action = t.closest('[data-action]')?.dataset.action
  if (action === 'print') return window.print()
  if (action === 'clear') return clearPlan()
  const entry = t.closest('.entry')
  if (entry) focusEntry(entry.dataset.key)
})
els.itinerary.addEventListener('keydown', (ev) => {
  const entry = ev.target.closest?.('.entry')
  if (entry && (ev.key === 'Enter' || ev.key === ' ')) {
    ev.preventDefault()
    focusEntry(entry.dataset.key)
  }
})

function focusEntry(key) {
  const day = Number(key.split('|')[0])
  if (activeDay !== 'all' && activeDay !== day) showDay(day)
  highlightEntry(key, false)
  mapView.focus(key)
}

// ---------- Persistence ----------

function savePlan(plan) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...plan, savedAt: Date.now() }))
  } catch {
    // Storage full or disabled: the plan still works for this visit.
  }
}

function loadPlan() {
  try {
    const plan = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    return plan?.itinerary?.days && plan.req?.region ? plan : null
  } catch {
    return null
  }
}

function clearPlan() {
  localStorage.removeItem(STORAGE_KEY)
  current = null
  activeDay = 'all'
  els.itinerary.innerHTML = '<div class="empty-state"><h2>已清除</h2><p>重新設定條件後按「規劃行程」。</p></div>'
  mapView.draw({ itinerary: { hotel: null, days: [] }, routes: {}, req: null }, () => {})
}

// ---------- Form ----------

function initForm() {
  const countries = listCountries()
  const byCode = new Map(countries.map((c) => [c.code, c]))
  const option = (c) => `<option value="${c.code}">${esc(c.name)}</option>`
  els.country.innerHTML = `<optgroup label="熱門目的地">${POPULAR_COUNTRIES.map((c) => option(byCode.get(c))).join('')}</optgroup>
    <optgroup label="所有國家／地區">${countries.map(option).join('')}</optgroup>`
  els.country.value = 'JP'
  els.prefs.innerHTML = Object.entries(PREFERENCES).map(([id, p]) =>
    `<label class="chip"><input type="checkbox" name="pref" value="${id}"${DEFAULT_PREFS.includes(id) ? ' checked' : ''}><span>${p.label}</span></label>`).join('')
  els.pace.innerHTML = Object.entries(PACES).map(([id, p]) =>
    `<label class="seg"><input type="radio" name="pace" value="${id}"${id === 'normal' ? ' checked' : ''}><span>${p.label}<small>每天 ${p.min}–${p.max} 個景點</small></span></label>`).join('')
  const today = todayIso()
  els.start.min = today
  els.start.value = addDays(today, 14)
  els.end.value = addDays(els.start.value, 2)
  syncDates()
}

function syncDates() {
  els.end.min = els.start.value
  const n = els.start.value && els.end.value ? daysBetween(els.start.value, els.end.value) + 1 : 0
  els.dateHint.className = n > MAX_TRIP_DAYS || n < 1 ? 'hint warn' : 'hint'
  els.dateHint.textContent = n < 1 ? '回程日期需在出發日期之後' : n > MAX_TRIP_DAYS ? `共 ${n} 天，最多 ${MAX_TRIP_DAYS} 天` : `共 ${n} 天${n > 1 ? ` ${n - 1} 夜` : ''}`
}

let tripLength = 3
els.start.addEventListener('change', () => {
  if (els.start.value) els.end.value = addDays(els.start.value, Math.min(tripLength, MAX_TRIP_DAYS) - 1)
  syncDates()
})
els.end.addEventListener('change', () => {
  if (els.start.value && els.end.value) tripLength = Math.max(1, daysBetween(els.start.value, els.end.value) + 1)
  syncDates()
})

function readForm() {
  const code = els.country.value
  return {
    country: { code, name: els.country.selectedOptions[0]?.textContent ?? code },
    region: selectedRegion,
    start: els.start.value,
    end: els.end.value,
    travelers: { adults: Number(els.adults.value), children: Number(els.children.value || 0) },
    prefs: [...els.prefs.querySelectorAll('input:checked')].map((i) => i.value),
    pace: els.pace.querySelector('input:checked')?.value ?? 'normal',
  }
}

function fillForm(req) {
  els.country.value = req.country.code
  els.region.value = req.region.name
  selectedRegion = req.region
  els.regionHint.textContent = `已選擇：${req.region.label ?? req.region.name}`
  if (req.start >= todayIso()) {
    els.start.value = req.start
    els.end.value = req.end
    tripLength = daysBetween(req.start, req.end) + 1
  }
  els.adults.value = req.travelers.adults
  els.children.value = req.travelers.children
  els.prefs.querySelectorAll('input').forEach((i) => (i.checked = req.prefs.includes(i.value)))
  els.pace.querySelectorAll('input').forEach((i) => (i.checked = i.value === req.pace))
  syncDates()
}

function showErrors(list) {
  els.errors.hidden = !list.length
  els.errors.innerHTML = list.map((e) => `<li>${esc(e)}</li>`).join('')
}

// ---------- Region autocomplete ----------

let suggestions = []
let activeSuggestion = -1
let searchTimer
let searchController = null

function setRegionHint(text, warn = false) {
  els.regionHint.textContent = text
  els.regionHint.className = warn ? 'hint warn' : 'hint'
}

function renderSuggestions() {
  els.regionList.innerHTML = suggestions.map((r, i) =>
    `<li role="option" id="region-opt-${i}" data-i="${i}" aria-selected="${i === activeSuggestion}"><span>${esc(r.label)}</span><small>${esc(r.type)}</small></li>`).join('')
  const open = suggestions.length > 0
  els.regionList.hidden = !open
  els.region.setAttribute('aria-expanded', String(open))
  els.region.setAttribute('aria-activedescendant', activeSuggestion >= 0 ? `region-opt-${activeSuggestion}` : '')
}

function closeSuggestions() {
  suggestions = []
  activeSuggestion = -1
  renderSuggestions()
}

function chooseRegion(r) {
  selectedRegion = { name: r.name, label: r.label, bbox: r.bbox, center: r.center }
  els.region.value = r.name
  closeSuggestions()
  setRegionHint(`已選擇：${r.label}`)
  mapView.fit(r)
}

async function runRegionSearch(query) {
  searchController?.abort()
  searchController = new AbortController()
  const { signal } = searchController
  try {
    const found = await searchRegions(query, els.country.value, signal)
    if (signal.aborted || els.region.value.trim() !== query) return []
    suggestions = found
    activeSuggestion = -1
    renderSuggestions()
    setRegionHint(found.length ? '請從清單中選擇目的地' : '找不到符合的地區，試試其他寫法（例如加上「市」或改用英文）', !found.length)
    return found
  } catch {
    if (!signal.aborted) setRegionHint('地區搜尋暫時無法使用，請稍後再試', true)
    return []
  }
}

els.region.addEventListener('input', () => {
  selectedRegion = null
  clearTimeout(searchTimer)
  searchController?.abort()
  const q = els.region.value.trim()
  if (!q) {
    closeSuggestions()
    setRegionHint('輸入後稍候 1 秒會出現建議清單')
    return
  }
  setRegionHint('搜尋中…')
  searchTimer = setTimeout(() => runRegionSearch(q), 1000)
})

els.region.addEventListener('keydown', (ev) => {
  if (els.regionList.hidden) return
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault()
    activeSuggestion = (activeSuggestion + (ev.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length
    renderSuggestions()
  } else if (ev.key === 'Enter') {
    ev.preventDefault()
    chooseRegion(suggestions[Math.max(0, activeSuggestion)])
  } else if (ev.key === 'Escape') {
    closeSuggestions()
  }
})

els.regionList.addEventListener('mousedown', (ev) => {
  const li = /** @type {HTMLElement} */ (ev.target).closest('li[data-i]')
  if (!li) return
  ev.preventDefault()
  chooseRegion(suggestions[Number(li.dataset.i)])
})
els.region.addEventListener('blur', () => setTimeout(closeSuggestions, 100))

let countryController = null
els.country.addEventListener('change', () => {
  selectedRegion = null
  els.region.value = ''
  closeSuggestions()
  setRegionHint('輸入後稍候 1 秒會出現建議清單')
  els.region.focus()
  countryController?.abort()
  countryController = new AbortController()
  lookupCountry(els.country.value, countryController.signal).then((c) => c && mapView.fit(c), () => {})
})

// ---------- Planning ----------

const progress = {
  start(keys) {
    els.progress.hidden = false
    els.progress.innerHTML = keys.map((k) => `<li data-step="${k}" class="pending"><span class="state" aria-hidden="true"></span><span class="text">${STEPS[k]}<small></small></span></li>`).join('')
  },
  set(key, state, detail = '') {
    const li = els.progress.querySelector(`[data-step="${key}"]`)
    if (!li) return
    li.className = state
    li.querySelector('small').textContent = detail
  },
}

async function resolveRegion(req) {
  if (req.region || !els.region.value.trim()) return req
  const [first] = await runRegionSearch(els.region.value.trim())
  if (first) chooseRegion(first)
  return { ...req, region: selectedRegion }
}

async function plan(ev) {
  ev.preventDefault()
  planController?.abort()
  planController = new AbortController()
  const { signal } = planController
  showErrors([])
  const form = await resolveRegion(readForm())
  const errors = validateRequest(form, todayIso())
  if (errors.length) return showErrors(errors)

  els.submit.disabled = true
  els.submit.textContent = '規劃中…'
  progress.start(['weather', 'pois', 'plan', 'routes'])
  const dates = dateRange(form.start, form.end)
  let step = 'pois'
  let waited = 0
  const ticker = setInterval(() => {
    waited++
    const why = waited < 15 ? '' : waited < 45 ? '，公共伺服器較忙，已同時詢問備用伺服器…' : '，伺服器仍忙碌，會自動重試一次…'
    if (waited >= 3) progress.set('pois', 'active', `已等待 ${waited} 秒${why}`)
  }, 1000)

  try {
    const notes = []
    progress.set('weather', 'active')
    progress.set('pois', 'active', form.region.bbox && bboxDiagonalKm(form.region.bbox) > FOCUS_ABOVE_KM ? '範圍較大，先找出景點最集中的區域…' : '')
    const region = await focusRegion(form.region, signal)
    if (region !== form.region) notes.push(`「${form.region.name}」範圍很大，行程集中在景點最密集的區域；想去其他地方，可直接選擇該城市。`)
    const req = { ...form, region }
    const weatherJob = fetchWeather(req.region.center, dates, todayIso(), signal).then(
      (w) => {
        const forecast = Object.values(w).some((x) => x.source === 'forecast')
        progress.set('weather', 'done', forecast ? '已取得天氣預報' : '出發日超過 16 天，使用去年同期天氣作為參考')
        return w
      },
      (e) => {
        if (signal.aborted) throw e
        progress.set('weather', 'warn', '暫時無法取得天氣，行程未考慮天氣因素')
        return {}
      },
    )
    const poiJob = fetchPois(req, { signal, onWiden: (km) => notes.push(`此地區的景點資料較少，已擴大搜尋到半徑約 ${km} 公里。`) })
    const [weather, { pois }] = await Promise.all([weatherJob, poiJob])
    clearInterval(ticker)
    const count = (kind) => pois.filter((p) => p.kind === kind).length
    progress.set('pois', 'done', `景點 ${count('attraction')} · 餐廳 ${count('restaurant')} · 住宿 ${count('hotel')}`)

    step = 'plan'
    progress.set('plan', 'active')
    const itinerary = buildItinerary(req, pois, weather)
    const thin = itinerary.days.filter((d) => d.stops.length < PACES[req.pace].min).length
    if (thin) notes.push(`有 ${thin} 天的景點少於「${PACES[req.pace].label}」步調的建議數量，可增加偏好類型或改選較大的城市。`)
    if (!count('restaurant')) notes.push('附近查無餐廳資料，用餐請自行安排。')
    if (req.travelers.children && req.prefs.includes('nightlife')) notes.push('同行有兒童，已略過夜生活行程。')
    progress.set('plan', 'done', `${itinerary.days.length} 天、${itinerary.days.reduce((s, d) => s + d.stops.length, 0)} 個景點`)

    current = { req, itinerary, notes, routes: {} }
    activeDay = 'all'
    renderPlan(current)
    savePlan(current)

    step = 'routes'
    progress.set('routes', 'active')
    let routed = 0
    for (const [d, day] of itinerary.days.entries()) {
      const pts = routePoints(day, itinerary.hotel)
      const longest = Math.max(0, ...pts.slice(1).map((p, i) => haversineKm(pts[i], p)))
      const line = await fetchRoute(pts, travelMode(longest), signal)
      if (!line || current?.itinerary !== itinerary) continue
      current.routes[d] = line
      mapView.setRoute(d, line)
      routed++
    }
    if (current?.itinerary === itinerary) savePlan(current)
    progress.set('routes', routed === itinerary.days.length ? 'done' : 'warn', routed === itinerary.days.length ? '' : '部分路線改以直線（虛線）表示')
  } catch (e) {
    if (signal.aborted) return
    progress.set(step, 'error', ERROR_TEXT[e?.kind] ?? '發生未預期的錯誤，請重新整理頁面後再試。')
    console.warn(e)
  } finally {
    clearInterval(ticker)
    if (!signal.aborted) {
      els.submit.disabled = false
      els.submit.textContent = '重新規劃'
    }
  }
}

els.form.addEventListener('submit', plan)

// ---------- Boot ----------

initForm()
const saved = loadPlan()
if (saved) {
  fillForm(saved.req)
  const when = new Date(saved.savedAt ?? Date.now())
  const stale = saved.req.end < todayIso() ? ' 這份行程的日期已經過了，可調整日期後重新規劃。' : ''
  current = { ...saved, notes: [`已載入上次的規劃（${when.getMonth() + 1}/${when.getDate()} ${pad(when.getHours())}:${pad(when.getMinutes())}）。${stale}`, ...saved.notes.filter((n) => !n.startsWith('已載入上次'))] }
  renderPlan(current)
}
