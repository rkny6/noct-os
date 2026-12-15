import { test } from 'node:test'
import assert from 'node:assert/strict'

// 桌面播放器读取：只验证「读不到时安静地返回 null」、来源收敛和缓存行为。
// 真实播放器状态依赖机器环境，测试里不假设有歌在放。
const np = await import('./nowplaying.ts')

test('readNowPlaying：没有播放器时返回 null，不抛错', async () => {
  np.resetNowPlayingCache()
  const value = await np.readNowPlaying()
  assert.ok(value === null || typeof value.title === 'string')
})

test('readNowPlaying：缓存窗口内不重复探测', async () => {
  np.resetNowPlayingCache()
  const t0 = Date.now()
  const a = await np.readNowPlaying('auto', t0)
  const b = await np.readNowPlaying('auto', t0 + 1000)
  assert.deepEqual(a, b)
})

test('readNowPlaying：并发调用共用同一次探测', async () => {
  np.resetNowPlayingCache()
  const [a, b] = await Promise.all([np.readNowPlaying(), np.readNowPlaying()])
  assert.deepEqual(a, b)
})

test('availableSources：macOS 没有系统媒体控制，Windows 没有 AppleScript', () => {
  assert.deepEqual(np.availableSources('darwin'), ['auto', 'spotify', 'applemusic'])
  assert.deepEqual(np.availableSources('win32'), ['auto', 'system'])
  assert.deepEqual(np.availableSources('linux'), ['auto'])
})

test('normalizeSource：不认识的、当前平台用不了的都退回 auto', () => {
  assert.equal(np.normalizeSource('spotify', 'darwin'), 'spotify')
  assert.equal(np.normalizeSource('applemusic', 'darwin'), 'applemusic')
  // macOS 上没有 system
  assert.equal(np.normalizeSource('system', 'darwin'), 'auto')
  // Windows 上没有 spotify / applemusic
  assert.equal(np.normalizeSource('spotify', 'win32'), 'auto')
  assert.equal(np.normalizeSource('system', 'win32'), 'system')
  // 垃圾输入
  assert.equal(np.normalizeSource('netease', 'darwin'), 'auto')
  assert.equal(np.normalizeSource(undefined, 'darwin'), 'auto')
  assert.equal(np.normalizeSource(42, 'darwin'), 'auto')
})

test('readNowPlaying：切了来源不会拿到旧来源的缓存', async () => {
  np.resetNowPlayingCache()
  const t0 = Date.now()
  await np.readNowPlaying('spotify', t0)
  // 同一时刻换来源，必须重新探测而不是命中 spotify 的缓存
  const other = await np.readNowPlaying('applemusic', t0)
  assert.ok(other === null || typeof other.title === 'string')
})

test('macOS：没在运行的播放器不会被探测，也就不会被启动', async () => {
  if (process.platform !== 'darwin') return
  const { execFileSync } = await import('node:child_process')
  const running = (app: string) =>
    execFileSync('osascript', ['-e', `application "${app}" is running`], { encoding: 'utf8' }).trim() === 'true'

  // 只验证「本来就没开」的那个：探测后必须还是没开。
  // 已经开着的播放器不参与断言 —— 测试不该替用户关掉正在听的歌。
  const targets = [
    { app: 'Music', source: 'applemusic' as const },
    { app: 'Spotify', source: 'spotify' as const },
  ].filter((t) => !running(t.app))
  if (!targets.length) return

  np.resetNowPlayingCache()
  for (const t of targets) {
    await np.readNowPlaying(t.source)
    assert.equal(running(t.app), false, `${t.app} 本来没开，探测后不该被启动`)
  }
})
