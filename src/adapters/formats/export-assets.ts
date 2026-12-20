import type { ExportDocument } from "../../core/document/export-document.ts";
import type { ExportAssetRequest, ExportAssets, ExportAssetPorts } from "../../application/export/assets.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import { bytesForSync, dataUrlPicture, ensureBytes, inlineStateImages, recordFor } from "../storage/02c-blobs.ts";
import { exportAssetRequest, heldExportAssets } from "../../application/export/assets.ts";
import { base64Encode, rowImage } from "../../core/document/media.ts";
import { refsIn, sniffImageMime } from "../../../shared/blob-policy.ts";

export const assetPorts: ExportAssetPorts = {
  load: function (shas) { return ensureBytes(shas); },
  bytes: bytesForSync,
  mime: function (sha, bytes) {
    const rec = recordFor(sha);
    return (rec && rec.mime) || sniffImageMime(bytes) || null;
  }
};

export function exportAssetsRequest(doc: ExportDocument): ExportAssetRequest {
  return exportAssetRequest(refsIn(doc.document));
}

export function exportAssetsNow(doc: ExportDocument): ExportAssets {
  return heldExportAssets(exportAssetsRequest(doc), assetPorts);
}

export function inlineExportImages(state: unknown, assets?: ExportAssets | null): void {
  inlineStateImages(state, null, assets ? sha => {
    const picture = assets.picture(sha);
    return picture?.mime ? "data:" + picture.mime + ";base64," + base64Encode(picture.bytes) : null;
  } : null);
}

export function capturedPicture(assets: ExportAssets | null | undefined, ref: ImageRef | null | undefined) {
  const held = ref && assets ? assets.picture(ref.sha256) : null;
  return held && ref ? { bytes: held.bytes, mime: ref.mime, width: ref.width, height: ref.height } : null;
}

export function capturedRowPicture(assets: ExportAssets | null | undefined, row: unknown) {
  const img = rowImage(row);
  if (!img) return null;
  return img.ref ? capturedPicture(assets, img.ref) : dataUrlPicture(img.dataUrl);
}
