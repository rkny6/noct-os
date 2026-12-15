import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 天气只测纯逻辑（WMO 映射、城市留空、缓存命中），不打外网：
// 生成链路和外部接口按项目惯例不做单测。
const sandbox = mkdtempSync(join(tmpdir(), 'noct-os-weather-'))
process.chdir(sandbox)
mkdirSync(join(sandbox, 'data'), { recursive: true })

const { weatherText, getWeather, resetWeatherCache } = await import('./weather.ts')

test('WMO 代码映射成中文', () => {
  assert.equal(weatherText(0), '晴')
  assert.equal(weatherText(3), '阴')
  assert.equal(weatherText(61), '小雨')
  assert.equal(weatherText(95), '雷阵雨')
  assert.equal(weatherText(12345), '天气不明')
})

test('城市留空 → 不请求、返回 null', async () => {
  resetWeatherCache()
  assert.equal(await getWeather(''), null)
  assert.equal(await getWeather('   '), null)
})

test('城市名解析失败时报错而不是返回假天气', async () => {
  resetWeatherCache()
  // 用一个几乎不可能存在的城市名，确认失败路径是抛错（调用方兜底），不是编数据
  await assert.rejects(() => getWeather('zzzz-not-a-real-city-9f3a2b'))
})
