import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The app's faces, self-hosted in the extension bundle (extension pages can't
// load remote fonts, and the system sans isn't the product's voice).
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import "./popup.css";
import { Popup } from "./Popup";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Popup />
  </StrictMode>
);
