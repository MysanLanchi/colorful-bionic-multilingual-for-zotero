export { computeFont };

const FONT_SIZE_PX_REGEX = /(\d+(?:\.\d+)?)px/;
const FONT_WEIGHT_TOKEN_REGEX = /^(normal|bold|bolder|lighter|[1-9]00)$/i;

function computeFont(options: {
  font: string;
  alpha: number;
  opacityContrast: number;
  weightContrast: number;
  weightOffset: number;
}) {
  const { font, alpha, opacityContrast, weightContrast, weightOffset } =
    options;
  const safeAlpha = Number.isFinite(alpha) ? Math.min(Math.max(alpha, 0), 1) : 1;
  const safeOpacityContrast = Number.isFinite(opacityContrast)
    ? Math.max(opacityContrast, 1)
    : 1;
  const safeWeightContrast = Number.isFinite(weightContrast) ? weightContrast : 1;
  const safeWeightOffset = Number.isFinite(weightOffset) ? weightOffset : 0;

  const computedData = {
    bold: {
      font: "",
      alpha: safeAlpha,
      weight: "",
    },
    light: {
      font: "",
      alpha: safeAlpha,
      weight: "",
    },
  };

  const safeFont = typeof font === "string" && font.trim() ? font.trim() : "normal 400 12px sans-serif";
  const fontParams = safeFont.split(/\s+/);
  const fontSizeIndex = fontParams.findIndex((part) => FONT_SIZE_PX_REGEX.test(part));

  let baseFont = "12px sans-serif";
  let baseWeight = 400;

  if (fontSizeIndex !== -1) {
    // Preserve decimal pixel sizes (e.g., 10.5px, 9.75px) and any trailing font family tokens
    baseFont = fontParams.slice(fontSizeIndex).join(" ");
    const prefixTokens = fontParams.slice(0, fontSizeIndex);
    const weightToken = prefixTokens.find((t) => FONT_WEIGHT_TOKEN_REGEX.test(t) && t.toLowerCase() !== "normal");
    if (weightToken) {
      const lower = weightToken.toLowerCase();
      if (lower === "bold" || lower === "bolder") {
        baseWeight = 700;
      } else if (lower === "lighter") {
        baseWeight = 300;
      } else {
        baseWeight = parseInt(lower, 10) || 400;
      }
    } else if (/black/i.test(safeFont)) {
      baseWeight = 900;
    } else if (/bold/i.test(safeFont)) {
      baseWeight = 700;
    }
  } else {
    // Missing `px` token: do not slice from -1 (which would corrupt the font family)
    baseFont = `12px ${safeFont}`;
    if (/black/i.test(safeFont)) {
      baseWeight = 900;
    } else if (/bold/i.test(safeFont)) {
      baseWeight = 700;
    }
  }

  // Compute alpha (clamped safely to [0.1, 1] so text never becomes invisible)
  if (safeOpacityContrast > 1) {
    const opacityRatio = 1 - (safeOpacityContrast - 1) * 0.15;
    computedData.light.alpha = Math.min(Math.max(safeAlpha * opacityRatio, 0.1), 1);
  }

  baseWeight += safeWeightOffset * 100;

  let boldWeight = baseWeight + 100 * safeWeightContrast;
  let lightWeight = baseWeight;

  if (boldWeight > 900) {
    const diff = boldWeight - 900;
    boldWeight -= diff;
    lightWeight -= diff;
  }

  if (lightWeight < 100) {
    const diff = 100 - lightWeight;
    lightWeight += diff;
    boldWeight += diff;
  }

  boldWeight = Math.min(Math.max(Math.round(boldWeight), 100), 900);
  lightWeight = Math.min(Math.max(Math.round(lightWeight), 100), 900);

  const styleToken = /\boblique\b/i.test(safeFont)
    ? "oblique"
    : /\bitalic\b/i.test(safeFont)
      ? "italic"
      : "normal";

  computedData.bold.font = `${styleToken} ${boldWeight} ${baseFont}`;
  computedData.light.font = `${styleToken} ${lightWeight} ${baseFont}`;

  computedData.bold.weight = boldWeight.toString();
  computedData.light.weight = lightWeight.toString();

  return computedData;
}
