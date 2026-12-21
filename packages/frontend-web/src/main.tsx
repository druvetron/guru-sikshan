import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { installAuthRefresh } from "./lib/session";

installAuthRefresh();
createRoot(document.getElementById("root")!).render(<App />);
