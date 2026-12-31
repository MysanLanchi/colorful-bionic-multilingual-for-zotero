import test from "node:test";
import assert from "node:assert/strict";
import {
  getReaderPDFViewWindows,
  isReadingModeActiveOnReader,
} from "../src/reader/views.ts";

function makeWin(withPdfViewer = true) {
  return {
    document: { querySelector: () => null },
    ...(withPdfViewer ? { PDFViewerApplication: { pdfViewer: {} } } : {}),
  };
}

test("BUG-10: discovers both primaryView and vertical split secondaryView", () => {
  const w1 = makeWin(true);
  const w2 = makeWin(true);
  const reader = {
    type: "pdf",
    _iframeWindow: makeWin(false),
    _primaryView: { type: "pdf", _iframeWindow: w1 },
    _secondaryView: { type: "pdf", _iframeWindow: w2 },
  };
  assert.deepEqual(getReaderPDFViewWindows(reader), [w1, w2]);
});

test("BUG-10: deduplicates identical views and skips non-PDF / missing viewer views", () => {
  const w1 = makeWin(true);
  const wNoViewer = makeWin(false);

  assert.deepEqual(
    getReaderPDFViewWindows({
      type: "pdf",
      _primaryView: { type: "pdf", _iframeWindow: w1 },
      _secondaryView: { type: "pdf", _iframeWindow: w1 },
    }),
    [w1],
  );

  assert.deepEqual(
    getReaderPDFViewWindows({
      type: "pdf",
      _primaryView: { type: "pdf", _iframeWindow: w1 },
      _secondaryView: { type: "epub", _iframeWindow: makeWin(true) },
    }),
    [w1],
  );

  assert.deepEqual(
    getReaderPDFViewWindows({
      type: "pdf",
      _primaryView: { type: "pdf", _iframeWindow: wNoViewer },
      _secondaryView: { type: "pdf", _iframeWindow: w1 },
    }),
    [w1],
  );

  // Teardown path allows cleaning both even when PDFViewerApplication is absent
  assert.deepEqual(
    getReaderPDFViewWindows(
      {
        type: "pdf",
        _primaryView: { type: "pdf", _iframeWindow: wNoViewer },
        _secondaryView: { type: "pdf", _iframeWindow: w1 },
      },
      { requirePDFViewer: false },
    ),
    [wNoViewer, w1],
  );
});

test("BUG-10: Reading Mode stays strictly excluded across primary and secondary views", () => {
  const reader = {
    type: "pdf",
    _iframeWindow: {
      document: {
        querySelector: (sel) => (sel === "#readingMode.active" ? {} : null),
      },
    },
    _primaryView: { type: "pdf", _iframeWindow: makeWin(true) },
    _secondaryView: { type: "pdf", _iframeWindow: makeWin(true) },
  };
  assert.equal(isReadingModeActiveOnReader(reader), true);
  assert.deepEqual(getReaderPDFViewWindows(reader), []);
});
