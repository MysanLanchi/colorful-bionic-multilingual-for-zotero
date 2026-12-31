export interface ReaderViewLike {
  type?: string;
  _iframeWindow?: Window | null;
}

export interface ReaderWithViewsLike {
  type?: string;
  _iframeWindow?: Window | null;
  _primaryView?: ReaderViewLike | null;
  _secondaryView?: ReaderViewLike | null;
}

/**
 * Determine whether Zotero PDF Reading Mode is active on this reader.
 * Reading Mode is explicitly excluded from Colorful-Bionic support.
 */
export function isReadingModeActiveOnReader(reader: ReaderWithViewsLike): boolean {
  try {
    const readerDoc = reader._iframeWindow?.document;
    if (readerDoc?.querySelector("#readingMode.active")) {
      return true;
    }
  } catch {
    // Ignore inspection error; per-view type checks below still guard non-PDF views.
  }
  return false;
}

/**
 * Return unique inner PDF.js viewer windows for a Zotero reader instance,
 * covering both `_primaryView` and vertical/horizontal split-view `_secondaryView`.
 * Non-PDF views and Reading Mode are strictly excluded.
 */
export function getReaderPDFViewWindows(
  reader: ReaderWithViewsLike,
  options: { requirePDFViewer?: boolean } = {},
): Window[] {
  const { requirePDFViewer = true } = options;
  if (reader.type !== "pdf" || isReadingModeActiveOnReader(reader)) {
    return [];
  }
  const candidates: Array<ReaderViewLike | null | undefined> = [
    reader._primaryView,
    reader._secondaryView,
  ];
  const seen = new Set<Window>();
  const windows: Window[] = [];

  for (const view of candidates) {
    if (!view) {
      continue;
    }
    if (view.type && view.type !== "pdf") {
      continue;
    }
    const win = view._iframeWindow;
    if (!win || seen.has(win)) {
      continue;
    }
    if (requirePDFViewer && !(win as any).PDFViewerApplication?.pdfViewer) {
      continue;
    }
    seen.add(win);
    windows.push(win);
  }

  return windows;
}
