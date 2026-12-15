/**
 * 语音合成：把一段文字变成 mp3。
 *
 * 两个 provider，共用一套接口：
 * - elevenlabs：音色最好，免费档每月 1 万字符，超了要付费。默认。
 * - edge：微软 Edge 的在线朗读接口，免费、不限量，但非官方，随时可能失效。
 *
 * key 只留在服务端（data/settings.json），前端永远拿不到。
 */

export type TtsProvider = 'edge' | 'elevenlabs'

export interface TtsVoiceConfig {
  provider: TtsProvider
  /** edge 用音色名（zh-CN-YunxiNeural），elevenlabs 用 voiceId */
  voice: string
  /** elevenlabs 的模型，默认 eleven_multilingual_v2 */
  model?: string
}

/**
 * 角色是男性，默认用男声。
 * ElevenLabs 的 Brian（Deep, Resonant and Comforting）适合这种低声说话的调子。
 */
export const DEFAULT_VOICE: TtsVoiceConfig = {
  provider: 'elevenlabs',
  voice: 'nPczCjzI2devNBz1zQrb',
}

/** 设置页下拉里给的候选音色，都是 ElevenLabs 官方预置的男声 */
export const ELEVENLABS_VOICES: Array<{ id: string; label: string }> = [
  { id: 'nPczCjzI2devNBz1zQrb', label: 'Brian — 低沉、让人安心' },
  { id: 'cjVigY5qzO86Huf0OWal', label: 'Eric — 顺滑、可靠' },
  { id: 'bIHbv24MWmeRgasZH58o', label: 'Will — 松弛、乐观' },
  { id: 'iP95p4xoKVk53GoZ742B', label: 'Chris — 随和、接地气' },
  { id: 'JBFqnCBsd6RMkjVDRZzb', label: 'George — 温暖、讲故事' },
  { id: 'pNInz6obpgDQGcFmaJgB', label: 'Adam — 强势、坚定' },
  { id: 'onwK4e9ZLuTAKqWW03F9', label: 'Daniel — 稳重的播音腔' },
  { id: 'pqHfZKP75CvOlQylNhV4', label: 'Bill — 成熟、平和' },
]

export class TtsError extends Error {
  status: number
  constructor(message: string, status = 502) {
    super(message)
    this.status = status
  }
}

/** Edge 朗读接口的固定参数：24kHz / 48kbps 单声道 mp3，够聊天用，体积小 */
const EDGE_OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'

/** 单次合成的上限：超过就截断，避免模型抽风发一大段把额度烧光 */
const MAX_CHARS = 600

function clip(text: string): string {
  const t = text.trim()
  return t.length > MAX_CHARS ? t.slice(0, MAX_CHARS) : t
}

/**
 * Edge 的 WebSocket 协议：发一段 SSML，收一串二进制音频帧。
 * 不引第三方包，直接用 Node 内置 WebSocket（Node 22+ 全局可用）。
 */
async function synthesizeEdge(text: string, voice: string): Promise<Buffer> {
  const url =
    'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1' +
    `?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=${crypto.randomUUID().replace(/-/g, '')}`

  const ws = new WebSocket(url)
  const chunks: Buffer[] = []

  return new Promise<Buffer>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close()
      } catch {
        // 已经关了
      }
      reject(new TtsError('Edge TTS 超时', 504))
    }, 15_000)

    const done = (err?: Error) => {
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        // 已经关了
      }
      if (err) reject(err)
      else resolve(Buffer.concat(chunks))
    }

    ws.addEventListener('open', () => {
      const now = new Date().toUTCString()
      const config =
        `X-Timestamp:${now}\r\n` +
        'Content-Type:application/json; charset=utf-8\r\n' +
        'Path:speech.config\r\n\r\n' +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: EDGE_OUTPUT_FORMAT,
              },
            },
          },
        })
      ws.send(config)

      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
        `<voice name='${voice}'>${escapeXml(text)}</voice></speak>`
      ws.send(
        `X-RequestId:${crypto.randomUUID().replace(/-/g, '')}\r\n` +
          'Content-Type:application/ssml+xml\r\n' +
          `X-Timestamp:${now}Z\r\n` +
          'Path:ssml\r\n\r\n' +
          ssml,
      )
    })

    ws.addEventListener('message', (ev: MessageEvent) => {
      const data = ev.data
      if (typeof data === 'string') {
        // 文本帧是元数据；turn.end 表示合成结束
        if (data.includes('Path:turn.end')) done()
        return
      }
      // 二进制帧：前 2 字节是大端头长度，跳过头部才是音频
      const buf = Buffer.from(data as ArrayBuffer)
      if (buf.length < 2) return
      const headerLen = buf.readUInt16BE(0)
      const audio = buf.subarray(2 + headerLen)
      if (audio.length) chunks.push(audio)
    })

    ws.addEventListener('error', () => done(new TtsError('Edge TTS 连接失败')))
    ws.addEventListener('close', () => {
      // 正常关闭时 turn.end 已经 resolve 过；这里兜底防止挂死
      if (chunks.length) done()
      else done(new TtsError('Edge TTS 没有返回音频'))
    })
  })
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

async function synthesizeElevenLabs(
  text: string,
  voiceId: string,
  apiKey: string,
  model: string,
): Promise<Buffer> {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text,
      model_id: model,
      voice_settings: { stability: 0.5, similarity_boost: 0.75 },
    }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new TtsError(`ElevenLabs ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`, res.status)
  }
  return Buffer.from(await res.arrayBuffer())
}

export interface SynthesizeInput {
  text: string
  config: TtsVoiceConfig
  /** elevenlabs 才需要 */
  apiKey?: string
}

/** 合成一段语音，返回 mp3 字节。 */
export async function synthesize(input: SynthesizeInput): Promise<Buffer> {
  const text = clip(input.text)
  if (!text) throw new TtsError('没有要念的文字', 400)

  if (input.config.provider === 'elevenlabs') {
    if (!input.apiKey) throw new TtsError('ElevenLabs 还没配置 API key', 400)
    return synthesizeElevenLabs(
      text,
      input.config.voice || DEFAULT_VOICE.voice,
      input.apiKey,
      input.config.model || 'eleven_multilingual_v2',
    )
  }
  return synthesizeEdge(text, input.config.voice || 'zh-CN-YunxiNeural')
}
