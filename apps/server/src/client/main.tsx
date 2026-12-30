import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { registerBoardWorker } from "./lib/pwa";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

registerBoardWorker((worker) => {
  window.dispatchEvent(new CustomEvent("board-update-ready", { detail: worker }));
});
