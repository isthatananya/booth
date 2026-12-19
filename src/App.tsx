import { useEffect, useState } from "react";
import Home from "./pages/Home";
import Speak from "./pages/Speak";
import Listen from "./pages/Listen";

function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  return path;
}

export function navigate(to: string) {
  history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}

export default function App() {
  const path = usePath();
  const speak = path.match(/^\/r\/([a-z0-9]+)\/speak\/?$/);
  if (speak) return <Speak slug={speak[1]} />;
  const listen = path.match(/^\/r\/([a-z0-9]+)\/?$/);
  if (listen) return <Listen slug={listen[1]} />;
  return <Home />;
}
