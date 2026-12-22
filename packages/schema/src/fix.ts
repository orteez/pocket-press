/**
 * Fix mistakes (docs/adr/0001): what a single fix may do. The model names small replacements, and
 * these rules, not the prompt, hold them to spelling, grammar and punctuation. The server runs them
 * on the text that was sent; the device runs them again on the text it has now.
 */

export interface Fix {
  /** Words copied from the text, enough of them to appear exactly once. */
  readonly find: string
  readonly replace: string
  /** The mistake, in a few words. */
  readonly why: string
}

/** A stretch of the text a fix may not change: a link or code. Offsets into the text. */
export interface Range {
  readonly from: number
  readonly to: number
}

/** A fix that passed, as the whole words it changes: `text.slice(from, to)` becomes `words`. */
export interface PlacedFix extends Range {
  readonly words: string
  /** The characters that really differ, inside the words above. */
  readonly edit: Range & { readonly insert: string }
  readonly fix: Fix
}

/** The most words one fix may change, before or after. */
export const MAX_FIX_WORDS = 3
export const MAX_FIXES = 40

const NUMBER_WORDS = [
  ["2", "two"], ["3", "three"], ["4", "four"], ["5", "five"], ["6", "six"], ["7", "seven"], ["8", "eight"], ["9", "nine"], ["10", "ten"],
  ["11", "eleven"], ["12", "twelve"], ["13", "thirteen"], ["14", "fourteen"], ["15", "fifteen"], ["16", "sixteen"], ["17", "seventeen"], ["18", "eighteen"], ["19", "nineteen"],
  ["20", "twenty"], ["30", "thirty"], ["40", "forty"], ["50", "fifty"], ["60", "sixty"], ["70", "seventy"], ["80", "eighty"], ["90", "ninety"],
  ["100", "hundred"], ["1000", "thousand"], ["1000000", "million"], ["1000000000", "billion"], ["dozen", "dozen"]
] as const
const WORD_TO_DIGITS = new Map<string, string>(NUMBER_WORDS.map(([digits, word]) => [word, digits]))

/** Numbers as digits, with "five" and "5" the same. "One" isn't counted: it is mostly a pronoun. */
export const numbersIn = (s: string): Array<string> => [
  // Any script's digits; separators only between digits, so "1,000" is one number and "in 2019," is 2019.
  ...[...s.matchAll(/\p{Nd}+(?:[.,:/]\p{Nd}+)*/gu)].map((m) => m[0]),
  ...[...s.toLowerCase().matchAll(/[a-z]+/g)].flatMap((m) => WORD_TO_DIGITS.get(m[0]) ?? [])
]

// A domain's ending must be lower case, so a missing space ("home.Then") is still a mistake to fix.
// The lookbehinds let a match start only at the head of a run: without them a long word with no spaces takes quadratic time.
export const LINK = /\b(?:https?:\/\/|www\.)\S+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\w.-])[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b(?:\/\S*)?/g
/** What stands between quotation marks. Single quotes count only as a curly pair; straight ones are mostly apostrophes. */
const QUOTATION = /["“„«][^"“”„«»]+["”“»]|‘[^‘]+?’(?!\p{L})/gu
/** Without the closing single quote, which is also the apostrophe. */
const QUOTE_MARKS = /["“”„«»‘]/g
const NEGATION = /(?<!\p{L})(?:not|no|never|none|nothing|nobody|nor|neither|without|cannot|(?:do|does|did|is|are|was|were|ca|could|wo|would|should|has|have|had|must|need|ai)n['’]?t)(?!\p{L})/giu

const found = (s: string, pattern: RegExp) => [...s.matchAll(pattern)].map((m) => m[0])
const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n")
const words = (s: string) => found(s, /\S+/g).length
const space = (c: string | undefined) => c === undefined || /\s/.test(c)
const overlaps = (a: Range, b: Range) => (a.from === a.to ? a.from > b.from && a.from < b.to : a.from < b.to && a.to > b.from)

/** Where the fix goes, or null when it breaks a rule. */
const place = (text: string, protectedRanges: ReadonlyArray<Range>, fix: Fix): PlacedFix | null => {
  const { find, replace } = fix
  if (find === "" || find === replace) return null
  const at = text.indexOf(find)
  // Not in the text, or in it twice: there is no telling which was meant.
  if (at < 0 || text.indexOf(find, at + 1) >= 0) return null
  let head = 0
  while (head < find.length && head < replace.length && find[head] === replace[head]) head++
  let tail = 0
  while (tail < find.length - head && tail < replace.length - head && find[find.length - 1 - tail] === replace[replace.length - 1 - tail]) tail++
  const edit = { from: at + head, to: at + find.length - tail, insert: replace.slice(head, replace.length - tail) }
  const removed = text.slice(edit.from, edit.to)
  // Lines are list items: no fix adds, removes or joins one.
  if (removed.includes("\n") || edit.insert.includes("\n")) return null

  let from = edit.from
  while (!space(text[from - 1])) from--
  let to = edit.to
  while (!space(text[to])) to++
  const before = text.slice(from, to)
  const after = text.slice(from, edit.from) + edit.insert + text.slice(edit.to, to)
  if (words(before) > MAX_FIX_WORDS || words(after) > MAX_FIX_WORDS) return null

  if (protectedRanges.some((r) => overlaps(edit, r))) return null
  if (!same(numbersIn(before), numbersIn(after)) || !same(found(before, LINK), found(after, LINK))) return null
  if (found(removed, QUOTE_MARKS).length !== found(edit.insert, QUOTE_MARKS).length) return null
  // "did" for "didn't" is spelled like a small fix and says the opposite.
  if (found(before, NEGATION).length !== found(after, NEGATION).length) return null
  return { from, to, words: after, edit, fix }
}

/** The fixes that can be made to `text`, in the order they come in it. Two on the same words: the first. */
export const placeFixes = (text: string, fixes: ReadonlyArray<Fix>, protect: ReadonlyArray<Range> = []): Array<PlacedFix> => {
  const placed: Array<PlacedFix> = []
  // Found once, not per fix: the text can be long.
  const ranges = [...protect, ...[...text.matchAll(LINK), ...text.matchAll(QUOTATION)].map((m) => ({ from: m.index, to: m.index + m[0].length }))]
  for (const fix of fixes) {
    const p = place(text, ranges, fix)
    if (p && !placed.some((q) => p.from < q.to && p.to > q.from)) placed.push(p)
    if (placed.length === MAX_FIXES) break
  }
  return placed.sort((a, b) => a.from - b.from)
}
