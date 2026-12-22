import type { Block, BlockType, TextRun, Variant } from "@pocketpress/schema"

/**
 * Sample posts for local testing (`POST /api/dev/seed`). Between them they cover every block
 * type the editor renders and every variant feature: AI and human versions, inline alt phrases, a conflict to resolve,
 * a long post, a short one and an untitled fragment.
 */
export interface SamplePost {
  /** Stable per sample, so seeding twice doesn't duplicate. */
  readonly key: string
  readonly title: string
  readonly blocks: ReadonlyArray<Block>
}

const at = "2026-12-01T09:00:00.000Z"
const runs = (text: string | ReadonlyArray<TextRun>): Array<TextRun> => (typeof text === "string" ? [{ text }] : [...text])
const v = (id: string, text: string | ReadonlyArray<TextRun>, extra: Partial<Variant> = {}): Variant =>
  ({ id, content: runs(text), source: "human", createdAt: at, ...extra })
const ai = (id: string, text: string, mode: Variant["mode"]): Variant => v(id, text, { source: "ai", mode })

const block = (id: string, type: BlockType, variants: Array<Variant>, extra: Partial<Block> = {}): Block =>
  ({ id, type, rev: 0, activeId: variants[0]!.id, variants, ...extra })
const p = (id: string, ...variants: Array<Variant>) => block(id, "paragraph", variants)
const h = (id: string, text: string) => block(id, "heading", [v(`${id}_v`, text)], { attrs: { level: 2 } })
/** One item per line of text. */
const list = (id: string, ...variants: Array<Variant>) => block(id, "list", variants)
const quote = (id: string, text: string) => block(id, "quote", [v(`${id}_v`, text)])
const divider = (id: string) => block(id, "divider", [{ id: `${id}_v`, content: [], source: "human", createdAt: at }])
const alt = (altId: string, options: Array<string>): TextRun => ({ text: options[0]!, marks: [{ type: "alt", altId, options, activeIndex: 0 }] })
const bold = (text: string): TextRun => ({ text, marks: [{ type: "bold" }] })
const italic = (text: string): TextRun => ({ text, marks: [{ type: "italic" }] })

export const samplePosts: ReadonlyArray<SamplePost> = [
  {
    key: "bread",
    title: "What sourdough taught me about deadlines",
    blocks: [
      p("s1_intro",
        v("s1_intro_a", "My starter doesn't care that I have a meeting at nine. It rises when it rises, and I've learned to plan around it instead of the other way round."),
        ai("s1_intro_b", "A sourdough starter ignores your calendar. After two years, I plan around it.", "tighten"),
        ai("s1_intro_c", "Nothing humbles a planner like a jar of flour and water that refuses to hurry.", "punchier")),
      h("s1_h1", "Patience is a schedule"),
      p("s1_p2", v("s1_p2_a", [
        { text: "The trick isn't waiting. It's knowing " },
        alt("s1_alt1", ["exactly", "roughly", "honestly"]),
        { text: " how long things take, then " },
        alt("s1_alt2", ["building the day around it", "refusing to pretend otherwise", "starting earlier"]),
        { text: "." }
      ])),
      quote("s1_q", "A loaf you rush is a loaf you eat with regret."),
      p("s1_p3",
        v("s1_p3_a", "Work has the same shape. The estimate that feels too long is usually the right one."),
        v("s1_p3_b", "Most estimates are wrong in the same direction: too short.")),
      divider("s1_div"),
      p("s1_end", v("s1_end_a", [italic("Next week: "), { text: "what happens when you forget to feed it." }]))
    ]
  },
  {
    key: "commute",
    title: "Notes from the 7:42",
    blocks: [
      p("s2_p1",
        v("s2_p1_a", "Same train, same seat, same woman reading the same paperback she started in October."),
        ai("s2_p1_b", "Every morning: the same train, the same seat, the same stranger, still on page two hundred.", "rephrase")),
      p("s2_p2", v("s2_p2_a", [
        { text: "I've started writing on my phone between stops. Short bursts, " },
        bold("never more than a paragraph"),
        { text: ", then I look up and the city has changed." }
      ])),
      // As if written on two devices at once: the writer is asked to pick.
      block("s2_conflict", "paragraph", [
        v("s2_conflict_a", "I wrote this line on the train."),
        v("s2_conflict_a~op_seed", "And this one at my desk, before the first version had synced.")
      ], { conflict: true })
    ]
  },
  {
    key: "lists",
    title: "Things I'd tell my first-year self",
    blocks: [
      p("s3_intro", v("s3_intro_a", "Short version: most of it works out, and the parts that don't make better stories.")),
      list("s3_list",
        v("s3_list_a", "Sleep is not optional.\nSay no to one thing a week.\nWrite things down before you forget them."),
        ai("s3_list_b", "Sleep.\nSay no more often.\nWrite it down.", "simplify")),
      h("s3_h", "The one I'd underline"),
      p("s3_end",
        v("s3_end_a", "Nobody is watching as closely as you think. That's freeing, once you believe it."),
        ai("s3_end_b", "Nobody's watching that closely. Believe it and you're free.", "punchier"),
        ai("s3_end_c", "The audience you imagine is mostly empty seats, and that's good news.", "tone"))
    ]
  },
  {
    key: "long",
    title: "A long one, for scrolling",
    blocks: Array.from({ length: 14 }, (_, i): Block =>
      i % 5 === 0
        ? h(`s4_h${i}`, `Part ${i / 5 + 1}`)
        : p(`s4_p${i}`, v(`s4_p${i}_a`,
          `Paragraph ${i}. A long post is useful for checking scrolling, the keyboard covering the caret, and how the toolbar behaves once the page is taller than the screen. Keep typing; it keeps going.`)))
  },
  {
    key: "fragment",
    title: "",
    blocks: [p("s5_p", v("s5_p_a", "half an idea about lighthouses and the people who kept them — come back to this"))]
  }
]
