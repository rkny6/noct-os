import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writePrivate } from './persist.ts'

/**
 * 天气：Open-Meteo，免费、不用 key、不用注册。
 *
 * 只做「拿到真实天气」这一层，不参与留言生成。城市由设置页填，
 * 服务端负责把城市名解析成经纬度并缓存，避免每次请求都打一次 geocoding。
 */

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'

/** 天气缓存时长：半小时。天气变化没那么快，也没必要每次开首页都打一次外网 */
const CACHE_MS = 30 * 60_000
/** 城市解析结果基本不变，缓存久一点 */
const GEO_CACHE_MS = 30 * 86_400_000
const TIMEOUT_MS = 8_000

export interface WeatherPlace {
  name: string
  latitude: number
  longitude: number
  /** IANA 时区，例如 Asia/Shanghai */
  timezone: string
  /** 省 / 国家，用于同名城市消歧 */
  admin1?: string
  country?: string
}

export interface WeatherNow {
  /** 解析出来的地点 */
  place: WeatherPlace
  /** 摄氏温度 */
  temperature: number
  /** 体感温度 */
  apparent: number
  /** WMO 天气代码 */
  code: number
  /** 中文描述，例如「多云」 */
  text: string
  /** 今日最高 / 最低 */
  high: number
  low: number
  /** 今日最大降水概率（0-100），拿不到时为 null */
  precipitationChance: number | null
  /** 观测时间（ISO 字符串，按地点时区） */
  observedAt: string
  /** 取到这份数据的时刻 */
  fetchedAt: number
}

export class WeatherError extends Error {
  status: number
  constructor(message: string, status = 502) {
    super(message)
    this.name = 'WeatherError'
    this.status = status
  }
}

/** WMO 天气代码 → 中文。Open-Meteo 用的是这套编码。 */
const WMO: Record<number, string> = {
  0: '晴',
  1: '大致晴朗',
  2: '多云',
  3: '阴',
  45: '有雾',
  48: '雾凇',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  56: '冻毛毛雨',
  57: '强冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '阵雨',
  81: '强阵雨',
  82: '暴雨',
  85: '阵雪',
  86: '强阵雪',
  95: '雷阵雨',
  96: '雷阵雨伴冰雹',
  99: '强雷阵雨伴冰雹',
}

export function weatherText(code: number): string {
  return WMO[code] ?? '天气不明'
}

async function fetchJson(url: string): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new WeatherError(`天气服务返回 ${res.status}${detail ? `：${detail.slice(0, 120)}` : ''}`)
    }
    return await res.json()
  } catch (e) {
    if (e instanceof WeatherError) throw e
    if (e instanceof Error && e.name === 'AbortError') throw new WeatherError('天气服务超时')
    throw new WeatherError(`天气服务连不上：${e instanceof Error ? e.message : '未知错误'}`)
  } finally {
    clearTimeout(timer)
  }
}

interface GeoCacheEntry {
  place: WeatherPlace
  at: number
}

const GEO_FILE = resolve(process.cwd(), 'data', 'weather-geo.json')

let geoCache: Record<string, GeoCacheEntry> | null = null

function loadGeoCache(): Record<string, GeoCacheEntry> {
  if (geoCache) return geoCache
  try {
    if (existsSync(GEO_FILE)) {
      const raw = JSON.parse(readFileSync(GEO_FILE, 'utf8')) as Record<string, GeoCacheEntry>
      geoCache = raw && typeof raw === 'object' ? raw : {}
    } else {
      geoCache = {}
    }
  } catch {
    geoCache = {}
  }
  return geoCache
}

function saveGeoCache() {
  try {
    writePrivate(GEO_FILE, JSON.stringify(loadGeoCache(), null, 2))
  } catch {
    // 缓存写不进去不影响本次结果
  }
}

/** 城市名 → 经纬度。中文名直接可用（Open-Meteo 的 geocoding 支持）。 */
export async function resolvePlace(city: string, now = Date.now()): Promise<WeatherPlace> {
  const key = city.trim().toLowerCase()
  if (!key) throw new WeatherError('没有填城市', 400)
  const cache = loadGeoCache()
  const hit = cache[key]
  if (hit && now - hit.at < GEO_CACHE_MS) return hit.place

  const url = `${GEOCODE_URL}?name=${encodeURIComponent(city.trim())}&count=1&language=zh&format=json`
  const data = (await fetchJson(url)) as {
    results?: Array<{
      name?: string
      latitude?: number
      longitude?: number
      timezone?: string
      admin1?: string
      country?: string
    }>
  }
  const first = data.results?.[0]
  if (!first || typeof first.latitude !== 'number' || typeof first.longitude !== 'number') {
    throw new WeatherError(`找不到城市「${city.trim()}」`, 404)
  }
  const place: WeatherPlace = {
    name: first.name ?? city.trim(),
    latitude: first.latitude,
    longitude: first.longitude,
    timezone: first.timezone ?? 'auto',
    admin1: first.admin1,
    country: first.country,
  }
  cache[key] = { place, at: now }
  saveGeoCache()
  return place
}

interface ForecastResponse {
  current?: {
    time?: string
    temperature_2m?: number
    apparent_temperature?: number
    weather_code?: number
  }
  daily?: {
    temperature_2m_max?: number[]
    temperature_2m_min?: number[]
    precipitation_probability_max?: Array<number | null>
  }
}

/** 拉一次实时天气。失败抛 WeatherError，调用方决定怎么兜底。 */
export async function fetchWeather(place: WeatherPlace, now = Date.now()): Promise<WeatherNow> {
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,apparent_temperature,weather_code',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: place.timezone || 'auto',
    forecast_days: '1',
  })
  const data = (await fetchJson(`${FORECAST_URL}?${params.toString()}`)) as ForecastResponse
  const cur = data.current
  if (!cur || typeof cur.temperature_2m !== 'number') {
    throw new WeatherError('天气服务没有返回当前温度')
  }
  const code = typeof cur.weather_code === 'number' ? cur.weather_code : -1
  const high = data.daily?.temperature_2m_max?.[0]
  const low = data.daily?.temperature_2m_min?.[0]
  const precip = data.daily?.precipitation_probability_max?.[0]
  return {
    place,
    temperature: cur.temperature_2m,
    apparent: typeof cur.apparent_temperature === 'number' ? cur.apparent_temperature : cur.temperature_2m,
    code,
    text: weatherText(code),
    high: typeof high === 'number' ? high : cur.temperature_2m,
    low: typeof low === 'number' ? low : cur.temperature_2m,
    precipitationChance: typeof precip === 'number' ? precip : null,
    observedAt: cur.time ?? new Date(now).toISOString(),
    fetchedAt: now,
  }
}

interface CacheEntry {
  city: string
  weather: WeatherNow
  at: number
}

let cache: CacheEntry | null = null

/**
 * 按城市取天气，带 30 分钟缓存。
 * 城市为空 → 返回 null（天气功能没开），不抛错。
 */
export async function getWeather(city: string, now = Date.now()): Promise<WeatherNow | null> {
  const name = city.trim()
  if (!name) return null
  if (cache && cache.city === name && now - cache.at < CACHE_MS) return cache.weather
  const place = await resolvePlace(name, now)
  const weather = await fetchWeather(place, now)
  cache = { city: name, weather, at: now }
  return weather
}

/** 测试用：清掉内存缓存 */
export function resetWeatherCache() {
  cache = null
  geoCache = null
}
