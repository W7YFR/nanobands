import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import { usage } from "./usage";
import "./ui/base.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing its #root element");

usage.watch();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
