/**
 * Re-encode an uploaded image through a canvas. This:
 *  - strips EXIF metadata (GPS location, camera details)
 *  - applies the photo's rotation
 *  - downsizes very large phone photos
 * Non-image files (e.g. PDFs) are returned unchanged.
 */
export async function sanitizeUpload(file: File, maxDim = 2400): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.88));
    return blob ?? file;
  } catch {
    return file; // browser can't decode (e.g. HEIC on some browsers) — keep original
  }
}
