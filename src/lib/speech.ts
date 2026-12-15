import { synthesizeSpeech } from './api'

/**
 * 语音播放队列。
 *
 * 一条回复会被切成几句，逐句合成、按顺序播，第一句合成完就开始出声，
 * 不用等整段。新消息进来时清空队列（打断），和真人对话一样。
 */
let queue: string[] = []
let playing = false
let current: HTMLAudioElement | null = null
let generation = 0

function splitSentences(text: string): string[] {
  const parts = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[。！？!?…~～])/)
    .map((s) => s.trim())
    .filter(Boolean)
  // 太短的碎片并到前一句，避免一句「嗯。」单独合成一次
  const merged: string[] = []
  for (const p of parts) {
    if (merged.length && (p.length < 4 || merged[merged.length - 1].length < 4)) {
      merged[merged.length - 1] += p
    } else {
      merged.push(p)
    }
  }
  return merged.length ? merged : [text.trim()].filter(Boolean)
}

async function pump(gen: number) {
  if (playing) return
  playing = true
  while (queue.length && gen === generation) {
    const text = queue.shift()!
    let url: string
    try {
      url = await synthesizeSpeech(text)
    } catch {
      // 合成失败就跳过这句，别让整条回复卡死
      continue
    }
    if (gen !== generation) {
      URL.revokeObjectURL(url)
      break
    }
    await new Promise<void>((resolve) => {
      const audio = new Audio(url)
      current = audio
      const finish = () => {
        URL.revokeObjectURL(url)
        if (current === audio) current = null
        resolve()
      }
      audio.onended = finish
      audio.onerror = finish
      audio.play().catch(finish)
    })
  }
  playing = false
}

/** 把一段文字排进播放队列。enabled 为 false 时什么都不做。 */
export function speak(text: string, enabled: boolean) {
  if (!enabled || typeof window === 'undefined') return
  const clean = text.trim()
  if (!clean) return
  queue.push(...splitSentences(clean))
  void pump(generation)
}

export function stopSpeaking() {
  generation += 1
  queue = []
  if (current) {
    current.pause()
    current = null
  }
  playing = false
}

type SpeechRecognitionLike = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
}

export function createRecognizer(
  onText: (text: string) => void,
  onEnd: () => void,
): SpeechRecognitionLike | null {
  const Ctor =
    (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike })
      .SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike })
      .webkitSpeechRecognition
  if (!Ctor) return null

  const rec = new Ctor()
  rec.lang = 'zh-CN'
  rec.interimResults = false
  rec.continuous = false
  rec.onresult = (e) => {
    const text = Array.from(e.results)
      .map((r) => r[0].transcript)
      .join('')
    onText(text)
  }
  rec.onerror = onEnd
  rec.onend = onEnd
  return rec
}