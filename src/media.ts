import type { JSONContent } from '@tiptap/react'

export const assetUrl = (workspaceId: string, assetId: string) => `zhiye-media://${workspaceId}/${assetId}`
export const needsImageConversion = (assetId: string) => /\.(webp|gif)$/i.test(assetId)

export async function imageAsPng(workspaceId: string, assetId: string) {
  const reply = await fetch(assetUrl(workspaceId, assetId))
  if (!reply.ok) throw new Error('无法读取图片附件。')
  const bitmap = await createImageBitmap(await reply.blob())
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width > 16000 || bitmap.height > 16000 || bitmap.width * bitmap.height > 70000000) {
      throw new Error('图片尺寸过大，请缩小后再复制或导出。')
    }
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法转换图片格式。')
    context.drawImage(bitmap, 0, 0)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png || png.size > 32 * 1024 * 1024) throw new Error('转换后的图片超过 32 MB，请缩小后再导出。')
    return new Uint8Array(await png.arrayBuffer())
  } finally { bitmap.close() }
}

export async function prepareWordImages(workspaceId: string, body: JSONContent, limit: number) {
  const images = new Set<string>()
  function visit(node: JSONContent) {
    if (node.type === 'figure' && typeof node.attrs?.assetId === 'string' && needsImageConversion(node.attrs.assetId)) images.add(node.attrs.assetId)
    for (const child of node.content || []) visit(child)
  }
  visit(body)
  const converted: Record<string, Uint8Array> = {}
  let bytes = 0
  for (const id of images) {
    const result = await imageAsPng(workspaceId, id)
    bytes += result.length
    if (bytes > limit) throw new Error('转换后的图片过多，请分段复制或导出。')
    converted[id] = result
  }
  return converted
}
