import type { Block, TextRun, Variant } from "@pocketpress/schema"

const t = "2026-12-01T09:00:00.000Z"
const runs = (text: string): Array<TextRun> => [{ text }]
const v = (id: string, text: string | Array<TextRun>, extra: Partial<Variant> = {}): Variant => ({
  id, content: typeof text === "string" ? runs(text) : text, source: "human", createdAt: t, ...extra
})

export const seedTitle = "Welcome to PocketPress"

/** Demo post: every variant feature on one screen. */
export const seedBlocks: Array<Block> = [
  {
    id: "b_title", type: "heading", attrs: { level: 2 }, rev: 1, activeId: "v_t1",
    variants: [
      v("v_t1", "Notes from a slow morning"),
      v("v_t2", "The case for slow mornings", { source: "ai", mode: "punchier" })
    ]
  },
  {
    id: "b_intro", type: "paragraph", rev: 3, activeId: "v_i1",
    variants: [
      v("v_i1", "I used to treat mornings as a race. Coffee, inbox, calendar, out the door before I had a single thought of my own."),
      v("v_i2", "For years my mornings were a sprint: coffee, inbox, calendar, gone, before a single thought of my own."),
      v("v_i3", "Mornings used to be a race I never chose to run.", { source: "ai", mode: "tighten" })
    ]
  },
  {
    id: "b_alt", type: "paragraph", rev: 1, activeId: "v_a1",
    variants: [v("v_a1", [
      { text: "Now I sit by the window and let the day arrive " },
      { text: "slowly", marks: [{ type: "alt", altId: "alt_1", options: ["slowly", "on its own terms", "unhurried"], activeIndex: 0 }] },
      { text: ". It's the " },
      { text: "best", marks: [{ type: "alt", altId: "alt_2", options: ["best", "quietest", "most honest"], activeIndex: 0 }] },
      { text: " part of my day." }
    ])]
  },
  {
    id: "b_quote", type: "quote", rev: 0, activeId: "v_q1",
    variants: [v("v_q1", "Nothing is so urgent that it can't wait for the kettle.")]
  },
  {
    id: "b_div", type: "divider", rev: 0, activeId: "b_div_v",
    variants: [{ id: "b_div_v", content: [], source: "human", createdAt: new Date(0).toISOString() }]
  },
  {
    id: "b_conflict", type: "paragraph", rev: 5, activeId: "v_c1", conflict: true,
    variants: [
      v("v_c1", "I wrote this sentence on my laptop."),
      v("v_c1~op_demo", "And this version on my phone, at the same time.")
    ]
  },
  {
    id: "b_help", type: "paragraph", rev: 0, activeId: "v_h1",
    variants: [v("v_h1", "Try it: swipe a block with a count after its text sideways to flip between versions, tap a dotted phrase to pick a word, select some text and tap Alt to make your own.")]
  }
]
