// Text helpers for the app, kept apart so they can be tested without a browser.

/**
 * Numbers that belong together, kept left-to-right inside a Hebrew line: ranges ("10°–18°", "09:00–09:30",
 * "70%–85%", "₪3.20–₪3.40") and phone numbers ("050-1234567"). In a right-to-left paragraph the browser
 * lays out each number on its own and puts the dash between them backwards ("°10–18°"). Works on HTML-escaped text.
 */
const NUM = String.raw`(?:[₪$€£]\s?)?\d[\d,.:]*(?:\s?(?:°C?|%|₪))?`;
const NUM_RUN = new RegExp(String.raw`(?<![\p{L}\p{N}])${NUM}(?:\s?[–—-]\s?${NUM})+(?![\p{L}\p{N}])`, 'gu');

export function isolateNumbers(html) {
  // Leave tags (and their attributes) alone: only the text between them changes.
  return html
    .split(/(<[^>]*>)/)
    .map((part) => (part.startsWith('<') ? part : part.replace(NUM_RUN, (run) => `<bdi dir="ltr">${run}</bdi>`)))
    .join('');
}
