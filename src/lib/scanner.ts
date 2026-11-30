// Client-side OCR and online book recognition utility for static / GitHub Pages support

import { createWorker, PSM, type Worker } from 'tesseract.js';
import { raceSources } from './lookupRace.ts';

// Re-creating and tearing down a Tesseract worker (which loads the language
// model) on every single scan is the dominant cost of the recognition loop —
// during continuous auto-scanning this happened every ~2 seconds. Keep one
// worker alive for the lifetime of the page/session and reuse it for every
// recognize() call instead.
let workerPromise: Promise<Worker> | null = null;

async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const worker = await createWorker('ces+eng');
      // SPARSE_TEXT suits book covers much better than the default AUTO mode:
      // cover text is scattered in blocks of varying size/orientation rather
      // than one uniform paragraph.
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
      return worker;
    })().catch((err) => {
      workerPromise = null; // allow retrying on the next call if init failed
      throw err;
    });
  }
  return workerPromise;
}

export interface BookSearchResult {
  title: string;
  author: string;
  genre: string;
  publisher: string;
  publishedYear: string;
  edition: string;
  pageCount: number | null;
  isbn: string;
  description: string;
  coverUrl: string;
}

interface GoogleBooksItem {
  volumeInfo?: {
    title?: string;
    authors?: string[];
    categories?: string[];
    publisher?: string;
    publishedDate?: string;
    pageCount?: number;
    description?: string;
    industryIdentifiers?: Array<{ type: string; identifier: string }>;
    imageLinks?: {
      thumbnail?: string;
      smallThumbnail?: string;
    };
  };
}

interface OpenLibraryDoc {
  title?: string;
  author_name?: string[];
  subject?: string[];
  publisher?: string[];
  first_publish_year?: number;
  publish_year?: number[];
  edition_count?: number;
  number_of_pages_median?: number;
  isbn?: string[];
  first_sentence?: string[];
  cover_i?: number;
}

// Validate an ISBN-13 checksum (mod 10, alternating weights 1/3)
export function isValidISBN13(isbn: string): boolean {
  if (!/^[0-9]{13}$/.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(isbn[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(isbn[12]);
}

// Validate an ISBN-10 checksum (mod 11, weights 10..1, 'X' = 10)
export function isValidISBN10(isbn: string): boolean {
  if (!/^[0-9]{9}[0-9X]$/i.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(isbn[i]) * (10 - i);
  }
  const last = isbn[9].toUpperCase() === 'X' ? 10 : Number(isbn[9]);
  sum += last;
  return sum % 11 === 0;
}

export function isValidISBN(isbn: string): boolean {
  if (isbn.length === 13) return isValidISBN13(isbn);
  if (isbn.length === 10) return isValidISBN10(isbn);
  return false;
}

// Helper to extract and validate ISBN digits from text.
// Checksum validation rejects random digit runs that OCR noise (prices, page
// numbers, other barcodes) would otherwise produce as false-positive ISBNs.
export function extractISBN(text: string): string | null {
  if (!text) return null;

  // Search for 13-digit ISBN starting with 978 or 979
  const isbn13Regex = /(?:ISBN(?:-13)?:?\s*)?(97[89][-\s]?[0-9]{1,5}[-\s]?[0-9]{1,7}[-\s]?[0-9]{1,7}[-\s]?[0-9])/gi;
  let match;
  const isbn13Candidates: string[] = [];
  while ((match = isbn13Regex.exec(text)) !== null) {
    const cleaned = match[1].replace(/[-\s]/g, '');
    if (cleaned.length === 13) isbn13Candidates.push(cleaned);
  }
  const validIsbn13 = isbn13Candidates.find(isValidISBN13);
  if (validIsbn13) return validIsbn13;

  // Search for 10-digit ISBN
  const isbn10Regex = /(?:ISBN(?:-10)?:?\s*)?([0-9]{1,5}[-\s]?[0-9]{1,7}[-\s]?[0-9]{1,7}[-\s]?[0-9X])/gi;
  const isbn10Candidates: string[] = [];
  while ((match = isbn10Regex.exec(text)) !== null) {
    const cleaned = match[1].replace(/[-\s]/g, '');
    if (cleaned.length === 10) isbn10Candidates.push(cleaned);
  }
  const validIsbn10 = isbn10Candidates.find(isValidISBN10);
  if (validIsbn10) return validIsbn10;

  // Raw digits fallback for barcode OCR output without spaces/dashes
  const rawDigits = text.replace(/[^0-9X]/gi, '');
  const rawMatches13 = rawDigits.match(/97[89][0-9]{10}/g) || [];
  const validRaw13 = rawMatches13.find(isValidISBN13);
  if (validRaw13) return validRaw13;

  // If nothing passed checksum validation, fall back to the best-formed
  // (but unverified) candidate rather than giving up entirely — some OCR
  // engines misread a single digit, and an unchecked candidate still beats
  // no candidate when searching the book catalogs.
  return isbn13Candidates[0] || isbn10Candidates[0] || rawMatches13[0] || null;
}

// Strip only the separators users and scanners put into codes ("978-80-…",
// "ISBN 80 …") so the checksum validators can be applied to what's left.
export function normalizeISBNInput(raw: string): string {
  return raw.replace(/^\s*(?:ISBN|EAN)(?:-1[03])?:?/i, '').replace(/[^0-9X]/gi, '').toUpperCase();
}

export interface ISBNValidation {
  code: string;
  valid: boolean;
  message: string;
}

// Human-readable verdict for a typed/scanned code, used by the manual entry
// field. Any EAN-13 shares the ISBN-13 checksum, so both are accepted.
export function validateISBNInput(raw: string): ISBNValidation | null {
  const code = normalizeISBNInput(raw);
  if (!code) return null;
  if (code.length === 13) {
    if (!isValidISBN13(code)) return { code, valid: false, message: 'Neplatný kontrolní součet – zkontrolujte číslice.' };
    return { code, valid: true, message: /^97[89]/.test(code) ? 'Platné ISBN-13' : 'Platný EAN-13 (není ISBN)' };
  }
  if (code.length === 10) {
    if (!isValidISBN10(code)) return { code, valid: false, message: 'Neplatný kontrolní součet – zkontrolujte číslice.' };
    return { code, valid: true, message: 'Platné ISBN-10' };
  }
  return { code, valid: false, message: `Kód musí mít 10 nebo 13 číslic (zadáno ${code.length}).` };
}

// Library catalogs (Knihovny.cz in particular) return authority-form names
// like "Karel Čapek, 1890-1938" or "Čapek, Karel" — turn those into the plain
// "Karel Čapek" a reader expects and an author-photo lookup can match.
export function cleanAuthorName(name: string): string {
  const withoutDates = name.replace(/,?\s*\(?\d{3,4}\s*-\s*(?:\d{3,4})?\)?\s*$/, '').trim();
  const parts = withoutDates.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2 && !/\s/.test(parts[0])) {
    return `${parts[1]} ${parts[0]}`;
  }
  return withoutDates;
}

// Pull the code out of a catalog ISBN entry such as "978-80-7258-989-0 (brož.)"
// — normalizing the whole string would keep an "x" from qualifiers like "(box)".
export function catalogCode(entry: string): string {
  const match = entry.match(/[0-9][0-9\-\s]{7,15}[0-9Xx]/);
  return match ? normalizeISBNInput(match[0]) : '';
}

function isbn10To13(isbn10: string): string {
  const base = `978${isbn10.slice(0, 9)}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base[i]) * (i % 2 === 0 ? 1 : 3);
  return base + String((10 - (sum % 10)) % 10);
}

// Compare codes across ISBN-10 / ISBN-13 forms of the same book.
export function comparableCode(code: string): string {
  return code.length === 10 && isValidISBN10(code) ? isbn10To13(code) : code;
}

// Knihovny.cz only returns the fields it is asked for — without these the
// records come back without ISBNs, publishers, years or page counts.
const KNIHOVNY_FIELDS = [
  'title',
  'authors',
  'isbns',
  'publishers',
  'publicationDates',
  'physicalDescriptions',
  'edition',
  'subjects',
  'summary',
];

const KNIHOVNY_API = 'https://www.knihovny.cz';
// Moravská zemská knihovna runs the same catalog software with the same API.
// It holds the legal deposit of Czech books and usually answers in ~0.3 s.
// Knihovny.cz knows more books, but its speed varies a lot: ~0.3 s on a good
// day, 4–20 s or errors on a bad one.
const MZK_API = 'https://vufind.mzk.cz';

function knihovnyUrl(lookfor: string, type: string, limit: number, base = KNIHOVNY_API): string {
  const fields = KNIHOVNY_FIELDS.map((f) => `&field[]=${f}`).join('');
  return `${base}/api/v1/search?lookfor=${encodeURIComponent(lookfor)}&type=${type}&limit=${limit}${fields}`;
}

const firstString = (value: unknown): string =>
  Array.isArray(value) ? (value.length ? String(value[0]) : '') : value ? String(value) : '';

// Catalog values keep ISBD punctuation: "Albatros," / "Praha :".
const stripTrailingPunctuation = (value: string) => value.replace(/[\s,;:/]+$/, '').trim();

function mapKnihovnyRecord(rec: Record<string, unknown>, coverIsbn: string): BookSearchResult {
  const authorsObj = rec.authors as { primary?: Record<string, unknown>; secondary?: Record<string, unknown> } | undefined;
  // Secondary "authors" are translators, illustrators and even publishers
  // ("Danka Vilhanová, Euromedia Group") — only fall back to them when the
  // record names no primary author.
  const primaryAuthors = authorsObj?.primary ? Object.keys(authorsObj.primary) : [];
  const secondaryAuthors = authorsObj?.secondary ? Object.keys(authorsObj.secondary) : [];
  const author = (primaryAuthors.length ? primaryAuthors : secondaryAuthors).map(cleanAuthorName).filter(Boolean).join(', ');

  const publishers = rec.publishers;
  const publisher = Array.isArray(publishers)
    ? [...new Set(publishers.map((p) => stripTrailingPunctuation(String(p))).filter(Boolean))].join(', ')
    : stripTrailingPunctuation(String(publishers || ''));
  const yearMatch = firstString(rec.publicationDates).match(/\d{4}/);
  const subjects = rec.subjects;
  const genre = Array.isArray(subjects) ? subjects.flat().slice(0, 3).join(', ') : '';
  const summary = rec.summary;
  const description = Array.isArray(summary) ? summary.join(' ') : String(summary || '');
  const pagesMatch = firstString(rec.physicalDescriptions).match(/(\d+)\s*(?:stran|stránek|s\.|pages|p\.)/i);
  const isbns = Array.isArray(rec.isbns) ? rec.isbns.map((i) => catalogCode(String(i))).filter(Boolean) : [];
  const isbn = coverIsbn || isbns[0] || '';

  return {
    title: String(rec.title || rec.cleanTitle || ''),
    author,
    genre,
    publisher,
    publishedYear: yearMatch ? yearMatch[0] : '',
    edition: stripTrailingPunctuation(firstString(rec.edition)),
    pageCount: pagesMatch ? Number(pagesMatch[1]) : null,
    isbn,
    description,
    coverUrl: isbn ? `https://www.knihovny.cz/Cover/Show?isbn=${encodeURIComponent(isbn)}&size=medium` : '',
  };
}

// One cover scan runs several OCR passes and re-resolves after each of them;
// the same catalog queries come up again and are answered from memory.
// Failed requests are not kept, so a flaky connection can be retried.
const catalogCache = new Map<string, Promise<unknown>>();
const CATALOG_CACHE_LIMIT = 300;

export function resetCatalogCache(): void {
  catalogCache.clear();
}

class CatalogHttpError extends Error {}

function cachedRequest<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = catalogCache.get(key) as Promise<T> | undefined;
  if (hit) return hit;
  const promise = load();
  catalogCache.set(key, promise);
  promise.catch(() => catalogCache.delete(key));
  if (catalogCache.size > CATALOG_CACHE_LIMIT) {
    const oldest = catalogCache.keys().next().value;
    if (oldest !== undefined) catalogCache.delete(oldest);
  }
  return promise;
}

// Cancelled on purpose (another catalog answered first) — not worth a log line.
function isAbort(err: unknown): boolean {
  return (err as { name?: string })?.name === 'AbortError';
}

async function fetchKnihovnyRecords(url: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const load = async () => {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (!res.ok) throw new CatalogHttpError(`HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('json')) throw new CatalogHttpError('not JSON');
    const data = await res.json();
    return Array.isArray(data?.records) ? (data.records as Record<string, unknown>[]) : [];
  };
  try {
    // A cancellable lookup (racing other catalogs) is not shared: cancelling
    // it must not cancel the same request for anyone else.
    return await (signal ? load() : cachedRequest(url, load));
  } catch (err) {
    if (!(err instanceof CatalogHttpError) && !isAbort(err)) console.error('Knihovny.cz API search error:', err);
    return [];
  }
}

// Direct search Knihovny.cz API by ISBN/EAN. The ISN index also matches
// records that merely mention the code somewhere, so only records that list
// the code among their own ISBNs are kept.
export async function searchKnihovnyCz(isbn: string, { base = KNIHOVNY_API, signal }: { base?: string; signal?: AbortSignal } = {}): Promise<BookSearchResult[]> {
  const code = normalizeISBNInput(isbn);
  if (!code) return [];
  const wanted = comparableCode(code);

  const records = await fetchKnihovnyRecords(knihovnyUrl(code, 'ISN', 20, base), signal);
  return records
    .filter((rec) => {
      const isbns = Array.isArray(rec.isbns) ? rec.isbns : [];
      // Records fetched without the isbns field (older mocks / API changes)
      // can't be checked — keep them rather than dropping every result.
      if (!('isbns' in rec)) return true;
      return isbns.some((entry) => comparableCode(catalogCode(String(entry))) === wanted);
    })
    .map((rec) => mapKnihovnyRecord(rec, code));
}

// Free-text Knihovny.cz search — the best source for Czech titles recognized
// from a cover photo.
export async function searchKnihovnyCzText(
  query: string,
  { type = 'AllFields', limit = 5 }: { type?: 'AllFields' | 'Title' | 'Author'; limit?: number } = {}
): Promise<BookSearchResult[]> {
  if (!query.trim()) return [];
  const records = await fetchKnihovnyRecords(knihovnyUrl(query, type, limit));
  return records.map((rec) => mapKnihovnyRecord(rec, ''));
}

// The keyless Google Books quota runs out regularly (HTTP 429); once it does,
// stop spending a round trip on it for every query of every scan.
const GOOGLE_QUOTA_BACKOFF_MS = 10 * 60 * 1000;
let googleBlockedUntil = 0;

export function resetGoogleBooksBackoff(): void {
  googleBlockedUntil = 0;
}

// Direct search Google Books API
export async function searchGoogleBooks(query: string, signal?: AbortSignal): Promise<BookSearchResult[]> {
  if (Date.now() < googleBlockedUntil) return [];
  try {
    const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=5`, signal ? { signal } : undefined);
    if (res.status === 429) googleBlockedUntil = Date.now() + GOOGLE_QUOTA_BACKOFF_MS;
    if (!res.ok) return [];
    const data = await res.json();
    if (!data.items) return [];

    return data.items.map((item: GoogleBooksItem) => {
      const info = item.volumeInfo || {};
      const industryIdentifiers = info.industryIdentifiers || [];
      const isbnObj = industryIdentifiers.find((i) => i.type === 'ISBN_13') || industryIdentifiers.find((i) => i.type === 'ISBN_10');

      return {
        title: info.title || '',
        author: info.authors ? info.authors.join(', ') : '',
        genre: info.categories ? info.categories.join(', ') : '',
        publisher: info.publisher || '',
        publishedYear: info.publishedDate ? info.publishedDate.substring(0, 4) : '',
        edition: info.publishedDate || '',
        pageCount: info.pageCount || null,
        isbn: isbnObj ? isbnObj.identifier : '',
        description: info.description || '',
        coverUrl: info.imageLinks ? (info.imageLinks.thumbnail || info.imageLinks.smallThumbnail)?.replace('http://', 'https://') : '',
      };
    });
  } catch (err) {
    if (!isAbort(err)) console.error('Google Books API search error:', err);
    return [];
  }
}

// Direct search Open Library API
export async function searchOpenLibrary(query: string): Promise<BookSearchResult[]> {
  try {
    const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=5`;
    const data = await cachedRequest(url, async () => {
      const res = await fetch(url);
      if (!res.ok) throw new CatalogHttpError(`HTTP ${res.status}`);
      return res.json();
    }).catch((err) => {
      if (!(err instanceof CatalogHttpError)) throw err;
      return null;
    });
    if (!data?.docs) return [];

    return data.docs.map((doc: OpenLibraryDoc) => ({
      title: doc.title || '',
      author: doc.author_name ? doc.author_name.join(', ') : '',
      genre: doc.subject ? doc.subject.slice(0, 3).join(', ') : '',
      publisher: doc.publisher ? doc.publisher[0] : '',
      publishedYear: doc.first_publish_year ? String(doc.first_publish_year) : doc.publish_year ? String(doc.publish_year[0]) : '',
      edition: doc.edition_count ? `${doc.edition_count}. vydání` : '',
      pageCount: doc.number_of_pages_median || null,
      isbn: doc.isbn ? doc.isbn[0] : '',
      description: doc.first_sentence ? doc.first_sentence.join(' ') : '',
      coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : '',
    }));
  } catch (err) {
    console.error('OpenLibrary API search error:', err);
    return [];
  }
}

interface OpenLibraryEdition {
  title?: string;
  subtitle?: string;
  authors?: Array<{ name?: string }>;
  publishers?: Array<{ name?: string }>;
  publish_date?: string;
  number_of_pages?: number;
  subjects?: Array<{ name?: string }>;
  cover?: { medium?: string; large?: string };
}

// Edition-level Open Library lookup. search.json answers with *work* data
// (the original title, language and first publication year), which is wrong
// for a specific edition: the Penguin English "Crime and Punishment" came
// back as "Преступление и наказание", 1866.
export async function searchOpenLibraryByISBN(isbn: string, signal?: AbortSignal): Promise<BookSearchResult[]> {
  try {
    const code = normalizeISBNInput(isbn);
    const res = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(code)}&format=json&jscmd=data`, signal ? { signal } : undefined);
    if (!res.ok) return [];
    const data = await res.json();
    const edition = data?.[`ISBN:${code}`] as OpenLibraryEdition | undefined;
    if (!edition?.title) return [];
    const yearMatch = (edition.publish_date || '').match(/\d{4}/);
    return [
      {
        title: edition.subtitle ? `${edition.title}: ${edition.subtitle}` : edition.title,
        author: (edition.authors || []).map((a) => a.name).filter(Boolean).join(', '),
        genre: (edition.subjects || []).slice(0, 3).map((s) => s.name).filter(Boolean).join(', '),
        publisher: (edition.publishers || []).map((p) => p.name).filter(Boolean).join(', '),
        publishedYear: yearMatch ? yearMatch[0] : '',
        edition: '',
        pageCount: edition.number_of_pages || null,
        isbn: code,
        description: '',
        coverUrl: edition.cover?.large || edition.cover?.medium || '',
      },
    ];
  } catch (err) {
    if (!isAbort(err)) console.error('OpenLibrary edition lookup error:', err);
    return [];
  }
}

// Codes already looked up on this device: scanning a known book again (moving
// it to another shelf, a second copy) needs no network at all.
const LOOKUP_CACHE_KEY = 'yzobooks_isbn_cache';
const LOOKUP_CACHE_MAX = 400;
const LOOKUP_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
type LookupCache = Record<string, { at: number; results: BookSearchResult[] }>;

function readLookupCache(): LookupCache {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(LOOKUP_CACHE_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function rememberLookup(isbn: string, results: BookSearchResult[]): void {
  if (typeof window === 'undefined' || results.length === 0) return;
  try {
    const cache = readLookupCache();
    cache[isbn] = { at: Date.now(), results: results.slice(0, 5) };
    const keys = Object.keys(cache).sort((a, b) => cache[b].at - cache[a].at);
    keys.slice(LOOKUP_CACHE_MAX).forEach((k) => delete cache[k]);
    localStorage.setItem(LOOKUP_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Storage full or blocked: the cache is only a speed-up.
  }
}

// How long a scan waits for the catalogs before offering manual entry.
// Background lookups (serial scanning) can afford to wait longer.
export const LOOKUP_DEADLINE_MS = 9000;
export const BACKGROUND_LOOKUP_DEADLINE_MS = 30000;

// Catalog lookup by an exact ISBN/EAN. Knihovny.cz, MZK and Open Library are
// asked at once, Google Books only when those are slow or empty. A Czech
// library record is taken the moment it arrives; an Open Library or Google one
// waits a while for it, since those describe editions worse.
async function searchByISBN(isbn: string, deadlineMs = LOOKUP_DEADLINE_MS): Promise<BookSearchResult[]> {
  const cached = readLookupCache()[isbn];
  if (cached && Date.now() - cached.at < LOOKUP_CACHE_TTL_MS) return cached.results;

  const czech = isbn.startsWith('97880') || isbn.startsWith('80');
  const found = await raceSources<BookSearchResult>(
    [
      { name: 'mzk', preferred: true, run: (signal) => searchKnihovnyCz(isbn, { base: MZK_API, signal }) },
      { name: 'openlibrary', preferred: false, run: (signal) => searchOpenLibraryByISBN(isbn, signal) },
      { name: 'knihovny', preferred: true, run: (signal) => searchKnihovnyCz(isbn, { signal }) },
      { name: 'google', preferred: false, backup: true, run: (signal) => searchGoogleBooks(`isbn:${isbn}`, signal) },
    ],
    { hedgeMs: 700, graceMs: czech ? 1500 : 800, deadlineMs }
  );
  const results = dedupeResults(found);
  rememberLookup(isbn, results);
  return results;
}

// Several catalog records for one code are usually the same book held by
// different libraries; genuinely different titles (a box-set ISBN shared by
// every volume) are kept so the user can pick the right one.
function dedupeResults(results: BookSearchResult[]): BookSearchResult[] {
  const seen = new Set<string>();
  return results.filter((r) => {
    const key = foldText(r.title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Look up a manually entered or scanned code. Unlike resolveBookFromText this
// never falls back to a fuzzy text search: a wrong-but-plausible match is
// exactly what the user is trying to correct by typing the code in.
export async function lookupBooksByISBN(raw: string, deadlineMs?: number): Promise<BookSearchResult[]> {
  const isbn = normalizeISBNInput(raw);
  if (!isValidISBN(isbn)) return [];
  const results = await searchByISBN(isbn, deadlineMs);
  return results.map((r) => ({ ...r, isbn: r.isbn || isbn }));
}

export async function lookupBookByISBN(raw: string): Promise<BookSearchResult | null> {
  const [best] = await lookupBooksByISBN(raw);
  return best || null;
}

// Placeholder title used only when no real catalog match was found — a single
// constant so every caller (client + server) can detect a low-confidence
// result the same way, instead of each re-implementing its own string check.
export const UNRECOGNIZED_TITLE = 'Nerozpoznaná kniha';

const CZ_CHARS = 'áěíéóúůýžščřďťňÁĚÍÉÓÚŮÝŽŠČŘĎŤŇ';

// A line is "noise" for search-query purposes when it's dominated by digits
// or symbols (barcode numbers, prices, page counts) rather than real words —
// those lines actively hurt a title/author search rather than helping it.
function isNoiseLine(line: string): boolean {
  const letters = (line.match(new RegExp(`[a-zA-Z${CZ_CHARS}]`, 'g')) || []).length;
  const digits = (line.match(/[0-9]/g) || []).length;
  if (letters === 0) return true;
  return digits > letters;
}

// OCR of real covers produces lines like "=, b" or "| Za oc® n Ss," — keep
// only lines with at least one word-like token of 3+ letters.
function hasRealWord(line: string): boolean {
  return line.split(/\s+/).some((w) => new RegExp(`^[a-zA-Z${CZ_CHARS}]{3,}$`).test(w));
}

function cleanLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim().replace(new RegExp(`[^a-zA-Z0-9${CZ_CHARS}\\s]`, 'g'), ' ').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 2 && !isNoiseLine(l) && hasRealWord(l));
}

// Lowercase and strip diacritics so "Malý princ" matches OCR's "maly princ".
// Letters NFD doesn't split into a base letter and an accent ("Nesbø").
const SPECIAL_LETTERS: Record<string, string> = { ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ß: 'ss', đ: 'd', Đ: 'D', ð: 'd', þ: 'th' };

function foldText(text: string): string {
  return text
    .replace(/[øØłŁæÆœŒßđĐðþ]/g, (c) => SPECIAL_LETTERS[c])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Articles plus words that appear on so many covers ("KNIHA", "román") that
// matching them alone says nothing about which book it is.
const STOP_WORDS = new Set([
  'the', 'and', 'der', 'die', 'das', 'les', 'des', 'pro', 'nebo', 'jak', 'book', 'books', 'novel',
  'roman', 'kniha', 'knihy', 'povidky', 'basne', 'sbirka', 'pribehy', 'vybor', 'dil', 'svazek',
]);

function significantWords(text: string): string[] {
  const words = foldText(text)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set(words)];
}

// A text search always returns *something*; only trust a hit whose title
// actually appears in what the camera read. Without this, OCR noise such as
// "D sv. 13" was "confidently" recognized as Vergil's Aeneid.
// Edit distance, capped: only "is it at most `max`?" matters here.
function withinEditDistance(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    if (Math.min(...row) > max) return false;
    prev = row;
  }
  return prev[b.length] <= max;
}

// One word misread or declined: a letter off in a word of five or more, two
// in one of eight or more ("Haliny" for Halina, "Pawlovské" for Pawlowská).
function nearWord(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  return shorter >= 5 && withinEditDistance(a, b, shorter >= 8 ? 2 : 1);
}

// The words OCR read, tolerant of single misread letters in longer words
// ("nemaoc" still counts as "nemoc"). OCR also splits and glues words ("THE
// CASTLE" for "Thecastle", "Rod rick"), so neighbouring tokens glued together
// count too, and a word cut off at the edge of a line or the photo
// ("Berline" for "Berlinem") matches the full word.
// Every candidate of one scan is scored against the same text: keep the last
// few word sets instead of rebuilding them per candidate.
const wordSetMemo = new Map<string, { has: (word: string) => boolean }>();
function ocrWordSet(ocrText: string): { has: (word: string) => boolean } {
  let set = wordSetMemo.get(ocrText);
  if (!set) {
    set = buildOcrWordSet(ocrText);
    if (wordSetMemo.size >= 8) wordSetMemo.delete(wordSetMemo.keys().next().value!);
    wordSetMemo.set(ocrText, set);
  }
  return set;
}

// A Czech cover gives a foreign author's surname the feminine ending the
// catalog may not ("VERONICA ROTHOVÁ" for Veronica Roth, "Brontëová" in the
// catalog for "BRONTË" on the cover).
const withoutOva = (word: string) => (word.length >= 7 && word.endsWith('ova') ? word.slice(0, -3) : '');

function buildOcrWordSet(ocrText: string): { has: (word: string) => boolean } {
  const tokens = foldText(ocrText).split(' ').filter(Boolean);
  const words = new Set(tokens.filter((w) => w.length >= 3 && !STOP_WORDS.has(w)));
  for (let i = 0; i + 1 < tokens.length; i++) {
    const glued = tokens[i] + tokens[i + 1];
    if (glued.length >= 5) words.add(glued);
  }
  for (const w of [...words]) if (withoutOva(w)) words.add(withoutOva(w));
  const list = [...words];
  const fuzzy = new Map<string, boolean>();
  return {
    has: (word) => {
      if (words.has(word) || words.has(withoutOva(word))) return true;
      if (word.length < 5) return false;
      let hit = fuzzy.get(word);
      if (hit === undefined) {
        const max = word.length >= 8 ? 2 : 1;
        hit = list.some(
          (w) => withinEditDistance(w, word, max) || (w.length >= 5 && w.length >= word.length - 2 && word.startsWith(w))
        );
        fuzzy.set(word, hit);
      }
      return hit;
    },
  };
}

// How well a catalog hit explains the OCR text: matched title words count
// most, a matching author breaks ties ("Malý princ" beats "Princ & princ").
export function relevanceScore(result: BookSearchResult, ocrText: string): number {
  if (!isRelevantMatch(result, ocrText)) return 0;
  const ocrWords = ocrWordSet(ocrText);
  const titleHits = significantWords(result.title).filter((w) => ocrWords.has(w)).length;
  const authorHits = significantWords(result.author).filter((w) => ocrWords.has(w)).length;
  return titleHits * 10 + Math.min(authorHits, 3) * 3;
}

// Is the record's author printed on the cover? Only real name words count:
// not words of the record's own title — junk like "FNC" (a publisher's logo)
// matched "FNC Notebook" by "F. N. C. FNC Gift" — and not a first name on its
// own: "Jiří" or "Michaela" on a cover says nothing about which Jiří wrote the
// book ("Mosty" by Jiří Láznička for Jiří Šulc's "Mosty do Tel Avivu",
// "Kate : budoucí královna" by Katie Nicholl for any Kate Morton). A surname
// of four letters or more is enough; a short one ("Dyk") or one that is also
// a first name ("Jan Marek") needs a second word of the name.
// A rare first name tells as much as a surname ("Kazuo", "Andrzej"), and a
// surname that is also a first name ("George R. R. Martin") is still the
// surname.
function authorOnCoverFor(result: BookSearchResult, ocrWords: { has: (word: string) => boolean }): boolean {
  const titleWords = new Set(significantWords(result.title));
  const read = significantWords(result.author).filter((w) => !titleWords.has(w) && ocrWords.has(w));
  if (read.length >= 2) return true;
  const surname = surnameOf(result.author);
  return read.some((w) => w.length >= 4 && (w === surname || !isCommonFirstName(w)));
}

// The first author's surname, wherever the catalog puts it: "Kateřina
// Tučková" and "Tučková Kateřina", "Stephen R. Covey" and "Stephen Covey R.".
function surnameOf(author: string): string {
  const words = significantWords(author.split(',')[0]);
  if (!words.length) return '';
  const last = words[words.length - 1];
  return words.length > 1 && isFirstName(last) && !isFirstName(words[0]) ? words[0] : last;
}

// The first names on so many covers that one alone says nothing about who
// wrote a book (folded).
const COMMON_FIRST_NAMES = new Set(
  [
    'jan jiri petr josef pavel jaroslav martin tomas miroslav frantisek zdenek vaclav michal karel milan vladimir lukas',
    'david jakub ladislav stanislav ondrej antonin radek marek daniel vojtech filip adam matej ales jaromir libor',
    'dominik patrik vlastimil jindrich miloslav oldrich lubomir rudolf ivan bohumil emil ludvik viktor robert otakar',
    'jana marie eva hana anna lenka katerina lucie vera alena petra veronika jaroslava tereza martina michaela jitka',
    'ludmila helena zdenka ivana monika eliska zuzana marketa jarmila barbora kristyna dana irena marcela pavla simona',
    'karolina andrea miroslava adela natalie olga iveta gabriela renata sarka blanka klara nikola daniela kamila radka',
    'vlasta milena magdalena iva sona silvie dagmar john james michael william richard joseph thomas charles',
    'christopher matthew mark paul steven stephen george edward peter brian kevin jack harry tom henry frank mary',
    'elizabeth sarah jennifer susan margaret jane anne ann kate catherine emily emma lisa laura rachel rose alice helen',
    'julia linda nancy karen sandra patricia carol ruth michelle hans karl franz klaus jean pierre michel maria jose',
    'juan carlos antonio alexander alexandr gabriel',
  ]
    .join(' ')
    .split(' ')
);

// Allowing one misread or changed letter in longer ones ("Katie", "Michaela").
const commonNameMemo = new Map<string, boolean>();
function isCommonFirstName(word: string): boolean {
  if (COMMON_FIRST_NAMES.has(word)) return true;
  if (word.length < 5) return false;
  let common = commonNameMemo.get(word);
  if (common === undefined) {
    common = [...COMMON_FIRST_NAMES].some((n) => Math.abs(n.length - word.length) <= 1 && withinEditDistance(n, word, 1));
    if (commonNameMemo.size > 5000) commonNameMemo.clear();
    commonNameMemo.set(word, common);
  }
  return common;
}

// The title proper: no subtitle, parallel title or statement of
// responsibility ("Židáci města Pitěru, aneb, Truchlivé debaty při svíčkách").
const titleProper = (title: string) => title.split(/\s*[:/=]|,?\s+aneb\b/)[0];
// …and no volume either ("Lichožrouti. 1", "Muminek. [Svazek tři]"), but
// "Karel IV. a jeho Praha" is one title.
const mainTitle = (title: string) => titleProper(title).split(/\.\s+(?=[\p{Lu}\d[])/u)[0];
const mainTitleWords = (title: string) => significantWords(mainTitle(title));

export function isRelevantMatch(result: BookSearchResult, ocrText: string): boolean {
  const ocrWords = ocrWordSet(ocrText);
  const coverage = (words: string[]) => words.filter((w) => ocrWords.has(w)).length / words.length;

  const proper = significantWords(titleProper(result.title));
  const fullTitle = significantWords(result.title);
  if (proper.length === 0) return false;
  const authorOnCover = authorOnCoverFor(result, ocrWords);
  // A single word ("Bál", "Malý?", "Princ & princ") matches far too many
  // covers: it needs to be long and the author has to be on the cover too.
  if (proper.length === 1 && (proper[0].length < 4 || !authorOnCover)) return false;
  // Short words alone ("lež", "Bůh", "Let" of "Never Let Go") only next to
  // the author's surname: they turn up in OCR debris.
  const surname = surnameOf(result.author);
  if (proper.filter((w) => ocrWords.has(w)).join('').length < 4 && !(surname.length >= 4 && ocrWords.has(surname))) return false;
  // The main title must be on the cover, and a long subtitle may not be
  // completely unrelated to it. Stylised title type is often half-read:
  // with the author's name confirming it, half of the title is enough.
  return coverage(proper) >= (authorOnCover ? 0.5 : 0.6) && coverage(fullTitle) >= 0.25;
}

function buildTextQueries(lines: string[]): string[] {
  // Prefer the alphabetically-richest lines (likely title/author) over
  // whatever happened to be first/last on the cover — but also try each of
  // the top lines alone, since one garbled line spoils a combined query.
  const rankedLines = [...lines].sort((a, b) => b.length - a.length);
  const firstWords = (line: string | undefined, n: number) => (line || '').split(' ').slice(0, n).join(' ');
  return [
    lines.slice(0, 3).join(' '),
    lines.slice(0, 2).join(' '),
    lines[0],
    firstWords(lines[0], 2),
    rankedLines.slice(0, 2).join(' '),
    rankedLines[0],
    lines[1],
  ]
    .filter((q, idx, arr) => q && q.length > 2 && arr.indexOf(q) === idx)
    .slice(0, 6);
}

// A bare code ("isbn:9990004156548", or what a barcode scanner returns) that
// extractISBN skips because it isn't a 978/979 ISBN, e.g. a plain EAN-13.
function codeFromQuery(text: string): string | null {
  const validation = validateISBNInput(text.replace(/^\s*isbn:/i, ''));
  return validation?.valid && /^\s*(?:isbn:)?[\s0-9Xx-]+$/i.test(text) ? validation.code : null;
}

// One recognized text line and how tall its letters were on the photo.
export interface OcrLine {
  text: string;
  height: number;
}

export interface CoverGuess {
  title: string;
  author: string;
}

const CZ_UPPER = 'ÁĚÍÉÓÚŮÝŽŠČŘĎŤŇ';
const CZ_LOWER = 'áěíéóúůýžščřďťň';
// "McEwan", "MacDonald", "O'Brien" too.
const NAME_WORD = new RegExp(
  `^(?:(?:Ma?c|O')?[A-Z${CZ_UPPER}][a-z${CZ_LOWER}']+(?:-[A-Z${CZ_UPPER}]?[a-z${CZ_LOWER}']+)*|[A-Z${CZ_UPPER}][A-Z${CZ_UPPER}'-]+|[A-Z${CZ_UPPER}]\\.)$`
);
// "Antoine de Saint-Exupéry", "Ludwig van Beethoven", "Gabriel García Márquez".
const NAME_PARTICLES = new Set(['de', 'da', 'di', 'du', 'del', 'della', 'der', 'den', 'van', 'von', 'le', 'la', 'y', 'ten', 'ter', 'dos', 'das', 'zu', 'af', 'bin', 'al', 'el']);

// "Terry Pratchett", "KAREL ČAPEK", "J. K. Rowling", "Pratchett & Gaiman"…:
// every part is 2–4 capitalized words. Titles almost always contain a
// lowercase word ("Bílá nemoc"), which keeps them out.
// OCR leaves stray digits/letters next to names ("VIKTOR DYK £0").
function stripStrayTokens(line: string): string {
  return line
    .split(/\s+/)
    .filter((w) => !/^\d+$/.test(w) && (w.length > 1 || /^[a-z]$/.test(w)))
    .join(' ');
}

// Common first names (folded), Czech and the languages most translated into
// Czech. A capitalised two-word line is as often a title ("VÁLKA MLOKY", "THE
// BLIND ASSASSIN") as a name; a name has a first name or an initial in it.
const FIRST_NAMES = new Set(
  [
    'aaron abigail adam adela agatha agnieszka alain alan albert alberto aldous aleksandr alena ales alessandro',
    'alexander alexandr alexandre alice alois alzbeta amanda amelie amos amy anders andre andrea andreas andrew',
    'andrzej angela ann anna anthony antoine anton antonie antonin antonio arkadij arkady arnaldur arnost arthur',
    'arturo ashley astrid attila austin banana barbara beatrix bedrich benjamin bernard bernd betty beverly',
    'bianca bill blanka bobby bohumil bohumila bohumir bohuslav boleslaw boris bozena brandon brenda brian',
    'brigitte brittany bruce bruno camilla carl carlo carlos carmen carol catherine charles charlotte chimamanda',
    'christa christian christina christine christophe christopher chuck claude colette colin colleen cormac',
    'cornelia cynthia czeslaw dale dalibor dan dana daniel daniela danielle dante david dean deborah delia denise',
    'dennis diana diane dieter dino dmitri dmitrij dmitry dominik donato donna doris dorothy douglas drahomira',
    'dylan eckhart eduard edward egon elena eliska elizabeth elsa ema emil emile emily emma enid eric erich erik',
    'erika ernest ethan eugene eva evelyn evgeny federico fedor ferdinand ferenc filip fjodor frances francesco',
    'francois francoise frank frantisek franz fredrik friedrich fyodor gabriel gary george georges gerhard',
    'gertrud gillian giovanni gisela giuseppe gloria grace gregory guillaume gunter gunther gustav gustave guy',
    'gyorgy hakan halina hana hannah hans harold harper harry haruki heather heinrich heinz helen helena helga',
    'helmut henning henry henryk herbert hermann honore horst hugh hugo hynek ian ilja ilse ilya imre inge ingrid',
    'irena isaac isaak isabel isabella italo iva ivan ivana jachym jack jacob jacqueline jacques jakub jakuba',
    'james jan jana jane jared jarmil jarmila jaromir jaroslav jaroslava jaroslaw jason javier jean jeff jeffrey',
    'jennifer jens jeremy jerry jerzy jesse jessica jevgenij jindrich jindriska jiri jirina jitka jo joan joanna',
    'jodi joe joel john johnny jojo jonas jonathan jordan jorge jose josef joseph joshua jostein joyce juan',
    'judith judy jules julia julie julio julius jurgen jurij jussi justin kamil kamila karel karen karin karl',
    'karolina katarzyna kate katerina katherine kathleen kathryn kazimierz kazuo keith kelly ken kenneth',
    'kenzaburo kevin khaled kimberly kjell klara klaus knut kristin kristyna krystof krzysztof kurt kvetoslav',
    'kyle ladislav larry lars laszlo laura lauren laurie lawrence lee lenka leonid leos lev lewis liane libor',
    'libuse linda lisa lise liza ljuba ljudmila louis lubomir lubos lucie lucinda ludmila ludvik luigi luis lukas',
    'magda magdalena maj malcolm malgorzata manfred marc marcel marco marek margaret marguerite maria marie',
    'marilyn marina mario mariusz mark marketa markus martha martin martina mary matej matthew maxim megan',
    'melissa michael michaela michail michal michel michelle miguel mika mike mikhail milada milan milena',
    'miroslav miroslava monika nancy natalia natalie nathan natsume neil niccolo nicholas nick nicole nikola',
    'nikolai nikolaj nils noah nora oldrich ole olga oliver olivia olivier ondrej orhan orson oscar ota otakar',
    'pablo pamela paolo patricia patrick patrik paul paula paulo pavel pavla per peter petr petra philip philippe',
    'pierre piotr premysl primo prokop rachel radek radka radovan rainer ralph ray raymond rebecca renata renate',
    'richard rick roald robert roberto roger romain roman ronald rose rostislav roy rudolf rudyard russell ruth',
    'ryan ryszard ryu sabine salman samantha samuel sandor sandra sara sarah sarka scott sean sebastian selma',
    'sergei sergej sharon shirley silvie simona simone slawomir sona sophia stanislav stanislava stanislaw stefan',
    'stephanie stephen stephenie steven stieg susan suzanne svatopluk sven tadeusz tatjana teresa tereza terry',
    'tess thomas timothy tom tomas toni tove tyler umberto ursula uwe vaclav valentin vasilij vera veronica',
    'veronika victor victoria viera viktor vilem vincenc vincent virginia vit vitezslav vladimir vladimira',
    'vladislav vlasta vlastimil vojtech vratislav walter wayne werner wilhelm william wislawa witold wojciech',
    'wolfgang yasunari yukio yuri yuval zachary zbigniew zbynek zdenek zdenka zikmund zuzana',
  ]
    .join(' ')
    .split(' ')
);

// A first name, allowing one misread letter in longer ones ("Kamel" for Karel).
const firstNameMemo = new Map<string, boolean>();
function isFirstName(word: string): boolean {
  const folded = foldText(word);
  if (FIRST_NAMES.has(folded)) return true;
  // "Jean-Paul", "Anne-Marie"
  if (folded.includes(' ')) return folded.split(' ').some((part) => FIRST_NAMES.has(part));
  if (folded.length < 5) return false;
  let known = firstNameMemo.get(folded);
  if (known === undefined) {
    known = false;
    for (const name of FIRST_NAMES) {
      if (Math.abs(name.length - folded.length) <= 1 && withinEditDistance(name, folded, 1)) {
        known = true;
        break;
      }
    }
    if (firstNameMemo.size > 5000) firstNameMemo.clear();
    firstNameMemo.set(folded, known);
  }
  return known;
}

export function looksLikePersonName(line: string): boolean {
  const parts = stripStrayTokens(line)
    .split(/\s*(?:,|&|\s+a\s+|\s+and\s+|\s+und\s+)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const words = part.split(/\s+/).filter((w) => !NAME_PARTICLES.has(w.toLowerCase()));
    if (words.length < 2 || words.length > 4 || !words.every((w) => NAME_WORD.test(w))) return false;
    return words.some((w) => /\.$/.test(w) || isFirstName(w));
  });
}

// Work out which text on a cover is the title and which the author. On a
// cover the title is set in the biggest type, wherever it is — the author is
// often printed *above* it, which made "first line = title" pick the author.
// Without line sizes (typed queries) fall back to "a name-shaped line is the
// author".
export function guessCoverParts(lines: string[], layout?: OcrLine[]): CoverGuess {
  const sized = (layout || [])
    .map((l) => ({ text: cleanLines(l.text)[0] || '', height: l.height }))
    .filter((l) => l.text && l.height > 0);

  if (sized.length > 0) {
    const tallest = Math.max(...sized.map((l) => l.height));
    let titleLines = sized.filter((l) => l.height >= tallest * 0.8);
    // An author name set bigger than the title (common on bestsellers): use
    // the biggest line that is not a name as the title instead. OCR often
    // splits a big name into one line per word ("ROALD" / "DAHL").
    const isName = (group: typeof sized) =>
      group.every((l) => looksLikePersonName(l.text)) || looksLikePersonName(group.map((l) => l.text).join(' '));
    const nameOf = (group: typeof sized) =>
      group.every((l) => looksLikePersonName(l.text))
        ? group.map((l) => stripStrayTokens(l.text)).join(', ')
        : stripStrayTokens(group.map((l) => l.text).join(' '));
    let nameLines: typeof sized = [];
    if (isName(titleLines)) {
      nameLines = titleLines;
      const others = sized.filter((l) => !nameLines.includes(l) && !looksLikePersonName(l.text) && l.height >= tallest * 0.45);
      if (others.length === 0) {
        // Only the author's name was legible: say so instead of searching
        // for it as a title (which finds books *about* the author).
        return { title: '', author: nameOf(nameLines) };
      }
      const nextTallest = Math.max(...others.map((l) => l.height));
      titleLines = others.filter((l) => l.height >= nextTallest * 0.8);
    }
    const title = titleLines.map((l) => l.text).join(' ');
    const author = [
      ...(nameLines.length ? [nameOf(nameLines)] : []),
      ...sized.filter((l) => !titleLines.includes(l) && !nameLines.includes(l) && looksLikePersonName(l.text)).map((l) => stripStrayTokens(l.text)),
    ].join(', ');
    return { title, author };
  }

  const nameIndex = lines.slice(0, 4).findIndex(looksLikePersonName);
  const titleLine = lines.find((l, i) => i !== nameIndex && !looksLikePersonName(l)) || lines[0] || '';
  return { title: titleLine, author: nameIndex >= 0 ? stripStrayTokens(lines[nameIndex]) : '' };
}

// Two consecutive words of one of `names` inside the title ("michajlovic
// dostojevskij", "paulo coelho"), allowing a misread letter in long words.
function titleHasFullName(title: string, names: string[]): boolean {
  const titleWords = foldText(title).split(' ');
  const same = (a: string, b: string) => a === b || (a.length >= 5 && withinEditDistance(a, b, 1));
  return names.some((name) => {
    const words = foldText(name)
      .split(' ')
      .filter((w) => w.length >= 3);
    for (let i = 0; i + 1 < words.length; i++) {
      for (let j = 0; j + 1 < titleWords.length; j++) {
        if (same(titleWords[j], words[i]) && same(titleWords[j + 1], words[i + 1])) return true;
      }
    }
    return false;
  });
}

const coverNamesMemo = new Map<string, string[]>();
function coverNamesOf(ocrText: string, guess?: CoverGuess): string[] {
  const key = `${guess?.author || ''}\u0000${ocrText}`;
  let names = coverNamesMemo.get(key);
  if (!names) {
    names = coverNames(cleanLines(ocrText), guess);
    if (coverNamesMemo.size >= 8) coverNamesMemo.delete(coverNamesMemo.keys().next().value!);
    coverNamesMemo.set(key, names);
  }
  return names;
}

// The main title read as one line of its own ("VÁLKA S MLOKY 7"): a line
// that starts with all of its words, in order.
function titleOnOwnLine(title: string, ocrText: string): boolean {
  const main = foldText(mainTitle(title));
  if (main.length < 4) return false;
  return cleanLines(ocrText).some((line) => {
    const folded = foldText(line);
    return folded === main || folded.startsWith(`${main} `);
  });
}

// relevanceScore plus what the cover layout says: an exact title match and
// the right author win; a record that merely *mentions* the author in its
// title (a theatre programme "Karel Čapek: Bílá nemoc", an article) loses,
// as do titles with extra words the cover doesn't have ("… CD 2").
export function scoreCandidate(result: BookSearchResult, ocrText: string, guess?: CoverGuess): number {
  let score = relevanceScore(result, ocrText);
  if (score === 0) return 0;
  const ocrWords = ocrWordSet(ocrText);

  // A title that is only a person's name ("Murakami" by Takashi Murakami,
  // "Karel Čapek", "Erich Maria Remarque") is a book or poster *about* the
  // author whose name is on the cover, not the book being scanned — unless
  // the cover's title line says exactly that.
  const main = mainTitleWords(result.title);
  const exactTitle = !!guess?.title && foldText(mainTitle(result.title)) === foldText(guess.title);
  const ownAuthorWords = new Set(significantWords(result.author));
  // Declined names count too: "Banánové rybičky Haliny Pawlovské" by Halina
  // Pawlowská is a title made of her name as far as the cover is concerned.
  const isOwnAuthorWord = (w: string) => [...ownAuthorWords].some((a) => nearWord(w, a));
  if (main.every(isOwnAuthorWord)) return 0;
  const nameTitle = looksLikePersonName(mainTitle(result.title).replace(/[[\]]/g, '').replace(/[\s.,]+$/, ''));
  // "Iva Pekárková." with no author: a personal bibliography, an exhibition.
  if (nameTitle && !result.author.trim()) return 0;
  if (!exactTitle && nameTitle) score -= 20;
  // "Michaela Klevisová, Čekání na kocoura." with no author: a review of the
  // book in a journal, not the book.
  const leadingName = /^([^,:]+)[,:]/.exec(result.title)?.[1];
  if (leadingName && !result.author.trim() && looksLikePersonName(leadingName)) score -= 15;
  // "Formanová, Martina : Nevěra po americku" by a critic, "Jáchym Topol:
  // Sestra (1994)" (an essay), "[Milan Kundera]": part of the title is the
  // name printed on the cover but the record's author is someone else.
  const namesOnCover = coverNamesOf(ocrText, guess);
  const nameWords = new Set(namesOnCover.flatMap((n) => significantWords(n)));
  // Only a capitalised segment counts: "Válka s mloky" is a title even when
  // the cover prints it in capitals that look like a name.
  // A record whose own author is on the cover is the book, not one about
  // someone: English titles in capitals ("THE BLIND ASSASSIN") look like
  // names too.
  const resultAuthor = significantWords(result.author);
  const ownAuthorOnCover = authorOnCoverFor(result, ocrWords);
  const aboutSomeoneOnCover =
    !ownAuthorOnCover &&
    result.title
      .split(/[:;=[\],]/)
      .filter((part) => part.trim() && part.trim().split(/[\s,]+/).every((w) => !/^\p{Ll}/u.test(w) || NAME_PARTICLES.has(w)))
      .map((part) => significantWords(part))
      .some((part) => part.length > 0 && part.every((w) => nameWords.has(w)) && !part.some((w) => ownAuthorWords.has(w)));
  if (aboutSomeoneOnCover) return 0;
  // A title that carries a person's full name next to other words —
  // "Fjodor Michajlovič Dostojevskij, Běsi" (a theatre programme), "Paulo
  // Coelho: Zpověď poutníka" (interviews) — is about the author or an
  // adaptation, rarely the book the cover shows.
  // With the record's own author on the cover, only that name counts: the
  // other "names" may be an all-caps title line ("THE BLIND ASSASSIN").
  const fullNames = ownAuthorOnCover ? [result.author] : namesOnCover;
  if (!exactTitle && significantWords(result.title).length > 2 && titleHasFullName(result.title, fullNames)) score -= 40;

  if (exactTitle) score += 25;
  else if (titleOnOwnLine(result.title, ocrText)) score += 15;
  if (guess?.author) {
    // The guess takes any capitalised line for a name, all-caps titles too
    // ("VÁLKA S MLOKY", "THE BLIND ASSASSIN"). When the record's own author
    // is on the cover, only that name is the author part; otherwise the
    // guessed names are, so a record named after them (a book *about* the
    // author on the cover) has no title words left and loses.
    const authorWords = ownAuthorOnCover ? resultAuthor : significantWords(guess.author);
    // Declined forms count in the title proper ("Banánové rybičky Haliny
    // Pawlovské", "Setkání s Michaelou"), not in a subtitle that quotes the
    // author ("soubor citátů z Raymonda Chandlera").
    const properWords = new Set(significantWords(titleProper(result.title)));
    const fromAuthor = (w: string) => authorWords.includes(w) || (properWords.has(w) && authorWords.some((a) => nearWord(w, a)));
    const titleWordsFromAuthor = significantWords(result.title).filter(fromAuthor);
    const titleWordsFromCover = significantWords(titleProper(result.title)).filter((w) => !fromAuthor(w) && ocrWords.has(w));
    if (titleWordsFromCover.length === 0) return 0;
    score -= titleWordsFromAuthor.length * 10;
    if (ownAuthorOnCover) score += 15;
    else if (titleWordsFromAuthor.length > 0) score -= 25;
  } else if (ownAuthorOnCover) {
    score += 15;
  }
  if (result.isbn) score += 5;
  // A camera sees a printed book, not its audiobook ("Lichožrouti :
  // nahrávka vznikla podle knihy…").
  if (NOT_A_BOOK.test(foldText(result.title))) score -= 15;
  const extraWords = significantWords(result.title).filter((w) => !ocrWords.has(w)).length;
  score -= Math.min(extraWords, 5) * 2;
  return Math.max(score, 1) + tieBreak(result.title, ocrText);
}

const NOT_A_BOOK = /\b(?:nahravka|audiokniha|zvukovy zaznam|mluvene slovo|cd|mp3|dvd)\b/;

// Lowercase words of the cover with their accents, for telling editions
// apart that folding makes equal.
const accentedMemo = new Map<string, string[]>();
function accentedWords(ocrText: string): string[] {
  let words = accentedMemo.get(ocrText);
  if (!words) {
    words = [...new Set(ocrText.toLowerCase().match(new RegExp(`[a-z${CZ_LOWER}]{3,}`, 'g')) || [])];
    if (accentedMemo.size >= 8) accentedMemo.delete(accentedMemo.keys().next().value!);
    accentedMemo.set(ocrText, words);
  }
  return words;
}

// Under one point, so it only decides between records the score ties: the
// Czech "Vyhnání Gerty Schnirch" over the Slovak "Vyhnanie…" when the cover
// reads "yhnání", "Rock mého života" over "Měsíc mého života" for "RUCK".
// Title words read with their accents count most, a letter off half.
function tieBreak(title: string, ocrText: string): number {
  const cover = accentedWords(ocrText);
  let bonus = 0;
  for (const word of new Set(title.toLowerCase().match(new RegExp(`[a-z${CZ_LOWER}]{3,}`, 'g')) || [])) {
    if (cover.includes(word)) bonus += 0.1;
    else if (word.length >= 4 && cover.some((w) => Math.abs(w.length - word.length) <= 1 && withinEditDistance(w, word, 1))) bonus += 0.05;
  }
  return Math.min(bonus, 0.9);
}

// Cover lines that name other books or other people than the author: blurbs
// ("Author of The Handmaid's Tale", "autor bestselleru Metro 2033"),
// marketing ("NOW A MAJOR MOTION PICTURE", "NEW YORK TIMES BESTSELLER"),
// credits ("illustrated by Quentin Blake", "přeložila …") and a library's
// ownership stamp ("Městská knihovna v Praze"), common on borrowed books.
// Tested against folded lines (lowercase, no accents: OCR drops them anyway).
// A series ("ZE SÉRIE PÁN MODRÉHO MEČE", "autorka úspěšné série Divergence")
// or the novel a film or comic is based on names another book too; a school
// library's stamp is on nearly every book a school lends.
const BLURB_LINE = new RegExp(
  `\\b(?:${[
    'author of', 'bestsell', 'from the author', 'autor(?:ka|ky|a|u|em|ovi)?\\b', 'illustrated by', 'translated by',
    'edited by', 'introduction by', 'foreword by', 'ilustroval[a]?\\b', 'ilustrace\\b', 'prelozil[a]?\\b', 'new york times',
    'sunday times', 'motion picture', 'million copies', 'milion(?:u)? (?:prodanych|vytisku|ctenaru)', 'netflix',
    'now a (?:film|movie|series|tv)', 'winner of', 'booker prize', 'nobel prize', 'nobelov[ay]? cen', 'nositel(?:ka|e)? ',
    'laureat', 'ze serie\\b', 'serie\\b', 'z cyklu\\b',
    'podle (?:romanu|knihy|predlohy|skutecn)', 'novy film\\b', 'do kin\\b', 'century fox', 'warner bros',
    '(?:mestska|mistni|krajska|narodni|vedecka|obecni|zemska|statni|skolni|univerzitni|studijni|okresni|lidova|verejna|ustredni|zakovska|ucitelska) knihovn',
    'knihovna (?:v|mesta|zs|gymnazia|skoly)\\b', 'zakladni skola', 'gymnazium', 'inventarni cislo', 'nakladatelstvi',
  ].join('|')})`
);
// A blurb line that breaks off mid-phrase ("… AUTHOR OF", "OD AUTORKY
// BESTSELLERU") continues on the next line, which is just as misleading.
const BLURB_CONTINUES = /\b(?:of|the|by|bestselleru|autor(?:a|ky)|knihy|romanu|serie)$/;

// Publishers' names and logos ("KNIŽNÍ KLUB", "Větrné mlýny", "MOTTO"), on
// nearly every cover and never its title: a name of several words is cut out
// of the line, a one-word name only when it is the whole line.
const looseLetters: Record<string, string> = { a: '[aá]', c: '[cč]', d: '[dď]', e: '[eéě]', i: '[ií]', n: '[nň]', o: '[oó]', r: '[rř]', s: '[sš]', t: '[tť]', u: '[uúů]', y: '[yý]', z: '[zž]' };
// (No lookbehind: older iPhones' Safari cannot parse it.)
const PUBLISHER_PHRASE = new RegExp(
  `(^|[^\\p{L}])(?:${['knizni klub', 'reader.?s digest', 'vetrne mlyny', 'mlada fronta', 'kniha zlin', 'euromedia group', 'albatros media']
    .map((p) => p.replace(/[a-z]/g, (ch) => looseLetters[ch] || ch).replace(/ /g, '\\s+'))
    .join('|')})(?![\\p{L}])`,
  'giu'
);
const PUBLISHER_LINE = new Set([
  'albatros', 'odeon', 'paseka', 'torst', 'motto', 'kalibr', 'jota', 'akcent', 'pikola', 'prodos', 'euromedia', 'grada', 'portal',
  'academia', 'egmont', 'baronet', 'cooboo', 'slovart', 'alpress', 'dokoran', 'cpress', 'rozrazil', 'host', 'computer press',
]);

// Which lines are worth reading: not blurbs (nor the line a blurb breaks off
// onto) and not a bare publisher's name.
function keptLines(lines: string[]): boolean[] {
  let skipNext = false;
  return lines.map((line) => {
    const folded = foldText(line);
    if (!folded) return true;
    if (skipNext) {
      skipNext = false;
      if (folded.split(' ').length <= 6) return false;
    }
    if (BLURB_LINE.test(folded)) {
      skipNext = BLURB_CONTINUES.test(folded);
      return false;
    }
    return !PUBLISHER_LINE.has(folded);
  });
}

// The OCR text without blurbs and publishers' names.
function withoutBlurbs(text: string): string {
  const lines = text.split('\n');
  const keep = keptLines(lines);
  return lines
    .filter((_, i) => keep[i])
    .map((line) => line.replace(PUBLISHER_PHRASE, '$1 '))
    .join('\n');
}

// Names printed on the cover: the guessed author plus any other name-shaped
// line (the guess can mistake the author for the title and vice versa).
function coverNames(lines: string[], guess?: CoverGuess): string[] {
  const names = [
    ...(guess?.author ? guess.author.split(/\s*,\s*/) : []),
    ...lines.filter(looksLikePersonName).map(stripStrayTokens),
  ];
  const seen = new Set<string>();
  return names.filter((n) => {
    const key = foldText(n);
    if (key.length < 5 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// One OCR reading of a cover photo: one preprocessing pass, its text and
// line sizes.
export interface OcrPass {
  text: string;
  layout?: OcrLine[];
}

export interface TextResolution {
  result: BookSearchResult;
  confident: boolean;
  rawText: string;
  alternatives?: BookSearchResult[];
  // How well the best catalog hit explains the cover, and how far ahead of
  // the best hit for a different book it is.
  score?: number;
  margin?: number;
  // Not confident: the best catalog hit anyway, if there was one.
  candidate?: BookSearchResult;
}

interface CoverEvidence {
  rawText: string;
  // All passes minus blurb lines ("Author of The Handmaid's Tale", "autor
  // bestselleru Metro 2033"): other books named there must not be taken
  // for this one.
  scoringText: string;
  lines: string[];
  guess?: CoverGuess;
  titleGuesses: string[];
  names: string[];
  // Trusted words for OR queries (see searchWords).
  words: string[];
}

const uniqueByFold = (values: string[]) => {
  const seen = new Set<string>();
  return values.filter((v) => {
    const key = foldText(v);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// Pool what every pass read. Each pass reads different words (the negative
// gets light-on-dark type, the small copy the big title, the full size the
// author), so together they explain far more of the cover than any one does.
function gatherEvidence(passes: OcrPass[]): CoverEvidence {
  const rawText = passes
    .map((p) => p.text)
    .filter((t) => t && t.trim())
    .join('\n');
  // Blurbs name other books and people, publishers' logos are no title:
  // neither is searched for, guessed as the title or scored.
  const read: OcrPass[] = passes.map((p) => {
    const keep = p.layout ? keptLines(p.layout.map((l) => l.text)) : [];
    return {
      text: withoutBlurbs(p.text || ''),
      layout: p.layout?.filter((_, i) => keep[i]).map((l) => ({ ...l, text: l.text.replace(PUBLISHER_PHRASE, '$1 ') })),
    };
  });
  const lines = uniqueByFold(read.flatMap((p) => cleanLines(p.text)));
  // The title is the biggest type within one pass, so guess per pass.
  const guesses = read
    .map((p) => {
      const passLines = cleanLines(p.text);
      return passLines.length ? guessCoverParts(passLines, p.layout) : null;
    })
    .filter((g): g is CoverGuess => g !== null);
  const titleGuesses = uniqueByFold(guesses.map((g) => g.title));
  const authors = uniqueByFold(guesses.flatMap((g) => (g.author ? g.author.split(/\s*,\s*/) : [])));
  const guess = guesses.length ? { title: titleGuesses[0] || '', author: authors.join(', ') } : undefined;
  const scoringText = read.map((p) => p.text).join('\n');
  const names = coverNames(lines, guess);
  return { rawText, scoringText, lines, guess, titleGuesses, names, words: searchWords(read, titleGuesses, names) };
}

// Folded tokens that look like words, not OCR debris ("rnrn", "vwv", "tsxq").
function looksLikeWord(word: string): boolean {
  return (
    /^[a-z]{3,}$/.test(word) &&
    /[aeiouy]/.test(word) &&
    !/(.)\1\1/.test(word) &&
    !/[^aeiouy]{5}/.test(word) &&
    !QUERY_OPERATORS.has(word)
  );
}

const QUERY_OPERATORS = new Set(['and', 'not', 'or', 'to']);

// Words to search the catalog for, most trustworthy first: read by several
// passes (debris rarely repeats), part of the guessed title or a name line,
// and long.
function searchWords(passes: OcrPass[], titleGuesses: string[], names: string[]): string[] {
  const seenIn = new Map<string, number>();
  for (const p of passes) for (const w of new Set(significantWords(p.text || ''))) seenIn.set(w, (seenIn.get(w) || 0) + 1);
  const titleWords = new Set(titleGuesses.flatMap((t) => significantWords(t)));
  const nameWords = new Set(names.flatMap((n) => significantWords(n)));
  return [...seenIn]
    .filter(([w]) => looksLikeWord(w))
    .map(([w, count]) => ({
      w,
      rank: (count / passes.length) * 3 + (titleWords.has(w) ? 2 : 0) + (nameWords.has(w) ? 1.5 : 0) + Math.min(w.length, 10) / 5,
    }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 8)
    .map((x) => x.w);
}

// The catalog joins the words of a query with AND, so a single misread word
// ("Saturnin xyzqw") finds nothing. This query joins words with OR and lets
// fuzzy matching absorb a letter or two of OCR error ("wiebzmin~2" finds
// "Wiedźmin"); the catalog ranks records matching most words first. Only on
// the title index: fuzzy terms over all fields take the catalog 10+ s.
function orQuery(words: string[]): string {
  return words
    .slice(0, 6)
    .map((w) => (w.length >= 8 ? `${w}~2` : w.length >= 5 ? `${w}~1` : w))
    .join(' OR ');
}

type CatalogSearch = (query: string) => Promise<BookSearchResult[]>;

// Enough for the last pass, not to stop the passes early.
const UNIQUE_TITLE_SCORE = 30;

function uniqueTitleMatch(title: string, candidates: BookSearchResult[]): BookSearchResult | null {
  const wanted = foldText(title);
  if (wanted.length < 5 || wanted.includes(' ') || !looksLikeWord(wanted)) return null;
  const same = candidates.filter((c) => foldText(mainTitle(c.title)) === wanted && c.author);
  // Distinct records (editions), not the same record returned by two queries.
  const editions = new Set(same.map((c) => `${c.isbn}|${c.publishedYear}|${c.publisher}`));
  const surnames = new Set(same.map((c) => surnameKey(c.author)));
  return editions.size >= 2 && surnames.size === 1 ? same.find((c) => c.isbn) || same[0] : null;
}

// One author however the catalog writes the name: "Kate Morton" and
// "Mortonová Kate" too.
function surnameKey(author: string): string {
  const surname = surnameOf(author);
  return surname.length > 5 ? surname.replace(/ova$/, '') : surname;
}

// Records of one title by one author are one book, held by many libraries.
const bookKey = (r: BookSearchResult) => `${foldText(mainTitle(r.title))}|${surnameKey(r.author)}`;

// Editions of one work: one author, and (nearly) the words of the shorter
// title in the longer one, give or take a letter of a translation ("Vyhnání"
// / "Vyhnanie Gerty Schnirch", "Letter to father" / "Letter to his father",
// "Thorovo kladivo" / "Magnus Chase a bohové Ásgardu. Thorovo kladivo").
// Volume numbers must agree. Such a runner-up does not make the best hit
// doubtful.
// Co-authors printed on the cover count as one author: "Krtek a paraplíčko"
// is catalogued under Zdeněk Miler and under Hana Doskočilová.
function sameWork(a: BookSearchResult, b: BookSearchResult, onCover: (r: BookSearchResult) => boolean): boolean {
  const [ta, tb] = [titleProper(a.title), titleProper(b.title)];
  const coAuthors = foldText(ta) === foldText(tb) && onCover(a) && onCover(b);
  if (!coAuthors && !sameAuthor(a.author, b.author)) return false;
  if (volumeNumbers(ta) !== volumeNumbers(tb)) return false;
  // A bilingual edition lists its titles in either order ("What's so special
  // about Christmas, anyway? = Něco na těch Vánocích být musí").
  return wordsAgree(significantWords(ta), significantWords(tb)) || wordsAgree(significantWords(a.title), significantWords(b.title));
}

// Most of the words of the shorter list in the longer one.
function wordsAgree(wa: string[], wb: string[]): boolean {
  const [small, large] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (!small.length) return false;
  return small.filter((w) => large.some((x) => nearWord(w, x))).length / small.length >= 0.8;
}

// Digits and Roman numerals of two letters or more ("Prokletí legendy II";
// a lone "v" or "i" is a Czech word).
const volumeNumbers = (title: string) =>
  foldText(title)
    .split(' ')
    .filter((w) => /^\d+$/.test(w) || /^(?:ii|iii|iv|vi|vii|viii|ix|xi|xii|xiii)$/.test(w))
    .join(' ');

// The catalog writes one author many ways ("Margaret Atwood", "Atwood,
// Margaret Eleanor, 1939-", "Margaret Eleanor, 1939- Atwood", "Mortonová
// Kate"): records agree on a name word that is not a common first name.
function sameAuthor(a: string, b: string): boolean {
  const words = (author: string) =>
    significantWords(author)
      .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !isCommonFirstName(w))
      .map((w) => (w.length > 5 ? w.replace(/ova$/, '') : w));
  const wb = new Set(words(b));
  return words(a).some((w) => wb.has(w)) || (!a.trim() && !b.trim());
}



// Searches run in stages, each stage's queries in parallel; recognition stops
// once a hit explains the cover well. First the guessed title (title index,
// so author interviews and reviews don't crowd it out) and the author's books
// (the name is usually the best-read text on a cover even when the title is
// stylised: the title words then pick the right book), then looser full-text
// queries, then the international catalogs.
function planSearches(evidence: CoverEvidence): Array<Array<[string, CatalogSearch]>> {
  const { lines, guess } = evidence;
  const titleSearch: CatalogSearch = (q) => searchKnihovnyCzText(q, { type: 'Title', limit: 10 });
  const authorSearch: CatalogSearch = (q) => searchKnihovnyCzText(q, { type: 'Author', limit: 50 });
  const titleWordSearch: CatalogSearch = (q) => searchKnihovnyCzText(q, { type: 'Title', limit: 30 });
  const anyFieldSearch: CatalogSearch = (q) => searchKnihovnyCzText(q, { type: 'AllFields', limit: 20 });
  const textQueries = buildTextQueries(lines);
  const titleAndAuthor = guess?.title && guess.author ? `${guess.title} ${guess.author}` : '';
  const [w1, w2, w3] = evidence.words;
  // Two trusted words that must both appear (title + author, in any field):
  // cheap and precise when both were read right.
  const pairs = [w1 && w2 ? `${w1} ${w2}` : '', w1 && w3 ? `${w1} ${w3}` : '', w2 && w3 ? `${w2} ${w3}` : ''];
  return [
    [
      ...(evidence.words.length ? [[orQuery(evidence.words), titleWordSearch] as [string, CatalogSearch]] : []),
      ...evidence.names.slice(0, 1).map((n): [string, CatalogSearch] => [n, authorSearch]),
      ...evidence.titleGuesses.slice(0, 1).map((t): [string, CatalogSearch] => [t, titleSearch]),
    ],
    [
      ...evidence.names.slice(1, 2).map((n): [string, CatalogSearch] => [n, authorSearch]),
      ...pairs.filter(Boolean).map((q): [string, CatalogSearch] => [q, anyFieldSearch]),
      ...textQueries.slice(0, 2).map((q): [string, CatalogSearch] => [q, searchKnihovnyCzText]),
    ],
    [
      ...(titleAndAuthor ? [[titleAndAuthor, searchOpenLibrary] as [string, CatalogSearch]] : []),
      ...textQueries.slice(0, 3).map((q): [string, CatalogSearch] => [q, searchOpenLibrary]),
      ...(titleAndAuthor ? [[titleAndAuthor, searchGoogleBooks] as [string, CatalogSearch]] : []),
      ...textQueries.slice(0, 2).map((q): [string, CatalogSearch] => [q, searchGoogleBooks]),
    ],
  ].map((stage) => stage.filter(([q]) => q && q.trim().length > 2));
}

// Resolve a book from already-extracted OCR/typed text, trying ISBN lookups
// first and falling back to progressively looser title/author text search.
// Shared by both the server OCR route and the client-side OCR path so the
// two never drift out of sync with each other again.
export async function resolveBookFromText(extractedText: string, imageFallback?: string, layout?: OcrLine[]): Promise<TextResolution> {
  return resolveBookFromPasses([{ text: extractedText, layout }], imageFallback);
}

// When a catalog hit counts as the answer. While more OCR passes are to come,
// only a convincing hit that clearly beats the next-best book; after the last
// pass a looser one. On the benchmark's 1825 covers (bench/README.md):
// 53–67 % right and 7–8 % wrong, with another 2–3 % offered as a guess to
// check; "take the best hit after the first pass that has one" was 51 % right
// and 27 % wrong.
const CONFIDENT_SCORE = 40;
const CONFIDENT_LEAD = 8;
const LAST_PASS_SCORE = 25;
// Two different books the cover explains (nearly) equally well are a guess
// for the user to check, not an answer: below this lead wrong answers
// outnumbered right ones on the benchmark.
const LAST_PASS_LEAD = 5;

// Same for several OCR passes of one photo, read together. `lastPass`: no
// more passes are coming, so accept a weaker hit and also ask Open Library
// and Google Books (slow, and rarely the answer for a Czech book).
export async function resolveBookFromPasses(
  passes: OcrPass[],
  imageFallback?: string,
  { lastPass = true }: { lastPass?: boolean } = {}
): Promise<TextResolution> {
  const international = lastPass;
  const evidence = gatherEvidence(passes);
  const { rawText, scoringText, guess } = evidence;
  const isbn = passes.map((p) => extractISBN(p.text || '') || codeFromQuery(p.text || '')).find(Boolean) || null;

  if (isbn) {
    const byCode = await lookupBooksByISBN(isbn);
    if (byCode.length > 0) {
      return {
        result: { ...byCode[0], coverUrl: byCode[0].coverUrl || imageFallback || '' },
        confident: true,
        rawText,
        alternatives: byCode.length > 1 ? byCode : undefined,
      };
    }
  }

  const stages = planSearches(evidence).slice(0, international ? undefined : 2);
  // Stop searching once a hit explains the cover well: an exact title match
  // (+25) on top of the title words, and never below what counts as an answer.
  const goodEnough = Math.max(guess?.title ? 45 : 23, lastPass ? LAST_PASS_SCORE : CONFIDENT_SCORE);

  // Best score per distinct book (records of one title by one author are
  // the same book held by different libraries).
  const scored = new Map<string, { result: BookSearchResult; score: number }>();
  const ranked = () => [...scored.values()].sort((a, b) => b.score - a.score);
  const retrieved: BookSearchResult[] = [];
  for (const stage of stages) {
    if (!stage.length) continue;
    const lists = await Promise.all(stage.map(([query, run]) => run(query).catch(() => [] as BookSearchResult[])));
    retrieved.push(...lists.flat());
    for (const candidate of lists.flat()) {
      const score = scoreCandidate(candidate, scoringText, guess);
      if (score <= 0) continue;
      const key = bookKey(candidate);
      const known = scored.get(key);
      if (!known || score > known.score) scored.set(key, { result: candidate, score });
    }
    const [top] = ranked();
    if (top && top.score >= goodEnough) break;
  }

  // A one-word title in the biggest type with no legible author ("Saturnin")
  // is too weak on its own — unless every catalog record of exactly that
  // title is by one author, i.e. the title is unique.
  if (!scored.size && guess?.title) {
    const unique = uniqueTitleMatch(guess.title, retrieved);
    if (unique) scored.set('unique', { result: unique, score: UNIQUE_TITLE_SCORE });
  }

  const list = ranked();
  const best = list[0];
  const coverWords = ocrWordSet(scoringText);
  const onCover = (r: BookSearchResult) => authorOnCoverFor(r, coverWords);
  const runnerUp = best && list.find((c) => c !== best && !sameWork(c.result, best.result, onCover));
  const margin = best ? best.score - (runnerUp?.score ?? 0) : 0;
  const convincing =
    best && (lastPass ? best.score >= LAST_PASS_SCORE && margin >= LAST_PASS_LEAD : best.score >= CONFIDENT_SCORE && margin >= CONFIDENT_LEAD);
  if (best && convincing) {
    return {
      result: {
        ...best.result,
        isbn: best.result.isbn || isbn || '',
        coverUrl: best.result.coverUrl || imageFallback || '',
      },
      confident: true,
      rawText,
      score: best.score,
      margin,
    };
  }

  // No catalog match found — return whatever OCR captured as a low-confidence
  // starting point for manual editing, clearly flagged via `confident: false`.
  return {
    result: {
      title: guess?.title || UNRECOGNIZED_TITLE,
      author: guess?.author || '',
      genre: '',
      publisher: '',
      publishedYear: '',
      edition: '',
      pageCount: null,
      isbn: isbn || '',
      description: rawText,
      coverUrl: imageFallback || '',
    },
    confident: false,
    rawText,
    score: best?.score ?? 0,
    margin,
    candidate: best?.result,
  };
}

// Diagnostics for the benchmark (bench/explain.mjs): every candidate every
// planned search returns, with its score, without stopping early.
export async function explainCoverMatch(passes: OcrPass[]) {
  const evidence = gatherEvidence(passes);
  const candidates: Array<{ query: string; result: BookSearchResult; score: number; relevant: boolean }> = [];
  for (const stage of planSearches(evidence)) {
    const lists = await Promise.all(stage.map(([query, run]) => run(query).catch(() => [] as BookSearchResult[])));
    lists.forEach((list, i) => {
      for (const result of list) {
        candidates.push({
          query: stage[i][0],
          result,
          score: scoreCandidate(result, evidence.scoringText, evidence.guess),
          relevant: isRelevantMatch(result, evidence.scoringText),
        });
      }
    });
  }
  return { evidence, candidates };
}

export interface BarcodeResolution {
  result: BookSearchResult;
  confident: boolean;
  alternatives?: BookSearchResult[];
}

// Resolve a decoded barcode. Codes failing the checksum (misreads, library
// stickers, CODE_128 shelf labels) return null so the scanner keeps looking
// instead of opening the form with garbage; a valid code the catalogs don't
// know still opens the form with just the ISBN filled in.
export async function resolveBookFromBarcode(text: string): Promise<BarcodeResolution | null> {
  const validation = validateISBNInput(text);
  if (!validation?.valid) return null;
  const found = await lookupBooksByISBN(validation.code);
  if (found.length > 0) {
    return { result: found[0], confident: true, alternatives: found.length > 1 ? found : undefined };
  }
  return {
    result: {
      title: '',
      author: '',
      genre: '',
      publisher: '',
      publishedYear: '',
      edition: '',
      pageCount: null,
      isbn: validation.code,
      description: '',
      coverUrl: '',
    },
    confident: false,
  };
}

// Flatten Tesseract's block → paragraph → line tree into lines with their
// letter height (bounding box), which guessCoverParts uses to find the title.
export function ocrLinesFromBlocks(
  blocks: Array<{ paragraphs: Array<{ lines: Array<{ text: string; bbox: { y0: number; y1: number } }> }> }> | null | undefined
): OcrLine[] {
  return (blocks || []).flatMap((b) =>
    b.paragraphs.flatMap((p) => p.lines.map((l) => ({ text: l.text.trim(), height: l.bbox.y1 - l.bbox.y0 })))
  );
}

// OCR one image (a preprocessing pass of the cover photo) on the shared
// client-side worker. An empty reading on failure, so the caller can go on
// with the other passes.
export async function recognizeImage(image: string): Promise<OcrPass> {
  try {
    const worker = await getOcrWorker();
    const ret = await worker.recognize(image, {}, { text: true, blocks: true });
    return { text: ret.data.text, layout: ocrLinesFromBlocks(ret.data.blocks) };
  } catch (err) {
    console.error('Client OCR error:', err);
    return { text: '' };
  }
}

// Perform client-side OCR on image string or process direct text query
export async function processImageOrQuery(input: {
  image?: string;
  query?: string;
}): Promise<{ result: BookSearchResult; confident: boolean; rawText?: string; alternatives?: BookSearchResult[] }> {
  if (input.query) return resolveBookFromText(input.query);
  if (input.image) return resolveBookFromPasses([await recognizeImage(input.image)], input.image);
  return resolveBookFromText('');
}
