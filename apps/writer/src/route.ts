import { useCallback, useEffect, useRef, useState } from "react"
import { transition } from "./transition.ts"

/**
 * `?post=<id>` opens that post in the editor; `?view=assistants` the assistants screen; `?view=blog` the blog settings; `?view=readers` its reader counts; `?view=account` the account page;
 * `?view=inbox` the fragments inbox; `?view=capture` a new fragment (`&fragment=<id>` an existing
 * one); no param shows the posts list. `/share?title=&text=&url=` is where the phone's share
 * sheet sends things (see manifest.webmanifest): it captures them as a new fragment.
 */
export type Route =
  | { readonly kind: "list" }
  | { readonly kind: "post"; readonly postId: string }
  | { readonly kind: "assistants" }
  | { readonly kind: "settings" }
  | { readonly kind: "invites" }
  | { readonly kind: "reports" }
  | { readonly kind: "users" }
  | { readonly kind: "blog" }
  | { readonly kind: "readers" }
  | { readonly kind: "account" }
  | { readonly kind: "inbox" }
  | { readonly kind: "capture"; readonly fragmentId?: string; readonly shared?: string }

/** What the share sheet sent, as fragment text: text first, then the link if it isn't already in it. */
export const sharedText = (params: URLSearchParams): string => {
  const title = params.get("title")?.trim() ?? ""
  const text = params.get("text")?.trim() ?? ""
  const url = params.get("url")?.trim() ?? ""
  const parts = [text || title]
  if (url && !parts[0]!.includes(url)) parts.push(url)
  return parts.filter(Boolean).join("\n")
}

const current = (): Route => {
  const url = new URL(window.location.href)
  const params = url.searchParams
  if (url.pathname === "/share") return { kind: "capture", shared: sharedText(params) }
  const post = params.get("post")
  if (post) return { kind: "post", postId: post }
  const view = params.get("view")
  if (view === "assistants") return { kind: "assistants" }
  if (view === "settings") return { kind: "settings" }
  if (view === "invites") return { kind: "invites" }
  if (view === "reports") return { kind: "reports" }
  if (view === "users") return { kind: "users" }
  if (view === "blog") return { kind: "blog" }
  if (view === "readers") return { kind: "readers" }
  if (view === "account") return { kind: "account" }
  if (view === "inbox") return { kind: "inbox" }
  if (view === "capture") {
    const fragmentId = params.get("fragment")
    return fragmentId ? { kind: "capture", fragmentId } : { kind: "capture" }
  }
  return { kind: "list" }
}

const urlFor = (route: Route): URL => {
  const url = new URL("/", window.location.href)
  if (route.kind === "post") url.searchParams.set("post", route.postId)
  if (route.kind === "assistants" || route.kind === "blog" || route.kind === "readers" || route.kind === "account" || route.kind === "settings" || route.kind === "invites" || route.kind === "reports" || route.kind === "users" || route.kind === "inbox" || route.kind === "capture") url.searchParams.set("view", route.kind)
  if (route.kind === "capture" && route.fragmentId) url.searchParams.set("fragment", route.fragmentId)
  return url
}

export const useRoute = (): [Route, (next: Route, options?: { replace?: boolean }) => void] => {
  const [route, setRoute] = useState(current)
  const target = useRef(route) // where the latest navigation is heading
  const show = useCallback((next: Route) => {
    const from = target.current
    target.current = next
    void transition(from, next, () => {
      setRoute(target.current)
      window.scrollTo(0, 0)
    })
  }, [])
  useEffect(() => {
    const onPop = () => show(current())
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [show])
  const navigate = useCallback((next: Route, options: { replace?: boolean } = {}) => {
    const url = urlFor(next)
    if (options.replace) history.replaceState(null, "", url)
    else history.pushState(null, "", url)
    if (options.replace) {
      target.current = next
      setRoute(next)
      window.scrollTo(0, 0)
    } else show(next)
  }, [show])
  return [route, navigate]
}
