// Is a recognized book the dataset's book? Catalog records of one book differ
// in how they order series and volume ("Hunger games. 1, Aréna smrti" vs
// "Hunger games Aréna smrti", "Císař táhne do války : v tajných službách Otce
// vlasti" vs "V tajných službách Otce vlasti. Císař táhne do války"), so
// besides an equal ISBN or main title, nearly the same words count — but a
// different volume of a series ("… Mockingjay" vs "… Catching fire") does not.
export const fold = (t) =>
  String(t || '').replace(/ł/g, 'l').replace(/Ł/g, 'L').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const STOP = new Set(['the', 'and', 'der', 'die', 'das', 'les', 'des', 'kniha', 'dil', 'svazek', 'book', 'volume', 'band', 'tome', 'cast']);
const words = (t) => new Set(fold(t).split(' ').filter((w) => (w.length >= 3 || /^\d+$/.test(w)) && !STOP.has(w)));
const main = (t) => fold(String(t).split(/\s[:/=]\s?|[:/=.]/)[0]);

// Same title by someone else ("The guardians" by John Christopher instead of
// John Grisham) is another book. Compares surnames — the last word of each
// dataset author — and only when the recognized record names an author.
function authorsAgree(got, book) {
  const a = new Set(fold(got.author).split(' ').filter((w) => w.length >= 3));
  const wanted = String(book.author || '')
    .split(',')
    .flatMap((name) => {
      const parts = fold(name).split(' ').filter(Boolean);
      const tail = parts.slice(1).filter((w) => w.length >= 3);
      return tail.length ? tail : parts.filter((w) => w.length >= 3);
    });
  return !a.size || !wanted.length || wanted.some((w) => a.has(w));
}

export function sameBook(got, book) {
  if (!got?.title) return false;
  if (got.isbn && got.isbn.replace(/[^0-9Xx]/g, '').toUpperCase() === book.isbn) return true;
  if (!authorsAgree(got, book)) return false;
  const g = main(got.title), w = main(book.mainTitle);
  const gw = words(got.title), ww = words(book.title || book.mainTitle);
  const [small, large] = gw.size <= ww.size ? [gw, ww] : [ww, gw];
  if (small.size === 0) return false;
  let shared = 0;
  for (const x of small) if (large.has(x)) shared++;
  // Equal main titles, unless both go on with different volumes of a series
  // ("The hunger games. Catching fire" vs "… Mockingjay").
  if (g && g === w) return words(g).size === gw.size || words(w).size === ww.size || shared / small.size >= 0.8;
  // One word ("Orwell") against "Orwell on truth" is a different book.
  if (small.size === 1) return shared === 1 && large.size === 1;
  return shared / small.size >= 0.8;
}
