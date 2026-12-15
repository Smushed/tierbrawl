import QRCode from 'qrcode';

export interface QrMatrixSvgData {
  size: number;
  pathD: string;
}

/**
 * Synchronously generates a crisp ISO 18004 QR SVG path for any invite URL
 * (zero dangerouslySetInnerHTML, zero external network calls).
 */
export function buildQrSvgPath(value: string): QrMatrixSvgData {
  const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const modules = qr.modules;
  const count = modules.size;
  const margin = 2;
  const total = count + margin * 2;
  const cmds: string[] = [];

  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (modules.get(r, c)) {
        cmds.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return {
    size: total,
    pathD: cmds.join(''),
  };
}
