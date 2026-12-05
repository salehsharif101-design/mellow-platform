// Shrinks a photo in the browser before it's uploaded. Profile photos are only
// ever shown as small circles, and phone originals run to several megabytes.
const MAX_SIDE = 512
const JPEG_QUALITY = 0.85

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not read that image'))
    img.src = url
  })
}

// Returns a JPEG no larger than MAX_SIDE on its longest side. Falls back to
// the file as given if the browser can't convert it or the result wouldn't be
// any smaller, so shrinking can never stop an upload.
export async function shrinkImage(file) {
  const url = URL.createObjectURL(file)
  try {
    // An <img> already applies the camera's rotation tag, so the drawn copy is
    // the right way up.
    const img = await loadImage(url)
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const context = canvas.getContext('2d')
    // JPEG has no transparency, which would otherwise come out black.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY))
    return blob && blob.size < file.size ? blob : file
  } catch {
    return file
  } finally {
    URL.revokeObjectURL(url)
  }
}
