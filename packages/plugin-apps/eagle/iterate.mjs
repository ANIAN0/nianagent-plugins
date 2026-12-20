const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))

function adjustment(previous, intent) {
  const { metrics: m, cameraMetrics: c } = previous
  const target = {
    portrait: clamp(c.center + 14, 96, 155),
    highlights: clamp(c.center - 22, 105, 180),
    night: clamp(c.center + 15, 34, 95),
  }[intent]
  const highlightPenalty = clamp((m.nearWhite - c.nearWhite) / 15, 0, 0.4)
  const delta = clamp((target - m.center) / 60 - highlightPenalty, -0.65, 0.65)
  return { target, delta: +delta.toFixed(2), from: previous.profile }
}

function rank(metrics, camera, intent) {
  const { target } = adjustment({ metrics, cameraMetrics: camera }, intent)
  const penalties = {
    tone: Math.abs(metrics.center - target) / 3,
    highlights:
      Math.max(0, metrics.nearWhite - (intent === "highlights" ? 1 : 3)) * 0.9,
    shadows:
      Math.max(0, metrics.nearBlack - (intent === "night" ? 55 : 12)) * 0.45,
    contrast: Math.max(0, 0.8 * camera.contrast - metrics.contrast) * 0.6,
  }
  return Math.round(100 - Object.values(penalties).reduce((a, b) => a + b, 0))
}

export async function iterate(input, render) {
  const intent = input.intent ?? "portrait"
  if (!["portrait", "highlights", "night"].includes(intent))
    throw new Error("未知拍摄意图")
  const versions = []
  const images = []
  let ev = input.ev
  let feedback
  let first
  for (const profile of ["sony", "soft", "sigmoid"]) {
    const { result, image } = await render({ ...input, profile, ev })
    if (!first) {
      first = result
      versions.push({ profile: "camera", metrics: result.cameraMetrics })
      images.push({
        type: "image",
        mimeType: "image/jpeg",
        data: result.camera,
      })
    }
    if (result.jpgId !== first.jpgId || result.name !== first.name)
      throw new Error("配对已变化，停止比较")
    delete result.camera
    versions.push({ ...result, feedback })
    images.push(image)
    feedback = adjustment(result, intent)
    ev = +clamp(ev + feedback.delta, -2, 5).toFixed(2)
  }
  for (const version of versions)
    version.technicalScore = rank(version.metrics, first.cameraMetrics, intent)
  const suggested = versions.reduce((a, b) =>
    a.technicalScore >= b.technicalScore ? a : b
  ).profile
  return {
    result: {
      name: first.name,
      id: first.id,
      jpgId: first.jpgId,
      intent,
      suggested,
      versions,
      review:
        "按 camera、sony、soft、sigmoid 的图序逐一比较。技术建议只衡量亮度、亮暗极值和反差。以主体、肤色、纹理、噪点及现场氛围复核，可保留直出。调用 eagle_evaluate 记录四版视觉评分和理由。",
    },
    images,
  }
}

// Visual grades come from a reviewer who sees all four images. The camera is eligible
// on equal terms and wins an exact tie, avoiding an unnecessary replacement.
export const profiles = ["camera", "sony", "soft", "sigmoid"]
export const criteria = ["subject", "color", "detail", "mood"]
const weights = {
  portrait: [35, 30, 15, 20],
  highlights: [25, 20, 40, 15],
  night: [25, 15, 20, 40],
}

export function evaluate({ id, intent, reviews }) {
  if (!Object.hasOwn(weights, intent) || !id)
    throw new Error("请指定 RAW ID 和拍摄意图")
  const ranking = profiles
    .map((profile) => {
      const review = reviews?.[profile]
      if (!review?.reason?.trim())
        throw new Error("请补充 " + profile + " 的画面理由")
      const score = criteria.reduce((sum, key, index) => {
        const grade = review[key]
        if (!Number.isInteger(grade) || grade < 1 || grade > 5)
          throw new Error(key + " 请评 1–5 分")
        return sum + grade * weights[intent][index]
      }, 0)
      return { profile, ...review, score: score / 100 }
    })
    .sort((a, b) => b.score - a.score)
  return {
    id,
    intent,
    weights: Object.fromEntries(
      criteria.map((k, i) => [k, weights[intent][i]])
    ),
    winner: ranking[0].profile,
    ranking,
    closeCall: ranking[0].score - ranking[1].score < 0.25,
  }
}
