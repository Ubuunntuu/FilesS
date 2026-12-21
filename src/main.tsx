import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/index.css";

// StrictMode is intentionally not used: it double-invokes effects in
// development, which would spawn duplicate terminals and file operations.
createRoot(document.getElementById("root")!).render(<App />);
