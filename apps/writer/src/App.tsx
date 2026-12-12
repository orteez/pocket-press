import { EditorScreen } from "./EditorScreen.tsx"
import { PostsList } from "./PostsList.tsx"
import { useRoute } from "./route.ts"

export const App = () => {
  const [postId, navigate] = useRoute()
  return postId
    ? <EditorScreen key={postId} postId={postId} onBack={() => navigate(null)} />
    : <PostsList onOpen={navigate} />
}
