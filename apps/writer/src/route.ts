import { useCallback, useEffect, useState } from "react"

/**
 * `?post=<id>` opens that post in the editor; `?view=assistants` the assistants screen; no
 * param shows the posts list.
 */
export type Route = { readonly kind: "list" } | { readonly kind: "post"; readonly postId: string } | { readonly kind: "assistants" }

const current = (): Route => {
  const params = new URL(window.location.href).searchParams
  const post = params.get("post")
  if (post) return { kind: "post", postId: post }
  if (params.get("view") === "assistants") return { kind: "assistants" }
  return { kind: "list" }
}

export const useRoute = (): [Route, (next: Route) => void] => {
  const [route, setRoute] = useState(current)
  useEffect(() => {
    const onPop = () => setRoute(current())
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])
  const navigate = useCallback((next: Route) => {
    const url = new URL(window.location.href)
    url.searchParams.delete("post")
    url.searchParams.delete("view")
    if (next.kind === "post") url.searchParams.set("post", next.postId)
    if (next.kind === "assistants") url.searchParams.set("view", "assistants")
    history.pushState(null, "", url)
    setRoute(next)
    window.scrollTo(0, 0)
  }, [])
  return [route, navigate]
}
