import { render } from "preact";
import "./style.css";
import { App } from "./ui/App.tsx";
import { setTheme, storedTheme } from "./ui/hooks.ts";

setTheme(storedTheme());
const root = document.getElementById("app")!;
root.textContent = "";
render(<App />, root);
