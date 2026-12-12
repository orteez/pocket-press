import { useCallback, useEffect, useState } from "react"

/** `?post=<id>` opens that post in the editor; no param shows the posts list. */
const current = () => new URL(window.location.href).searchParams.get("post")

export const useRoute = (): [string | null, (postId: string | null) => void] => {
  const [postId, setPostId] = useState(current)
  useEffect(() => {
    const onPop = () => setPostId(current())
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])
  const navigate = useCallback((next: string | null) => {
    const url = new URL(window.location.href)
    if (next) url.searchParams.set("post", next)
    else url.searchParams.delete("post")
    history.pushState(null, "", url)
    setPostId(next)
    window.scrollTo(0, 0)
  }, [])
  return [postId, navigate]
}
