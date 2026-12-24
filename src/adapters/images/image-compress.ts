const ALPHA_CAPABLE_TYPE = /^image\/(png|gif|webp)$/;
export const BEAT_PICTURE_MAX_DIM = 1000;

export function compressBeatPicture(file: Blob, inspectAlpha = false): Promise<string> {
  return compressImageFile(file, BEAT_PICTURE_MAX_DIM, 0.78, inspectAlpha);
}

export function compressImageFile(file: Blob | null | undefined, maxDim: number, quality: number, inspectAlpha = false): Promise<string> {
  return new Promise<string>(function (resolve, reject) {
    if (!file || file.type.indexOf("image/") !== 0) { reject(new Error("not an image")); return; }
    const keepAlpha = ALPHA_CAPABLE_TYPE.test(file.type);
    const reader = new FileReader();
    reader.onerror = function () { reject(new Error("read failed")); };
    reader.onload = function () {
      const img = new Image();
      img.onerror = function () { reject(new Error("decode failed")); };
      img.onload = function () {
        try {
          const w = img.width, h = img.height;
          const scale = Math.min(1, maxDim / Math.max(w, h));
          const cw = Math.max(1, Math.round(w * scale));
          const ch = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement("canvas");
          canvas.width = cw; canvas.height = ch;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("canvas unavailable");
          ctx.drawImage(img, 0, 0, cw, ch);
          const transparent = keepAlpha && (!inspectAlpha || ctx.getImageData(0, 0, cw, ch).data.some((n, i) => i % 4 === 3 && n < 255));
          resolve(transparent ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", quality));
        } catch (e) { reject(e); }
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}
